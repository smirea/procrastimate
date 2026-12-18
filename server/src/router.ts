import { implement, ORPCError } from '@orpc/server';
import { contract, JSON_UTF8, MARKDOWN } from '../../shared/api/contract';
import { CLIENT_HEADER, DEVICE_HEADER, type Actor } from '../../shared/auth';
import type { Person } from '../../shared/sharing';
import type { Db } from './db/sqlite';
import { accountProfile } from './stf';
import { taskActivity } from './activity';
import { clientOf, deviceIdFrom, requireActor, requireHuman, spaceOf } from './actor';
import { originOf, type App } from './app';
import {
	aiAccounts,
	authMethods,
	createAiUser,
	deleteUser,
	isPublicRegistrationOpen,
	setPublicRegistration,
} from './better-auth';
import {
	createComment,
	createLabel,
	createProject,
	createSection,
	createTask,
	editableTask,
	editLabel,
	editProject,
	editSection,
	editTask,
	finishTask,
	listComments,
	removeComment,
	setReaction,
	removeLabel,
	removeProject,
	removeSection,
	removeTask,
	reopen,
	requireAccess,
	updateComment,
	view,
	type Command,
} from './commands';
import { agentDocs, agentOpenApiFor, startDocs } from './docs';
import { deleteMemoTasks, listMemoTasks, putMemoTasks } from './memo-tasks';
import { classifyDelivery } from './push-schedule';
import { pushSchedule, sendTestPush, subscribePush, unsubscribePush } from './push';
import {
	createLink,
	createShare,
	createToken,
	deleteLink,
	deleteShare,
	deleteToken,
	grantAccess,
	listLinks,
	listShares,
	listTokens,
	revokeAccess,
	revokeAi,
	sharedView,
	targetShares,
} from './sharing';
import { linkTitle } from './link-preview';
import { githubItem, ownersGithubToken } from './github';
import { fileFeedbackIssue } from './feedback-issues';
import { feedbackProjects } from './feedback-projects';
import { nameFeedbackTask } from './feedback-title';
import { parseGithubRef } from '../../shared/github';
import { personById, searchPeople } from './people';
import { OUTLINE_TIMEOUT_MS, outlineRamble, RAMBLE_GEMINI } from './ramble-outline';
import { reportError } from './sentry';
import { seesTask, sightOf } from './space';
import { createWebhook, deleteWebhook, listWebhooks } from './webhooks';

type Ctx = { app: App; request: Request };

const os = implement(contract).$context<Ctx>();

function requireClient(request: Request) {
	const client = clientOf(request);
	if (!client) throw new ORPCError('BAD_REQUEST', { message: `Invalid ${CLIENT_HEADER} header` });
	return client;
}

/** The install id push routes key on. It is not a secret; the session is the credential. */
function requireDevice(request: Request): string {
	const deviceId = deviceIdFrom(request);
	if (!deviceId) throw new ORPCError('BAD_REQUEST', { message: `Missing ${DEVICE_HEADER} header` });
	return deviceId;
}

/** An agent route: any signed-in actor, on the space the query names. Access is checked where the space loads. */
async function command({ app, request }: Ctx, space?: string): Promise<Command> {
	const actor = await requireActor(request, app);
	return {
		db: app.db,
		store: app.store,
		owner: spaceOf(actor, space),
		actor,
		client: requireClient(request),
		now: Date.now(),
	};
}

async function shared(ctx: Ctx, space?: string) {
	const cmd = await command(ctx, space);
	return { ...cmd, access: requireAccess(cmd.db, cmd.owner, cmd.actor), origin: originOf(ctx.request) };
}

/** Someone the caller may share with: anyone but themselves, and of AI accounts only their own. */
async function granteeOf(db: Db, actor: Actor, userId: string): Promise<Person> {
	const grantee = await personById(db, userId);
	if (!grantee || grantee.id === actor.id || (grantee.kind === 'ai' && grantee.ownerId !== actor.id)) {
		throw new ORPCError('NOT_FOUND', { message: 'No such user' });
	}
	return grantee;
}

async function own({ app, request }: Ctx) {
	const actor = await requireHuman(request, app);
	return { app, actor, request, origin: originOf(request), now: Date.now() };
}

/** Named, so the smoke test's stack trace shows an in-app frame with this file and line. */
function throwSentrySmoke(): never {
	throw new Error('Sentry smoke test: Worker');
}

const markdown = (name: string, text: string) => new File([text], name, { type: MARKDOWN });
const ok = { ok: true as const };

