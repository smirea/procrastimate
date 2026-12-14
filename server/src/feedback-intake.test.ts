import { expect, test } from 'bun:test';
import { titleSuggestion } from './feedback-intake';
import { chooseHostedHome, json, signUp, testApp } from './test-app';

type View = {
	tasks: { title: string; notes: string; projectId: string; sectionId: string; attachments: { name?: string }[] }[];
	projects: { id: string; name: string }[];
	sections: { id: string; name: string }[];
};

const post = (id: string) => {
	const form = new FormData();
	form.set('id', id);
	form.set('title', 'Lists Feedback: 1 change');
	form.set('image', new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'feedback.png', { type: 'image/png' }));
	const report = { items: [{ number: 1, title: 'Add task', text: 'make it\nbigger' }] };
	form.set('report', new File([JSON.stringify(report)], 'feedback.json', { type: 'application/json' }));
	return form;
};

test('feedback from anyone signed in is filed once in the owner’s Feedback project, naming who sent it, and stays the owner’s', async () => {
	const app = await testApp();
	const owner = await signUp(app, 'Stefan', undefined, false);
	app.config.ownerId = owner.person.id;
	await chooseHostedHome(app, owner);
	const friend = await signUp(app, 'Friend');
	const { 'content-type': _, ...headers } = friend.headers;
	const submit = () => app.fetch('/api/feedback/submit', { method: 'POST', headers, body: post('post-1') });

	expect((await submit()).status).toBe(200);
	expect((await submit()).status).toBe(200);
	expect((await app.fetch('/api/feedback/submit', { method: 'POST', body: post('post-2') })).status).toBe(401);

	const view = await json<View>(app.fetch('/api/view', { headers: owner.headers }));
	expect(view.tasks).toHaveLength(1);
	const [task] = view.tasks;
	expect(task!.title).toBe('Lists Feedback: 1 change');
	expect(task!.notes).toContain('From Friend (');
	expect(view.projects.find(project => project.id === task!.projectId)?.name).toBe('Feedback');
	expect(view.sections.find(section => section.id === task!.sectionId)?.name).toBe('ProcrastiMate');
	expect(task!.attachments.map(file => file.name)).toEqual(['feedback.png', 'feedback.json']);

	const mine = await json<View>(app.fetch('/api/view', { headers: friend.headers }));
	expect(mine.tasks).toEqual([]);
	expect((await app.fetch(`/api/view?space=${owner.person.id}`, { headers: friend.headers })).status).toBe(403);
});

test('a webhook post’s name and items make the suggestion a task is named from', () => {
	expect(
		titleSuggestion('Lists Feedback: 2 changes', { items: [{ title: 'Add task', text: 'make it\nbigger' }] }),
	).toEqual({
		subject: 'Lists Feedback',
		count: 1,
		prompt: '- On Add task: make it bigger',
	});
	expect(titleSuggestion('Lists Feedback: 0 changes', { items: [] })).toBeUndefined();
});
