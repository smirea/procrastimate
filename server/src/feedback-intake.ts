import { ORPCError } from '@orpc/server';
import type { FeedbackPost } from '../../shared/api/contract';
import type { Actor } from '../../shared/auth';
import { FILE_TYPE, IMAGES_PATH } from '../../shared/images';
import { originOf } from './app';
import { toNode, type Central } from './central';
import { humanById } from './central-directory';

/**
 * Feedback about the app from anyone signed in, filed where Stefan reads his own: a task in the `Feedback` project
 * of the service owner's space, under `ProcrastiMate`. The account service writes it through the owner's node's own
 * API, signed as the owner, so it lands the same way on a node the service hosts and on one the owner runs, and the
 * node needs nothing new. Whoever sent it has no access to that space: they are named in the task's notes.
 */
export const FEEDBACK_PROJECT = 'Feedback';
export const FEEDBACK_SECTION = 'ProcrastiMate';

/** A screenshot of a long page, and a report with every item's text. Past these the post is refused whole. */
const IMAGE_MAX_BYTES = 20_000_000;
const REPORT_MAX_BYTES = 5_000_000;

type Report = { items?: { title?: string; text?: string }[] };
type Named = { id: string; name: string; projectId?: string };
type Reporter = Pick<Actor, 'id' | 'name'> & { email: string | null };

/** `Lists Feedback: 2 changes` as the name's subject, count, and what was asked for, which the node's Gemini summarizes. */
export function titleSuggestion(title: string, report: Report) {
	const items = report.items ?? [];
	if (!items.length) return undefined;
	const subject = title.split(':')[0]!.trim() || 'Feedback';
	const prompt = items
		.map(
			item =>
				`- On ${item.title ?? 'the screen'}: ${(item.text ?? '')
					.split(/[\r\n]+/)
					.filter(Boolean)
					.join(' ')}`,
		)
		.join('\n');
	return { subject, count: items.length, prompt };
}

/** The same post always makes the same ids, so a retry adds nothing. */
async function idFor(post: string, part: string): Promise<string> {
	const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${post}:${part}`)));
	const hex = [...hash.subarray(0, 16)].map(byte => byte.toString(16).padStart(2, '0')).join('');
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export async function submitFeedback(
	central: Central,
	request: Request,
	reporter: Reporter,
	post: FeedbackPost,
): Promise<void> {
	const ownerId = central.config.ownerId;
	const owner = ownerId ? humanById(central.db, ownerId) : null;
	if (!owner) throw new ORPCError('SERVICE_UNAVAILABLE', { message: 'This server takes no feedback' });
	if (post.image.size > IMAGE_MAX_BYTES || post.report.size > REPORT_MAX_BYTES) {
		throw new ORPCError('PAYLOAD_TOO_LARGE', { message: 'That feedback is too large to send' });
	}
	const asOwner: Actor = { ...owner, kind: 'human', ownerId: null };
	const origin = originOf(request);
	const call = async <T>(method: string, path: string, body?: BodyInit, type = 'application/json'): Promise<T> => {
		const headers = { origin, ...(body === undefined ? {} : { 'content-type': type }) };
		const asked = new Request(new URL(path, request.url), { method, headers, body });
		const response = await toNode(central, owner.id, asked, asOwner);
		if (!response.ok) throw new Error(`The feedback space answered ${response.status} to ${method} ${path}`);
		return (await response.json()) as T;
	};
	const json = (value: unknown) => JSON.stringify(value);
	const same = (name: string, wanted: string) => name.trim().toLowerCase() === wanted.toLowerCase();

	try {
		const view = await call<{ projects: Named[]; sections: Named[] }>('GET', '/api/view');
		const project =
			view.projects.find(candidate => same(candidate.name, FEEDBACK_PROJECT)) ??
			(await call<Named>('POST', '/api/projects', json({ name: FEEDBACK_PROJECT })));
		const section =
			view.sections.find(candidate => candidate.projectId === project.id && same(candidate.name, FEEDBACK_SECTION)) ??
			(await call<Named>('POST', '/api/sections', json({ projectId: project.id, name: FEEDBACK_SECTION })));

		const files = [
			{ part: 'image', file: post.image, name: 'feedback.png', type: 'image/png' },
			{ part: 'report', file: post.report, name: 'feedback.json', type: 'application/json' },
		];
		const attachments = [];
		for (const { part, file, name, type } of files) {
			const id = await idFor(post.id, part);
			const query = new URLSearchParams({ id, size: 'file', name, type });
			// In turn: each is a request to one node, and a retry repeats them all anyway.
			// oxlint-disable-next-line no-await-in-loop
			await call('PUT', `${IMAGES_PATH}?${query}`, await file.arrayBuffer(), FILE_TYPE);
			attachments.push({ id, name, type, bytes: file.size });
		}

		const report = JSON.parse(await post.report.text()) as Report;
		const suggestion = titleSuggestion(post.title, report);
		await call(
			'POST',
			'/api/tasks',
			json({
				id: await idFor(post.id, 'task'),
				title: post.title,
				...(suggestion && { titleSuggestion: suggestion }),
				notes: `From ${reporter.name}${reporter.email ? ` (${reporter.email})` : ''}`,
				projectId: project.id,
				sectionId: section.id,
				attachments,
			}),
		);
	} catch (error) {
		if (error instanceof ORPCError) throw error;
		throw new ORPCError('BAD_GATEWAY', { message: 'The feedback could not be filed. Try again.', cause: error });
	}
}