export const router = os.router({
	status: os.status.handler(() => ok),
	auth: {
		profile: os.auth.profile.handler(async ({ context }) => {
			const { actor, app } = await own(context);
			return accountProfile(app.store, app.config, actor.id);
		}),
		methods: os.auth.methods.handler(({ context }) => authMethods(context.app.config)),
		registration: os.auth.registration.handler(async ({ context }) => {
			const actor = await requireHuman(context.request, context.app);
			const allowed = context.app.config.ownerId !== null && actor.id === context.app.config.ownerId;
			return { allowed, open: allowed ? isPublicRegistrationOpen(context.app.db) : false };
		}),
		setRegistration: os.auth.setRegistration.handler(async ({ input, context, errors }) => {
			const actor = await requireHuman(context.request, context.app);
			if (context.app.config.ownerId === null || actor.id !== context.app.config.ownerId) {
				throw errors.FORBIDDEN({ message: 'Only Stefan can change public registration.' });
			}
			setPublicRegistration(context.app.db, input.open);
			return { open: input.open };
		}),
	},
	quota: {
		reset: os.quota.reset.handler(async ({ context, errors }) => {
			const actor = await requireHuman(context.request, context.app);
			if (context.app.config.ownerId === null || actor.id !== context.app.config.ownerId) {
				throw errors.FORBIDDEN({ message: 'Only Stefan can reset the quota.' });
			}
			if (!context.app.quota) throw errors.NOT_FOUND({ message: 'This server meters no quota.' });
			const { day, rowsRead, rowsReadLimit, rowsWritten, rowsWrittenLimit, tripped } = context.app.quota.reset();
			return { day, rowsRead, rowsReadLimit, rowsWritten, rowsWrittenLimit, tripped };
		}),
	},
	push: {
		key: os.push.key.handler(({ context }) => ({ publicKey: context.app.config.vapid.publicKey })),
		test: os.push.test.handler(async ({ input, context, errors }) => {
			await requireHuman(context.request, context.app);
			const status = await sendTestPush(input.subscription, context.app.config.vapid);
			if (status !== null && status >= 200 && status < 300) return ok;
			const data = { status };
			throw classifyDelivery(status) === 'gone' ? errors.GONE({ data }) : errors.BAD_GATEWAY({ data });
		}),
		subscribe: os.push.subscribe.handler(async ({ input, context }) => {
			const actor = await requireHuman(context.request, context.app);
			await subscribePush(context.app.db, actor.id, requireDevice(context.request), input.subscription, Date.now());
			context.app.scheduleDelivery();
			return ok;
		}),
		unsubscribe: os.push.unsubscribe.handler(async ({ context }) => {
			const actor = await requireHuman(context.request, context.app);
			await unsubscribePush(context.app.db, actor.id, requireDevice(context.request));
			context.app.scheduleDelivery();
			return ok;
		}),
		schedule: os.push.schedule.handler(async ({ context }) => {
			const actor = await requireHuman(context.request, context.app);
			return pushSchedule(context.app.db, actor.id, requireDevice(context.request));
		}),
	},
	people: {
		/**
		 * The people the caller knows: everyone they shared with, the owners of the spaces shared with them, their AI
		 * accounts, and whoever made or finished a task they see, all read from Better Auth's users. An AI account asks
		 * as its owner, whom it may credit a task to, so the owner stays in its list.
		 */
		search: os.people.search.handler(async ({ input, context }) => {
			const actor = await requireActor(context.request, context.app);
			const people =
				actor.kind === 'ai' && actor.ownerId
					? searchPeople(context.app.db, actor.ownerId, input.query.q, null)
					: searchPeople(context.app.db, actor.id, input.query.q);
			return { people };
		}),
	},
	me: os.me.handler(({ context }) => requireHuman(context.request, context.app)),
	ai: {
		list: os.ai.list.handler(async ({ context }) => {
			const actor = await requireHuman(context.request, context.app);
			return { accounts: await aiAccounts(context.app, actor.id) };
		}),
		create: os.ai.create.handler(async ({ input, context }) => {
			const { app, actor, origin, now } = await own(context);
			const name = input.name.trim();
			if (!name) throw new ORPCError('BAD_REQUEST', { message: 'An AI account needs a name' });
			const ai = await createAiUser(app, actor.id, name);
			createShare(app.store, actor.id, origin, { kind: 'space', id: '' }, ai, 'edit', now);
			return ai;
		}),
		delete: os.ai.delete.handler(async ({ input, context }) => {
			const actor = await requireHuman(context.request, context.app);
			const ai = await personById(context.app.db, input.query.id);
			if (!ai || ai.kind !== 'ai' || ai.ownerId !== actor.id) {
				throw new ORPCError('NOT_FOUND', { message: 'No such AI account' });
			}
			await deleteUser(context.app, ai.id);
			revokeAi(context.app.store, actor.id, ai.id);
			context.app.scheduleDelivery();
			return ok;
		}),
	},
	shared: {
		view: os.shared.view.handler(async ({ input, context }) => {
			const [ownerId, id, ...rest] = input.query.token.split('.');
			if (!ownerId || !id || rest.length) throw new ORPCError('NOT_FOUND', { message: 'No such link' });
			return sharedView(context.app, ownerId, id);
		}),
	},
	shares: {
		create: os.shares.create.handler(async ({ input, context }) => {
			const { app, actor, origin, now } = await own(context);
			const { audience, target } = input;
			const grantee = audience.kind === 'user' ? await granteeOf(app.db, actor, audience.userId) : null;
			if (target.kind === 'space' && grantee?.kind !== 'ai') {
				throw new ORPCError('BAD_REQUEST', { message: 'Only an AI account can be given the whole space' });
			}
			const role = audience.kind === 'user' ? audience.role : 'view';
			const view = createShare(app.store, actor.id, origin, target, grantee, role, now);
			return view;
		}),
		target: os.shares.target.handler(async ({ input, context }) => {
			const { app, actor, origin } = await own(context);
			return targetShares(app.db, actor.id, origin, input.query);
		}),
		grant: os.shares.grant.handler(async ({ input, context }) => {
			const { app, actor, now } = await own(context);
			const { target, userId, role, sections } = input;
			if (target.kind === 'space' || target.kind === 'section') {
				throw new ORPCError('BAD_REQUEST', { message: 'Share a project, label, or task' });
			}
			const grantee = await granteeOf(app.db, actor, userId);
			return grantAccess(app.store, actor.id, target, grantee, role, sections, now);
		}),
		revoke: os.shares.revoke.handler(async ({ input, context }) => {
			const { app, actor } = await own(context);
			const { userId, ...target } = input.query;
			revokeAccess(app.store, actor.id, target, userId);
			return ok;
		}),
		list: os.shares.list.handler(async ({ context }) => {
			const { app, actor, origin } = await own(context);
			return { shares: await listShares(app.db, actor.id, origin) };
		}),
		delete: os.shares.delete.handler(async ({ input, context }) => {
			const { app, actor } = await own(context);
			deleteShare(app.store, actor.id, input.query.id);
			return ok;
		}),
	},
	tokens: {
		list: os.tokens.list.handler(async ({ context }) => {
			const actor = await requireHuman(context.request, context.app);
			return { tokens: await listTokens(context.app.db, actor.id) };
		}),
		create: os.tokens.create.handler(async ({ input, context }) => {
			const { app, actor, origin, now } = await own(context);
			return createToken(app.db, actor.id, origin, input.aiUserId, input.name, now);
		}),
		delete: os.tokens.delete.handler(async ({ input, context }) => {
			const actor = await requireHuman(context.request, context.app);
			await deleteToken(context.app.db, actor.id, input.query.id);
			return ok;
		}),
	},
	// `api.ts` answers icon requests before the router, so this never runs.
	favicon: os.favicon.handler(() => {
		throw new ORPCError('NOT_FOUND', { message: 'Icon requests never reach the router' });
	}),
	linkPreview: os.linkPreview.handler(async ({ input, context }) => {
		const actor = await requireHuman(context.request, context.app);
		const ref = parseGithubRef(input.query.url);
		const token = ownersGithubToken(context.app.config, actor.id);
		return { title: ref ? (await githubItem(ref, token)).title : await linkTitle(input.query.url) };
	}),
	github: os.github.handler(async ({ input, context, errors }) => {
		const actor = await requireHuman(context.request, context.app);
		const ref = parseGithubRef(input.query.url);
		if (!ref) throw errors.BAD_REQUEST({ message: 'Needs a GitHub issue or pull request' });
		return githubItem(ref, ownersGithubToken(context.app.config, actor.id));
	}),
	feedback: {
		projects: os.feedback.projects.handler(async ({ input, context }) => {
			const actor = await requireHuman(context.request, context.app);
			return feedbackProjects(context.app.db, actor, input.query.space);
		}),
		name: os.feedback.name.handler(async ({ input, context, errors }) => {
			await requireHuman(context.request, context.app);
			const cmd = await command(context, input.query.space);
			const task = editableTask(cmd, input.body.taskId);
			if (task.title === input.body.placeholder.trim()) {
				const gemini = context.app.config.gemini;
				if (!gemini) throw errors.SERVICE_UNAVAILABLE({ message: 'No Gemini key configured for feedback titles.' });
				context.app.defer(() => nameFeedbackTask(cmd, task.id, task.title, input.body.titleSuggestion, gemini.apiKey));
			}
			return ok;
		}),
		github: os.feedback.github.handler(async ({ context }) => {
			const actor = await requireHuman(context.request, context.app);
			const { feedbackGithubToken, ownerId } = context.app.config;
			return { enabled: feedbackGithubToken !== null && ownerId === actor.id };
		}),
		issue: os.feedback.issue.handler(async ({ input, context, errors }) => {
			const actor = await requireHuman(context.request, context.app);
			const { feedbackGithubToken: token, ownerId } = context.app.config;
			if (!token) throw errors.SERVICE_UNAVAILABLE({ message: 'This server has no GitHub token for feedback issues.' });
			if (actor.id !== ownerId)
				throw errors.FORBIDDEN({ message: 'GitHub issues are filed from Stefan’s account only.' });
			try {
				return { url: await fileFeedbackIssue(token, input) };
			} catch (error) {
				throw errors.BAD_GATEWAY({ message: (error as Error).message });
			}
		}),
	},
	ramble: {
		outline: os.ramble.outline.handler(async ({ input, context, errors }) => {
			await requireHuman(context.request, context.app);
			const gemini = context.app.config.gemini;
			if (!gemini) throw errors.SERVICE_UNAVAILABLE({ message: 'Ramble has no Gemini key' });
			try {
				return await outlineRamble(input, gemini.apiKey, RAMBLE_GEMINI, AbortSignal.timeout(OUTLINE_TIMEOUT_MS));
			} catch (error) {
				reportError(error);
				throw errors.BAD_GATEWAY({ message: 'Gemini could not read the ramble' });
			}
		}),
	},
	debug: {
		error: os.debug.error.handler(async ({ context }) => {
			await requireActor(context.request, context.app);
			throwSentrySmoke();
		}),
	},
	docs: {
		start: os.docs.start.handler(({ context }) => markdown('procrastimate.md', startDocs(originOf(context.request)))),
		agent: os.docs.agent.handler(async ({ context }) => {
			await requireActor(context.request, context.app);
			return markdown('procrastimate-agent.md', agentDocs(originOf(context.request)));
		}),
		openapi: os.docs.openapi.handler(async ({ context }) => {
			await requireActor(context.request, context.app);
			const document = JSON.stringify(agentOpenApiFor(originOf(context.request)), null, '\t');
			return new File([document], 'procrastimate-agent.openapi.json', { type: JSON_UTF8 });
		}),
	},
	sync: {
		token: os.sync.token.handler(async ({ context }) => {
			const actor = await requireHuman(context.request, context.app);
			const session = (await context.app.auth.api.getSession({ headers: context.request.headers })) as {
				session?: { token: string };
			} | null;
			if (!session?.session) throw new ORPCError('UNAUTHORIZED', { message: 'Not signed in' });
			return { token: session.session.token, user: { id: actor.id, name: actor.name, email: actor.email ?? '' } };
		}),
	},
	view: os.view.handler(async ({ input, context }) => {
		const { space, ...filter } = input.query;
		return view(await command(context, space), filter);
	}),
	tasks: {
		create: os.tasks.create.handler(async ({ input, context }) => {
			const cmd = await command(context, input.query.space);
			const task = await createTask(cmd, input.body);
			const { titleSuggestion: suggestion } = input.body;
			const gemini = context.app.config.gemini;
			// A retry of a create that was already named answers the new title, so it is not named twice.
			if (suggestion && gemini && task.title === input.body.title?.trim()) {
				context.app.defer(() => nameFeedbackTask(cmd, task.id, task.title, suggestion, gemini.apiKey));
			}
			return task;
		}),
		update: os.tasks.update.handler(async ({ input, context }) =>
			editTask(await command(context, input.query.space), input.query.id, input.body),
		),
		complete: os.tasks.complete.handler(async ({ input, context }) =>
			finishTask(await command(context, input.query.space), input.query.id),
		),
		reopen: os.tasks.reopen.handler(async ({ input, context }) =>
			reopen(await command(context, input.query.space), input.query.id),
		),
		delete: os.tasks.delete.handler(async ({ input, context }) => {
			await removeTask(await command(context, input.query.space), input.query.id);
			return ok;
		}),
	},
	activity: {
		list: os.activity.list.handler(async ({ input, context }) => {
			const { db, owner, actor, access } = await shared(context, input.query.space);
			const sight = sightOf(actor, access);
			const [seen, entries] = await Promise.all([
				seesTask(db, owner, sight, input.query.id),
				taskActivity(db, owner, sight, input.query.id),
			]);
			if (!seen) throw new ORPCError('NOT_FOUND', { message: 'No such task' });
			return { entries };
		}),
	},
	comments: {
		list: os.comments.list.handler(async ({ input, context }) => ({
			comments: await listComments(await command(context, input.query.space), input.query.id),
		})),
		create: os.comments.create.handler(async ({ input, context }) =>
			createComment(await command(context, input.query.space), input.body),
		),
		update: os.comments.update.handler(async ({ input, context }) =>
			updateComment(await command(context, input.query.space), input.query.id, input.body.body),
		),
		delete: os.comments.delete.handler(async ({ input, context }) => {
			await removeComment(await command(context, input.query.space), input.query.id);
			return ok;
		}),
	},
	reactions: {
		set: os.reactions.set.handler(async ({ input, context }) => ({
			reactions: await setReaction(await command(context, input.query.space), input.query.id, input.body.emoji),
		})),
	},
	projects: {
		create: os.projects.create.handler(async ({ input, context }) =>
			createProject(await command(context, input.query.space), input.body.name),
		),
		update: os.projects.update.handler(async ({ input, context }) =>
			editProject(await command(context, input.query.space), input.query.id, input.body),
		),
		delete: os.projects.delete.handler(async ({ input, context }) => {
			await removeProject(await command(context, input.query.space), input.query.id);
			return ok;
		}),
	},
	sections: {
		create: os.sections.create.handler(async ({ input, context }) =>
			createSection(await command(context, input.query.space), input.body),
		),
		update: os.sections.update.handler(async ({ input, context }) =>
			editSection(await command(context, input.query.space), input.query.id, input.body),
		),
		delete: os.sections.delete.handler(async ({ input, context }) => {
			await removeSection(await command(context, input.query.space), input.query.id);
			return ok;
		}),
	},
	labels: {
		create: os.labels.create.handler(async ({ input, context }) =>
			createLabel(await command(context, input.query.space), input.body),
		),
		update: os.labels.update.handler(async ({ input, context }) =>
			editLabel(await command(context, input.query.space), input.query.id, input.body),
		),
		delete: os.labels.delete.handler(async ({ input, context }) => {
			await removeLabel(await command(context, input.query.space), input.query.id);
			return ok;
		}),
	},
	links: {
		list: os.links.list.handler(async ({ input, context }) => {
			const { db, owner, access, origin } = await shared(context, input.query.space);
			return { links: await listLinks(db, owner, access, origin) };
		}),
		create: os.links.create.handler(async ({ input, context }) => {
			const { owner, access, origin, now } = await shared(context, input.query.space);
			return createLink(context.app.store, owner, access, origin, input.body.target, now);
		}),
		delete: os.links.delete.handler(async ({ input, context }) => {
			const { db, owner, access } = await shared(context, input.query.space);
			await deleteLink(db, owner, access, input.query.id);
			return ok;
		}),
	},
	webhooks: {
		list: os.webhooks.list.handler(async ({ input, context }) => ({
			webhooks: listWebhooks(await command(context, input.query.space)),
		})),
		create: os.webhooks.create.handler(async ({ input, context }) => {
			const created = createWebhook(await command(context, input.query.space), input.body);
			context.app.scheduleDelivery();
			return created;
		}),
		delete: os.webhooks.delete.handler(async ({ input, context }) => {
			deleteWebhook(await command(context, input.query.space), input.query.id);
			context.app.scheduleDelivery();
			return ok;
		}),
	},
	images: {
		// Whoever holds the bucket answers image requests before the router (`image-bytes.ts`), so this never runs.
		get: os.images.get.handler(() => {
			throw new ORPCError('NOT_FOUND', { message: 'Image requests never reach the router' });
		}),
	},
	memoTasks: {
		list: os.memoTasks.list.handler(async ({ input, context }) => {
			const actor = await requireHuman(context.request, context.app);
			return listMemoTasks(context.app.db, actor.id, input.query.memoId);
		}),
		put: os.memoTasks.put.handler(async ({ input, context }) => {
			const cmd = await command(context);
			if (cmd.actor.kind !== 'human') throw new ORPCError('FORBIDDEN', { message: 'Not for AI accounts' });
			return putMemoTasks(cmd, input);
		}),
		delete: os.memoTasks.delete.handler(async ({ input, context }) => {
			const cmd = await command(context);
			if (cmd.actor.kind !== 'human') throw new ORPCError('FORBIDDEN', { message: 'Not for AI accounts' });
			await deleteMemoTasks(cmd, input.query.memoId);
			return ok;
		}),
	},
});
