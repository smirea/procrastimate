import { beforeAll, describe, expect, test } from 'bun:test';
import type { FeedbackProjects } from '../../shared/api/contract';
import type { Person } from '../../shared/sharing';
import { json, type Session, signUp, testApp, type TestApp, tokenHeaders } from './test-app';

let app: TestApp;
let stefan: Session;
let alice: Session;
let aiToken: string;
let editableProjectId: string;

beforeAll(async () => {
	app = await testApp();
	stefan = await signUp(app, 'Stefan');
	alice = await signUp(app, 'Alice');

	const editable = await json<{ id: string }>(
		app.fetch('/api/projects', {
			method: 'POST',
			headers: stefan.headers,
			body: JSON.stringify({ name: 'Pandemic' }),
		}),
	);
	editableProjectId = editable.id;
	await json(
		app.fetch('/api/sections', {
			method: 'POST',
			headers: stefan.headers,
			body: JSON.stringify({ projectId: editable.id, name: 'Bugs' }),
		}),
	);

	const readOnly = await json<{ id: string }>(
		app.fetch('/api/projects', {
			method: 'POST',
			headers: stefan.headers,
			body: JSON.stringify({ name: 'ReadOnly' }),
		}),
	);
	await json(
		app.fetch('/api/projects', {
			method: 'POST',
			headers: stefan.headers,
			body: JSON.stringify({ name: 'Private' }),
		}),
	);

	await json(
		app.fetch('/api/shares', {
			method: 'POST',
			headers: stefan.headers,
			body: JSON.stringify({
				target: { kind: 'project', id: editable.id },
				audience: { kind: 'user', userId: alice.person.id, role: 'edit' },
			}),
		}),
	);
	await json(
		app.fetch('/api/shares', {
			method: 'POST',
			headers: stefan.headers,
			body: JSON.stringify({
				target: { kind: 'project', id: readOnly.id },
				audience: { kind: 'user', userId: alice.person.id, role: 'view' },
			}),
		}),
	);

	const feedback = await json<{ id: string }>(
		app.fetch('/api/projects', {
			method: 'POST',
			headers: stefan.headers,
			body: JSON.stringify({ name: 'Feedback' }),
		}),
	);
	const [mate] = await Promise.all(
		['ProcrastiMate', 'a better me'].map(name =>
			json<{ id: string }>(
				app.fetch('/api/sections', {
					method: 'POST',
					headers: stefan.headers,
					body: JSON.stringify({ projectId: feedback.id, name }),
				}),
			),
		),
	);
	await json(
		app.fetch('/api/shares/grant', {
			method: 'PUT',
			headers: stefan.headers,
			body: JSON.stringify({
				target: { kind: 'project', id: feedback.id },
				userId: alice.person.id,
				role: null,
				sections: { [mate!.id]: 'edit' },
			}),
		}),
	);

	const aliceProject = await json<{ id: string }>(
		app.fetch('/api/projects', {
			method: 'POST',
			headers: alice.headers,
			body: JSON.stringify({ name: 'Alice Own' }),
		}),
	);
	await json(
		app.fetch('/api/sections', {
			method: 'POST',
			headers: alice.headers,
			body: JSON.stringify({ projectId: aliceProject.id, name: 'Ideas' }),
		}),
	);

	const ai = await json<Person>(
		app.fetch('/api/ai', { method: 'POST', headers: stefan.headers, body: JSON.stringify({ name: 'Butler' }) }),
	);
	({ token: aiToken } = await json<{ token: string }>(
		app.fetch('/api/ai-tokens', {
			method: 'POST',
			headers: stefan.headers,
			body: JSON.stringify({ aiUserId: ai.id, name: 'bot' }),
		}),
	));
});

const listed = (res: FeedbackProjects) =>
	res.projects.map(project => ({
		name: project.name,
		owner: project.owner?.id ?? null,
		top: project.top,
		sections: project.sections.map(section => section.name),
	}));
const projectsOf = (session: Session, space?: string) =>
	json<FeedbackProjects>(
		app.fetch(`/api/feedback/projects${space ? `?space=${encodeURIComponent(space)}` : ''}`, {
			headers: session.headers,
		}),
	);

describe('/api/feedback/projects', () => {
	test('a node lists its owner every project of theirs, and neither AI accounts nor the signed out anything', async () => {
		const res = await projectsOf(alice);
		expect(res.user.id).toBe(alice.person.id);
		expect(listed(res)).toEqual([{ name: 'Alice Own', owner: null, top: true, sections: ['Ideas'] }]);
		expect(listed(await projectsOf(alice, alice.person.id))).toEqual(listed(res));
		expect((await app.fetch('/api/feedback/projects', { headers: tokenHeaders(aiToken) })).status).toBe(403);
		expect((await app.fetch('/api/feedback/projects')).status).toBe(401);
	});

	test('a node lists a guest its edit-shared projects and only the edit-shared sections of a project shared by its sections, never view-only shares or private projects', async () => {
		const res = await projectsOf(alice, stefan.person.id);
		expect(res.user.id).toBe(alice.person.id);
		expect(res.projects[0]?.id).toBe(editableProjectId);
		expect(listed(res)).toEqual([
			{ name: 'Pandemic', owner: stefan.person.id, top: true, sections: ['Bugs'] },
			{ name: 'Feedback', owner: stefan.person.id, top: false, sections: ['ProcrastiMate'] },
		]);
	});
});
