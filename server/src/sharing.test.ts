import { beforeAll, describe, expect, test } from 'bun:test';
import { eq, inArray } from 'drizzle-orm';
import { access, comments, log, reactions, tasks } from '../../shared/db/schema';
import type { Person, SharedView, ShareView, SpaceView, TargetShares } from '../../shared/sharing';
import {
	aiAccount,
	json,
	ORIGIN,
	type Session,
	shareWith,
	signUp,
	taskRow,
	testApp,
	type TestApp,
	tokenHeaders,
	upload,
} from './test-app';

let app: TestApp;
let owner: Session;
let guest: Session;
beforeAll(async () => {
	app = await testApp();
	owner = await signUp(app, 'Owner');
	guest = await signUp(app, 'Guest');
});

const call = (session: Session, method: string, path: string, body?: unknown) =>
	app.fetch(path, { method, headers: session.headers, body: body === undefined ? undefined : JSON.stringify(body) });

const share = (target: { kind: string; id: string }, grantee: Session, role: 'view' | 'edit') =>
	json<ShareView>(
		call(owner, 'POST', '/api/shares', { target, audience: { kind: 'user', userId: grantee.person.id, role } }),
	);

const accessRows = async (grantee: string) =>
	(await app.dbOf(owner.person.id).select().from(access).where(eq(access.grantee, grantee)))
		.map(row => `${row.kind}:${row.entityId}:${row.role}`)
		.toSorted();

async function newTask(title: string, extra: Record<string, unknown> = {}): Promise<string> {
	const id = crypto.randomUUID();
	expect(
		await upload(app, owner, [{ op: 'put', table: 'tasks', id, values: taskRow(id, owner.person.id, title, extra) }]),
	).toEqual([]);
	return id;
}

describe('sharing a task', () => {
	test('a view share lets the guest see the task and its subtasks, and the access table says so', async () => {
		const parent = await newTask('Plan the trip');
		const child = await newTask('Book flights', { parentId: parent });
		await newTask('Private');
		const view = await share({ kind: 'task', id: parent }, guest, 'view');
		expect(view.grantee?.id).toBe(guest.person.id);
		expect(await accessRows(guest.person.id)).toEqual([`task:${child}:view`, `task:${parent}:view`].toSorted());

		const seen = await json<SpaceView>(call(guest, 'GET', `/api/view?space=${owner.person.id}`));
		expect(seen.tasks.map(task => task.title).toSorted()).toEqual(['Book flights', 'Plan the trip']);
		expect(seen.readOnly.toSorted()).toEqual([child, parent].toSorted());

		const refused = await upload(app, guest, [
			{ op: 'patch', table: 'tasks', id: parent, values: { title: 'Mine now' } },
		]);
		expect(refused).toEqual([{ table: 'tasks', id: parent, reason: 'Not editable in this share' }]);
	});

	test('an edit share lets the guest edit, add subtasks it created, and comment, each stamped with the guest', async () => {
		const parent = await newTask('Groceries');
		await share({ kind: 'task', id: parent }, guest, 'edit');
		expect(
			await upload(app, guest, [
				{ op: 'patch', table: 'tasks', id: parent, values: { title: 'Groceries for Sunday' } },
			]),
		).toEqual([]);
		const sub = crypto.randomUUID();
		expect(
			await upload(app, guest, [
				{ op: 'put', table: 'tasks', id: sub, values: taskRow(sub, owner.person.id, 'Milk', { parentId: parent }) },
			]),
		).toEqual([]);
		const [row] = await app.dbOf(owner.person.id).select().from(tasks).where(eq(tasks.id, sub));
		expect(row).toMatchObject({ userId: owner.person.id, parentId: parent, createdBy: guest.person.id });
		expect(await accessRows(guest.person.id)).toContain(`task:${sub}:edit`);

		const comment = crypto.randomUUID();
		expect(
			await upload(app, guest, [
				{
					op: 'put',
					table: 'comments',
					id: comment,
					values: {
						id: comment,
						user_id: owner.person.id,
						task_id: parent,
						body: 'Got it',
						author_id: 'liar',
						created_at: 1,
						edited_at: null,
					},
				},
			]),
		).toEqual([]);
		const comments = await json<{ comments: { id: string; author: Person }[] }>(
			call(owner, 'GET', `/api/comments?id=${parent}`),
		);
		expect(comments.comments.find(c => c.id === comment)?.author.id).toBe(guest.person.id);
		expect(
			await upload(app, owner, [{ op: 'patch', table: 'comments', id: comment, values: { body: 'edited by owner' } }]),
		).toEqual([{ table: 'comments', id: comment, reason: 'Only the author can edit a comment' }]);
	});

	test('a guest may not graft a task onto the owner’s private tree or into an unshared project', async () => {
		const shared = await newTask('Shared');
		const hidden = await newTask('Hidden');
		await share({ kind: 'task', id: shared }, guest, 'edit');
		const id = crypto.randomUUID();
		expect(
			await upload(app, guest, [
				{ op: 'put', table: 'tasks', id, values: taskRow(id, owner.person.id, 'Graft', { parentId: hidden }) },
			]),
		).toEqual([{ table: 'tasks', id, reason: 'Not editable in this share' }]);
		const refused = await upload(app, guest, [
			{ op: 'patch', table: 'tasks', id: shared, values: { project_id: crypto.randomUUID() } },
			{ op: 'patch', table: 'tasks', id: shared, values: { source_key: 'todoist:task:1' } },
			{ op: 'delete', table: 'tasks', id: hidden },
		]);
		expect(refused.map(entry => entry.reason)).toEqual(['Not editable in this share', 'Not editable in this share']);
		expect((await app.dbOf(owner.person.id).select().from(tasks).where(eq(tasks.id, hidden))).length).toBe(1);
	});

	test('a guest cannot clear the project or parent of the owner’s task', async () => {
		const project = crypto.randomUUID();
		await upload(app, owner, [
			{
				op: 'put',
				table: 'projects',
				id: project,
				values: { id: project, user_id: owner.person.id, name: 'Yard', order: 0, created_at: 1 },
			},
		]);
		const parent = await newTask('Mow', { projectId: project });
		const child = await newTask('Fuel', { projectId: project, parentId: parent });
		await share({ kind: 'project', id: project }, guest, 'edit');
		const reason = 'A guest cannot take a task out of its project or parent';
		expect(
			await upload(app, guest, [
				{ op: 'patch', table: 'tasks', id: parent, values: { project_id: null } },
				{ op: 'patch', table: 'tasks', id: child, values: { parent_id: null } },
			]),
		).toEqual([
			{ table: 'tasks', id: parent, reason },
			{ table: 'tasks', id: child, reason },
		]);
		expect(await upload(app, guest, [{ op: 'patch', table: 'tasks', id: child, values: { title: 'Petrol' } }])).toEqual(
			[],
		);
		const rows = await app
			.dbOf(owner.person.id)
			.select()
			.from(tasks)
			.where(inArray(tasks.id, [parent, child]));
		expect(rows.map(row => [row.title, row.projectId, row.parentId]).toSorted()).toEqual([
			['Mow', project, null],
			['Petrol', project, parent],
		]);
	});

	test('a guest cannot rewrite or move a task it holds no edit row for, whatever id it knows', async () => {
		const project = crypto.randomUUID();
		await upload(app, owner, [
			{
				op: 'put',
				table: 'projects',
				id: project,
				values: { id: project, user_id: owner.person.id, name: 'Garden', order: 0, created_at: 1 },
			},
		]);
		const hidden = await newTask('Private diary');
		await share({ kind: 'project', id: project }, guest, 'edit');
		const refused = { table: 'tasks', id: hidden, reason: 'Not editable in this share' };
		expect(
			await upload(app, guest, [
				{ op: 'patch', table: 'tasks', id: hidden, values: { project_id: project, title: 'Overwritten' } },
			]),
		).toEqual([refused]);
		expect(
			await upload(app, guest, [
				{
					op: 'put',
					table: 'tasks',
					id: hidden,
					values: taskRow(hidden, owner.person.id, 'Put by guest', { projectId: project }),
				},
			]),
		).toEqual([refused]);
		const [row] = await app.dbOf(owner.person.id).select().from(tasks).where(eq(tasks.id, hidden));
		expect([row!.title, row!.projectId]).toEqual(['Private diary', null]);
	});

	test('a guest’s own comment on a task downgraded to view cannot be rewritten by a put naming another task', async () => {
		const first = await newTask('First');
		const second = await newTask('Second');
		await share({ kind: 'task', id: first }, guest, 'edit');
		await share({ kind: 'task', id: second }, guest, 'edit');
		const id = crypto.randomUUID();
		const row = (taskId: string, body: string) => ({
			id,
			user_id: owner.person.id,
			task_id: taskId,
			body,
			created_at: 1,
		});
		expect(await upload(app, guest, [{ op: 'put', table: 'comments', id, values: row(first, 'hello') }])).toEqual([]);
		await share({ kind: 'task', id: first }, guest, 'view');
		expect(await upload(app, guest, [{ op: 'put', table: 'comments', id, values: row(second, 'moved') }])).toEqual([
			{ table: 'comments', id, reason: 'Not editable in this share' },
		]);
		const [stored] = await app.dbOf(owner.person.id).select().from(comments).where(eq(comments.id, id));
		expect([stored!.body, stored!.taskId]).toEqual(['hello', first]);
	});

	test('a guest’s batch admits a subtask’s own subtask and comment in the same batch', async () => {
		const parent = await newTask('Parent');
		await share({ kind: 'task', id: parent }, guest, 'edit');
		const sub = crypto.randomUUID();
		const subSub = crypto.randomUUID();
		const comment = crypto.randomUUID();
		expect(
			await upload(app, guest, [
				{ op: 'put', table: 'tasks', id: sub, values: taskRow(sub, owner.person.id, 'Sub', { parentId: parent }) },
				{
					op: 'put',
					table: 'tasks',
					id: subSub,
					values: taskRow(subSub, owner.person.id, 'Sub sub', { parentId: sub }),
				},
				{
					op: 'put',
					table: 'comments',
					id: comment,
					values: { id: comment, user_id: owner.person.id, task_id: sub, body: 'hi', created_at: 1 },
				},
			]),
		).toEqual([]);
		expect(await accessRows(guest.person.id)).toContain(`task:${subSub}:edit`);
	});

	test('a guest’s undo of deleting an imported task restores it without its import key', async () => {
		const project = crypto.randomUUID();
		await upload(app, owner, [
			{
				op: 'put',
				table: 'projects',
				id: project,
				values: { id: project, user_id: owner.person.id, name: 'Imported', order: 0, created_at: 1 },
			},
		]);
		const id = await newTask('From Todoist', { projectId: project, sourceKey: 'todoist:task:1' });
		await share({ kind: 'project', id: project }, guest, 'edit');
		expect(await upload(app, guest, [{ op: 'delete', table: 'tasks', id }])).toEqual([]);
		const restored = taskRow(id, owner.person.id, 'From Todoist', { projectId: project, sourceKey: 'todoist:task:1' });
		expect(await upload(app, guest, [{ op: 'put', table: 'tasks', id, values: restored }])).toEqual([]);
		const [row] = await app.dbOf(owner.person.id).select().from(tasks).where(eq(tasks.id, id));
		expect([row!.title, row!.sourceKey]).toEqual(['From Todoist', null]);
		const kept = await newTask('Keeps its key', { projectId: project, sourceKey: 'todoist:task:2' });
		expect(
			await upload(app, guest, [
				{
					op: 'put',
					table: 'tasks',
					id: kept,
					values: taskRow(kept, owner.person.id, 'Keeps its key', { projectId: project }),
				},
			]),
		).toEqual([]);
		expect((await app.dbOf(owner.person.id).select().from(tasks).where(eq(tasks.id, kept)))[0]!.sourceKey).toBe(
			'todoist:task:2',
		);
	});

	test('an agent command a guest may only partly do is refused whole', async () => {
		const parent = await newTask('Parent');
		const child = await newTask('Child', { parentId: parent });
		await share({ kind: 'task', id: parent }, guest, 'view');
		await share({ kind: 'task', id: child }, guest, 'edit');
		const response = await call(guest, 'DELETE', `/api/tasks?space=${owner.person.id}&id=${parent}`);
		expect(response.status).toBe(403);
		const left = await app.dbOf(owner.person.id).select({ id: tasks.id }).from(tasks).where(eq(tasks.id, child));
		expect(left.length).toBe(1);
	});

	test('a guest’s re-put of the owner’s task keeps created_by, and a view-only guest cannot comment', async () => {
		const id = await newTask('Keep the author');
		await share({ kind: 'task', id }, guest, 'edit');
		expect(
			await upload(app, guest, [
				{ op: 'put', table: 'tasks', id, values: taskRow(id, owner.person.id, 'Re-put by the guest') },
			]),
		).toEqual([]);
		const [row] = await app.dbOf(owner.person.id).select().from(tasks).where(eq(tasks.id, id));
		expect(row).toMatchObject({ title: 'Re-put by the guest', createdBy: owner.person.id });

		const viewed = await newTask('Read only');
		await share({ kind: 'task', id: viewed }, guest, 'view');
		const comment = crypto.randomUUID();
		expect(
			await upload(app, guest, [
				{
					op: 'put',
					table: 'comments',
					id: comment,
					values: { id: comment, user_id: owner.person.id, task_id: viewed, body: 'psst', created_at: 1 },
				},
			]),
		).toEqual([{ table: 'comments', id: comment, reason: 'Not editable in this share' }]);
		expect(await app.dbOf(owner.person.id).select().from(comments).where(eq(comments.id, comment))).toEqual([]);
	});

	test('a guest deletes only its own comment, and the owner’s stays', async () => {
		const id = await newTask('Talk');
		await share({ kind: 'task', id }, guest, 'edit');
		const theirs = crypto.randomUUID();
		const mine = crypto.randomUUID();
		const row = (commentId: string, body: string) => ({
			id: commentId,
			user_id: owner.person.id,
			task_id: id,
			body,
			created_at: 1,
		});
		expect(
			await upload(app, owner, [{ op: 'put', table: 'comments', id: theirs, values: row(theirs, 'owner') }]),
		).toEqual([]);
		expect(await upload(app, guest, [{ op: 'put', table: 'comments', id: mine, values: row(mine, 'guest') }])).toEqual(
			[],
		);
		expect(
			await upload(app, guest, [
				{ op: 'delete', table: 'comments', id: theirs },
				{ op: 'delete', table: 'comments', id: mine },
			]),
		).toEqual([{ table: 'comments', id: theirs, reason: 'Only the author can delete a comment' }]);
		expect(
			(await app.dbOf(owner.person.id).select().from(comments).where(eq(comments.taskId, id))).map(c => c.id),
		).toEqual([theirs]);
	});

	test('a guest with edit access holds one reaction per task under its own id, and only its author changes it', async () => {
		const id = await newTask('React to me');
		await share({ kind: 'task', id }, guest, 'edit');
		const row = (author: string, emoji: string) => ({
			id: `${id}:${author}`,
			user_id: owner.person.id,
			task_id: id,
			emoji,
			author_id: 'liar',
			created_at: 1,
		});
		const put = (author: string, emoji = '👍') => ({
			op: 'put' as const,
			table: 'reactions',
			id: `${id}:${author}`,
			values: row(author, emoji),
		});
		expect(await upload(app, guest, [put(guest.person.id)])).toEqual([]);
		expect(await upload(app, guest, [put(owner.person.id)])).toEqual([
			{ table: 'reactions', id: `${id}:${owner.person.id}`, reason: 'A reaction’s id names its task and author' },
		]);
		expect(await upload(app, owner, [put(owner.person.id, '👀')])).toEqual([]);
		expect(await upload(app, owner, [{ op: 'delete', table: 'reactions', id: `${id}:${guest.person.id}` }])).toEqual([
			{ table: 'reactions', id: `${id}:${guest.person.id}`, reason: 'Only the author can delete a reaction' },
		]);
		expect(await upload(app, guest, [put(guest.person.id, '🛑')])).toEqual([]);
		const stored = await app.dbOf(owner.person.id).select().from(reactions).where(eq(reactions.taskId, id));
		expect(stored.map(r => [r.authorId, r.emoji]).toSorted()).toEqual(
			[
				[guest.person.id, '🛑'],
				[owner.person.id, '👀'],
			].toSorted(),
		);

		const viewed = await newTask('Look only');
		await share({ kind: 'task', id: viewed }, guest, 'view');
		const reaction = `${viewed}:${guest.person.id}`;
		expect(
			await upload(app, guest, [
				{
					op: 'put',
					table: 'reactions',
					id: reaction,
					values: { ...row(guest.person.id, '👍'), id: reaction, task_id: viewed },
				},
			]),
		).toEqual([{ table: 'reactions', id: reaction, reason: 'Not editable in this share' }]);
	});

	test('revoking the share removes the access rows, and the guest sees nothing', async () => {
		// A second share keeps the space readable, so the view below shows the revoked task gone rather than a 403.
		const kept = await newTask('Kept');
		await share({ kind: 'task', id: kept }, guest, 'view');
		const id = await newTask('Temporary');
		const view = await share({ kind: 'task', id }, guest, 'view');
		expect(await accessRows(guest.person.id)).toContain(`task:${id}:view`);
		expect((await call(owner, 'DELETE', `/api/shares?id=${view.id}`)).status).toBe(200);
		expect(await accessRows(guest.person.id)).not.toContain(`task:${id}:view`);
		const seen = await json<SpaceView>(call(guest, 'GET', `/api/view?space=${owner.person.id}`));
		expect(seen.tasks.map(task => task.id)).toContain(kept);
		expect(seen.tasks.map(task => task.id)).not.toContain(id);
	});

	test('a guest’s delete that fully landed, retried, logs nothing more in either space', async () => {
		const helper = await signUp(app, 'Helper');
		const id = await newTask('Lend the ladder');
		await share({ kind: 'task', id }, helper, 'edit');
		const remove = [{ op: 'delete', table: 'tasks', id, opId: `${id}:delete` }];
		expect(await upload(app, helper, remove)).toEqual([]);
		expect(await accessRows(helper.person.id)).toEqual([]);
		expect(await upload(app, helper, remove)).toEqual([]);
		const logged = await app
			.dbOf(owner.person.id)
			.select({ owner: log.userId, actor: log.actor, op: log.op })
			.from(log)
			.where(eq(log.id, id))
			.orderBy(log.seq);
		expect(logged).toEqual([
			{ owner: owner.person.id, actor: owner.person.id, op: 'put' },
			{ owner: owner.person.id, actor: helper.person.id, op: 'delete' },
		]);
	});
});

describe('sharing a list', () => {
	test('a project’s, section’s, or label’s access row says edit exactly where the guest may add a task', async () => {
		const garden = crypto.randomUUID();
		const beds = crypto.randomUUID();
		const weekend = crypto.randomUUID();
		const shed = crypto.randomUUID();
		const me = owner.person.id;
		expect(
			await upload(app, owner, [
				{
					op: 'put',
					table: 'projects',
					id: garden,
					values: { id: garden, user_id: me, name: 'Garden', created_at: 1 },
				},
				{ op: 'put', table: 'projects', id: shed, values: { id: shed, user_id: me, name: 'Shed', created_at: 2 } },
				{
					op: 'put',
					table: 'sections',
					id: beds,
					values: { id: beds, user_id: me, project_id: garden, name: 'Beds', created_at: 1 },
				},
				{
					op: 'put',
					table: 'labels',
					id: weekend,
					values: { id: weekend, user_id: me, name: 'Weekend', created_at: 1 },
				},
			]),
		).toEqual([]);
		const tulips = await newTask('Plant tulips', {
			projectId: garden,
			sectionId: beds,
			labelIds: JSON.stringify([weekend]),
		});
		const hinges = await newTask('Oil the hinges', { projectId: shed });
		await share({ kind: 'project', id: garden }, guest, 'edit');
		await share({ kind: 'project', id: shed }, guest, 'view');

		const rows = await accessRows(guest.person.id);
		expect(rows).toContain(`project:${garden}:edit`);
		expect(rows).toContain(`section:${beds}:edit`);
		expect(rows).toContain(`task:${tulips}:edit`);
		expect(rows).toContain(`project:${shed}:view`);
		expect(rows).toContain(`task:${hinges}:view`);
		expect(rows).toContain(`label:${weekend}:view`);

		const watered = crypto.randomUUID();
		expect(
			await upload(app, guest, [
				{
					op: 'put',
					table: 'tasks',
					id: watered,
					values: taskRow(watered, me, 'Water', { projectId: garden, sectionId: beds }),
				},
			]),
		).toEqual([]);
		const swept = crypto.randomUUID();
		expect(
			await upload(app, guest, [
				{ op: 'put', table: 'tasks', id: swept, values: taskRow(swept, me, 'Sweep', { projectId: shed }) },
			]),
		).toEqual([{ table: 'tasks', id: swept, reason: 'Not editable in this share' }]);

		await share({ kind: 'label', id: weekend }, guest, 'edit');
		expect(await accessRows(guest.person.id)).toContain(`label:${weekend}:edit`);
		const labelled = crypto.randomUUID();
		expect(
			await upload(app, guest, [
				{
					op: 'put',
					table: 'tasks',
					id: labelled,
					values: taskRow(labelled, me, 'Rake', { labelIds: JSON.stringify([weekend]) }),
				},
			]),
		).toEqual([]);
		expect(await accessRows(guest.person.id)).toContain(`task:${labelled}:edit`);

		// Moving the task out of every shared place leaves the guest's view: the access rows follow the move.
		expect(
			await upload(app, owner, [{ op: 'patch', table: 'tasks', id: labelled, values: { label_ids: '[]' } }]),
		).toEqual([]);
		expect(await accessRows(guest.person.id)).not.toContain(`task:${labelled}:edit`);
	});

	test('deleting a shared project or label takes away what its share reached, and restoring it gives it back', async () => {
		const lister = await signUp(app, 'Lister');
		const me = owner.person.id;
		const [porch, rainy] = [crypto.randomUUID(), crypto.randomUUID()];
		const porchRow = { id: porch, user_id: me, name: 'Porch', created_at: 1 };
		const rainyRow = { id: rainy, user_id: me, name: 'Rainy', created_at: 1 };
		expect(
			await upload(app, owner, [
				{ op: 'put', table: 'projects', id: porch, values: porchRow },
				{ op: 'put', table: 'labels', id: rainy, values: rainyRow },
			]),
		).toEqual([]);
		const paint = await newTask('Paint the porch', { projectId: porch });
		const mop = await newTask('Mop', { labelIds: JSON.stringify([rainy]) });
		const guestRows = await accessRows(guest.person.id);
		await share({ kind: 'project', id: porch }, lister, 'view');
		await share({ kind: 'label', id: rainy }, lister, 'view');
		const shared = [`label:${rainy}:view`, `project:${porch}:view`, `task:${mop}:view`, `task:${paint}:view`];
		expect(await accessRows(lister.person.id)).toEqual(shared.toSorted());
		expect(await accessRows(guest.person.id)).toEqual(guestRows);

		expect(
			await upload(app, owner, [
				{ op: 'delete', table: 'projects', id: porch },
				{ op: 'delete', table: 'labels', id: rainy },
			]),
		).toEqual([]);
		expect(await accessRows(lister.person.id)).toEqual([]);

		expect(
			await upload(app, owner, [
				{ op: 'put', table: 'projects', id: porch, values: porchRow },
				{ op: 'put', table: 'labels', id: rainy, values: rainyRow },
			]),
		).toEqual([]);
		expect(await accessRows(lister.person.id)).toEqual(shared.toSorted());
	});
});

describe('sharing sections', () => {
	const me = () => owner.person.id;
	const grant = (
		target: { kind: string; id: string },
		grantee: Session,
		role: 'view' | 'edit' | null,
		sections: Record<string, 'view' | 'edit'> = {},
	) => call(owner, 'PUT', '/api/shares/grant', { target, userId: grantee.person.id, role, sections });
	const people = (target: { kind: string; id: string }) =>
		json<TargetShares>(call(owner, 'GET', `/api/shares/target?kind=${target.kind}&id=${target.id}`));

	async function projectWithSections(name: string, ...sectionNames: string[]) {
		const project = crypto.randomUUID();
		const ids = sectionNames.map(() => crypto.randomUUID());
		expect(
			await upload(app, owner, [
				{ op: 'put', table: 'projects', id: project, values: { id: project, user_id: me(), name, created_at: 1 } },
				...ids.map((id, i) => ({
					op: 'put',
					table: 'sections',
					id,
					values: { id, user_id: me(), project_id: project, name: sectionNames[i], created_at: 1 },
				})),
			]),
		).toEqual([]);
		return { project, sections: ids };
	}

	test('a person given mixed roles across sections edits only the edit sections, views the view ones, and sees no others', async () => {
		const helper = await signUp(app, 'Helper');
		const {
			project: house,
			sections: [kitchen, attic, porch],
		} = await projectWithSections('House', 'Kitchen', 'Attic', 'Porch');
		const { project: yard } = await projectWithSections('Yard');
		const loose = await newTask('Call the plumber', { projectId: house });
		const dishes = await newTask('Dishes', { projectId: house, sectionId: kitchen });
		const soap = await newTask('Buy soap', { projectId: house, parentId: dishes });
		const boxes = await newTask('Sort boxes', { projectId: house, sectionId: attic });
		const sweep = await newTask('Sweep porch', { projectId: house, sectionId: porch });
		expect(
			(await grant({ kind: 'project', id: house }, helper, null, { [kitchen!]: 'edit', [attic!]: 'view' })).status,
		).toBe(200);
		expect((await grant({ kind: 'project', id: yard }, helper, 'view')).status).toBe(200);

		const rows = await accessRows(helper.person.id);
		expect(rows).toContain(`project:${house}:view`);
		expect(rows).toContain(`section:${kitchen}:edit`);
		expect(rows).toContain(`section:${attic}:view`);
		expect(rows).toContain(`task:${dishes}:edit`);
		expect(rows).toContain(`task:${soap}:edit`);
		expect(rows).toContain(`task:${boxes}:view`);
		for (const hidden of [porch!, sweep, loose]) expect(rows.some(row => row.includes(hidden))).toBe(false);

		const put = (title: string, values: Record<string, unknown>) => {
			const id = crypto.randomUUID();
			return upload(app, helper, [{ op: 'put', table: 'tasks', id, values: taskRow(id, me(), title, values) }]);
		};
		expect(await put('Wipe counters', { projectId: house, sectionId: kitchen })).toEqual([]);
		expect(await put('Fix the hatch', { projectId: house, sectionId: attic })).toHaveLength(1);
		expect(
			await upload(app, helper, [{ op: 'patch', table: 'tasks', id: boxes, values: { title: 'Edited' } }]),
		).toHaveLength(1);
		expect(await put('Fix rail', { projectId: house, sectionId: porch })).toHaveLength(1);
		expect(await put('Call the roofer', { projectId: house })).toHaveLength(1);
		expect(await put('Rake', { projectId: yard, sectionId: kitchen })).toEqual([
			expect.objectContaining({ reason: 'A section belongs to its own project' }),
		]);
	});

	test('granting a person replaces their shares of a project and its sections, supports mixed roles, and empty revokes idempotently', async () => {
		const sharer = await signUp(app, 'Sharer');
		const {
			project: trip,
			sections: [packing, booking],
		} = await projectWithSections('Trip', 'Packing', 'Booking');
		const target = { kind: 'project', id: trip };
		await newTask('Passports', { projectId: trip, sectionId: packing });

		expect((await grant(target, sharer, 'edit')).status).toBe(200);
		expect((await people(target)).people).toEqual([expect.objectContaining({ role: 'edit', sections: {} })]);

		expect((await grant(target, sharer, null, { [packing!]: 'edit', [booking!]: 'view' })).status).toBe(200);
		const listed = (await people(target)).people;
		expect(listed).toHaveLength(1);
		expect(listed[0]).toMatchObject({
			role: null,
			grantee: { id: sharer.person.id },
			sections: { [packing!]: 'edit', [booking!]: 'view' },
		});
		expect(await accessRows(sharer.person.id)).toContain(`project:${trip}:view`);

		// Whole-project role and per-section roles cannot be combined in one grant.
		expect((await grant(target, sharer, 'view', { [packing!]: 'edit' })).status).toBe(400);

		const {
			sections: [other],
		} = await projectWithSections('Elsewhere', 'Other');
		expect((await grant(target, sharer, null, { [other!]: 'view' })).status).toBe(400);

		// Clearing all cells via an empty grant revokes access immediately.
		expect((await grant(target, sharer, null, {})).status).toBe(200);
		expect((await people(target)).people).toEqual([]);
		expect(await accessRows(sharer.person.id)).toEqual([]);

		// Revoking a person who already has no access is idempotent.
		expect(
			(await call(owner, 'DELETE', `/api/shares/grant?kind=project&id=${trip}&userId=${sharer.person.id}`)).status,
		).toBe(200);
		expect(
			(
				await call(
					owner,
					'DELETE',
					`/api/shares/grant?kind=project&id=${crypto.randomUUID()}&userId=${sharer.person.id}`,
				)
			).status,
		).toBe(404);
	});
});

describe('public links', () => {
	test('a public link blanks what stays the owner’s: creators, the import key, attachments, GitHub, and places', async () => {
		const id = await newTask('Ship the fix', {
			createdBy: owner.person.id,
			sourceKey: 'todoist:task:9',
			attachments: JSON.stringify([{ id: 'img', width: 1, height: 1 }]),
			github: JSON.stringify([{ repo: 'smirea/private-repo', number: 4, kind: 'pull' }]),
			location: JSON.stringify({
				name: 'Home',
				address: null,
				latitude: 1,
				longitude: 2,
				radius: 100,
				trigger: 'arrive',
			}),
		});
		const link = await json<ShareView>(
			call(owner, 'POST', '/api/shares', { target: { kind: 'task', id }, audience: { kind: 'link' } }),
		);
		const token = new URL(link.url!).pathname.split('/').at(-1)!;
		const view = await json<SharedView>(app.fetch(`/api/shared?token=${encodeURIComponent(token)}`));
		expect(
			view.tasks.map(({ title, createdBy, sourceKey, attachments, github, location }) => ({
				title,
				createdBy,
				sourceKey,
				attachments,
				github,
				location,
			})),
		).toEqual([
			{ title: 'Ship the fix', createdBy: null, sourceKey: undefined, attachments: [], github: [], location: null },
		]);
	});
});

describe('AI accounts', () => {
	test('an AI account acts in its owner’s whole space through a token and is gone with its account', async () => {
		const { person: ai, token } = await aiAccount(app, owner, 'Butler');
		const headers = tokenHeaders(token);
		const me = await app.fetch('/api/me', { headers });
		expect(me.status).toBe(403);
		const created = await json<{ id: string; createdBy: string }>(
			app.fetch('/api/tasks', { method: 'POST', headers, body: JSON.stringify({ title: 'From the butler' }) }),
		);
		expect(created.createdBy).toBe(ai.id);
		const [row] = await app.dbOf(owner.person.id).select().from(tasks).where(eq(tasks.id, created.id));
		expect(row?.userId).toBe(owner.person.id);
		expect(await accessRows(ai.id)).toEqual([]);

		expect((await call(owner, 'DELETE', `/api/ai?id=${ai.id}`)).status).toBe(200);
		expect((await app.fetch('/api/view', { headers })).status).toBe(401);
	});

	test('only the owner or a managing AI account credits a task to someone else, and only to a person the space knows', async () => {
		const { token } = await aiAccount(app, owner, 'Archivist');
		const asAi = (method: string, path: string, body?: unknown) =>
			app.fetch(path, {
				method,
				headers: tokenHeaders(token),
				body: body === undefined ? undefined : JSON.stringify(body),
			});
		const people = (await json<{ people: Person[] }>(asAi('GET', '/api/people?q='))).people.map(person => person.id);
		expect(people).toContain(owner.person.id);
		expect(people).toContain(guest.person.id);

		const id = await newTask('Filed for the guest');
		const credited = await json<{ createdBy: string; title: string }>(
			asAi('PATCH', `/api/tasks?id=${id}`, { createdBy: guest.person.id }),
		);
		expect(credited).toMatchObject({ createdBy: guest.person.id, title: 'Filed for the guest' });
		expect((await asAi('PATCH', `/api/tasks?id=${id}`, { createdBy: 'nobody' })).status).toBe(400);
		expect((await call(owner, 'PATCH', `/api/tasks?id=${id}`, { createdBy: owner.person.id })).status).toBe(200);

		await share({ kind: 'task', id }, guest, 'edit');
		const space = `space=${owner.person.id}`;
		expect((await call(guest, 'PATCH', `/api/tasks?${space}&id=${id}`, { createdBy: guest.person.id })).status).toBe(
			403,
		);
		const [row] = await app.dbOf(owner.person.id).select().from(tasks).where(eq(tasks.id, id));
		expect(row?.createdBy).toBe(owner.person.id);
	});

	test('a personal token acts as its owner until it is deleted, and is only ever the owner’s', async () => {
		const made = await json<{ id: string; token: string }>(
			call(owner, 'POST', '/api/ai-tokens', { aiUserId: owner.person.id, name: 'Tinycast' }),
		);
		const headers = tokenHeaders(made.token);
		const created = await json<{ createdBy: string }>(
			app.fetch('/api/tasks', { method: 'POST', headers, body: JSON.stringify({ title: 'From the launcher' }) }),
		);
		expect(created.createdBy).toBe(owner.person.id);
		expect((await app.fetch('/api/me', { headers })).status).toBe(200);

		const forGuest = await call(owner, 'POST', '/api/ai-tokens', { aiUserId: guest.person.id, name: 'Theirs' });
		expect(forGuest.status).toBe(404);

		expect((await call(owner, 'DELETE', `/api/ai-tokens?id=${made.id}`)).status).toBe(200);
		expect((await app.fetch('/api/view', { headers })).status).toBe(401);
	});

	test('the agent API sets a reaction instead of toggling it, so a retry never takes it back', async () => {
		const { person: ai, token } = await aiAccount(app, owner, 'Reactor');
		const headers = tokenHeaders(token);
		const task = await newTask('Wire the porch light');
		const set = (emoji: string | null) =>
			json<{ reactions: { emoji: string; authorIds: string[] }[] }>(
				app.fetch(`/api/reactions?id=${task}`, { method: 'PUT', headers, body: JSON.stringify({ emoji }) }),
			);
		expect((await set('👀')).reactions).toEqual([{ emoji: '👀', authorIds: [ai.id] }]);
		expect((await set('👀')).reactions).toEqual([{ emoji: '👀', authorIds: [ai.id] }]);
		expect((await set('❓')).reactions).toEqual([{ emoji: '❓', authorIds: [ai.id] }]);
		const view = await json<{ tasks: { id: string; reactions: unknown }[] }>(app.fetch('/api/view', { headers }));
		expect(view.tasks.find(t => t.id === task)?.reactions).toEqual([{ emoji: '❓', authorIds: [ai.id] }]);
		expect((await set(null)).reactions).toEqual([]);
		expect((await set(null)).reactions).toEqual([]);
	});

	test('an explicit title that holds a phrase saves literal, so editing it in the apps never applies the phrase', async () => {
		const { token } = await aiAccount(app, owner, 'Planner');
		const headers = tokenHeaders(token);
		const add = (body: unknown) =>
			json<{ title: string; titleMode: string; due: unknown; priority: number }>(
				app.fetch('/api/tasks', { method: 'POST', headers, body: JSON.stringify(body) }),
			);
		expect(await add({ title: 'Standup notes 9am tomorrow p1' })).toMatchObject({
			title: 'Standup notes 9am tomorrow p1',
			titleMode: 'literal',
			due: null,
			priority: 4,
		});
		expect((await add({ title: 'Standup notes' })).titleMode).toBe('parse');
		expect((await add({ text: 'Standup notes p1' })).titleMode).toBe('parse');
		expect((await add({ title: 'Standup p1', titleMode: 'parse' })).titleMode).toBe('parse');
	});

	test('a create with a client-made id adds one task however often it is sent, with its attachments', async () => {
		const id = crypto.randomUUID();
		const attachments = [
			{ id: crypto.randomUUID(), width: 1179, height: 2556 },
			{ id: crypto.randomUUID(), name: 'feedback.json', type: 'application/json', bytes: 420 },
		];
		const body = { id, title: 'Shorter rows', attachments };
		const first = await json<{ id: string; title: string; attachments: unknown[] }>(
			call(owner, 'POST', '/api/tasks', body),
		);
		const again = await json<{ id: string; title: string }>(
			call(owner, 'POST', '/api/tasks', { ...body, title: 'A retry never renames it' }),
		);
		expect({ id: first.id, attachments: first.attachments }).toEqual({ id, attachments });
		expect({ id: again.id, title: again.title }).toEqual({ id, title: 'Shorter rows' });
		expect((await app.dbOf(owner.person.id).select().from(tasks).where(eq(tasks.id, id))).length).toBe(1);

		expect((await call(owner, 'POST', '/api/tasks', { id: 'not-a-uuid', title: 'x' })).status).toBe(400);

		expect((await call(owner, 'DELETE', `/api/tasks?id=${id}`)).status).toBe(200);
		const late = await call(owner, 'POST', '/api/tasks', body);
		expect(late.status).toBe(410);
		expect((await app.dbOf(owner.person.id).select().from(tasks).where(eq(tasks.id, id))).length).toBe(0);
	});

	test('the agent API refuses a date or a repeat beside an event, which stands in for both', async () => {
		const { token } = await aiAccount(app, owner, 'Planner');
		const headers = tokenHeaders(token);
		const asAi = (method: string, path: string, body?: unknown) =>
			app.fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
		const task = await json<{ id: string }>(asAi('POST', '/api/tasks', { text: 'Prepare the standup notes' }));
		const occurrence = {
			start: Date.UTC(2026, 9, 20, 9),
			end: Date.UTC(2026, 9, 20, 10),
			original: Date.UTC(2026, 9, 20, 9),
		};
		const event = {
			id: 'standup',
			title: 'Standup',
			allDay: false,
			series: false,
			edge: 'start',
			minutes: 0,
			occurrences: [occurrence],
		};
		const together = await asAi('PATCH', `/api/tasks?id=${task.id}`, {
			event,
			recurrence: { interval: 1, unit: 'day' },
		});
		expect(together.status).toBe(400);
		const linked = await json<{ event: { id: string } | null }>(asAi('PATCH', `/api/tasks?id=${task.id}`, { event }));
		expect(linked.event?.id).toBe('standup');
		const beforeEnd = { ...event, edge: 'beforeEnd', minutes: 1440 };
		const anchored = await json<{ event: unknown }>(asAi('PATCH', `/api/tasks?id=${task.id}`, { event: beforeEnd }));
		expect(anchored.event).toEqual(beforeEnd);
		const dated = await asAi('PATCH', `/api/tasks?id=${task.id}`, { due: { date: '2026-10-20', time: null } });
		expect(await dated.json()).toMatchObject({ message: 'An event stands in for the date and the repeat' });
	});

	test('the agent API reports which app created each task and which wrote to it last', async () => {
		const id = await newTask('Clients');
		const { token } = await aiAccount(app, owner, 'Editor');
		const headers = { ...tokenHeaders(token), 'user-agent': 'curl/8.1' };
		await app.fetch(`/api/tasks?id=${id}`, {
			method: 'PATCH',
			headers,
			body: JSON.stringify({ title: 'Clients, edited' }),
		});
		const view = await json<SpaceView>(app.fetch('/api/view', { headers }));
		const task = view.tasks.find(t => t.id === id)!;
		expect(task.clients.created).toMatchObject({ kind: 'web', device: 'test' });
		expect(task.clients.edited).toMatchObject({ kind: 'api', device: 'curl/8.1' });

		// Delete then restore keeps original created client while recording the restore as edited.
		expect((await app.fetch(`/api/tasks?id=${id}`, { method: 'DELETE', headers })).status).toBe(200);
		expect(
			await upload(app, owner, [
				{ op: 'put', table: 'tasks', id, values: taskRow(id, owner.person.id, 'Clients, restored') },
			]),
		).toEqual([]);
		const restored = (await json<SpaceView>(app.fetch(`/api/view?task=${id}`, { headers }))).tasks[0]!;
		expect(restored.clients.created).toMatchObject({ kind: 'web', device: 'test' });
		expect(restored.clients.edited).toMatchObject({ kind: 'web', device: 'test' });
	});

	test('a filtered agent view narrows tasks by open status, project, task id, or metadata-only while keeping completed-parent rules and guest permissions', async () => {
		const { token, headers: aiHeaders } = await aiAccount(app, owner, 'Filter bot');
		const project = await json<{ id: string }>(
			app.fetch('/api/projects', {
				method: 'POST',
				headers: aiHeaders,
				body: JSON.stringify({ name: `Filtered-${crypto.randomUUID().slice(0, 6)}` }),
			}),
		);
		const otherProject = await json<{ id: string }>(
			app.fetch('/api/projects', {
				method: 'POST',
				headers: aiHeaders,
				body: JSON.stringify({ name: `Other-${crypto.randomUUID().slice(0, 6)}` }),
			}),
		);
		const openId = await newTask('Open in project', { projectId: project.id });
		// Subtask whose stored `projectId` drifted to another project still inherits its root's project under `?project=`.
		const driftedChildId = await newTask('Drifted child', { projectId: otherProject.id, parentId: openId });
		const otherOpenId = await newTask('Open elsewhere', { projectId: otherProject.id });
		const doneParentId = await newTask('Done parent', { projectId: project.id, completedAt: 1000 });
		const childOfDoneId = await newTask('Child of done parent', { projectId: project.id, parentId: doneParentId });
		expect(
			(
				await app.fetch(`/api/reactions?id=${openId}`, {
					method: 'PUT',
					headers: aiHeaders,
					body: JSON.stringify({ emoji: '👀' }),
				})
			).status,
		).toBe(200);

		const metaOnly = await json<SpaceView>(app.fetch('/api/view?tasks=none', { headers: aiHeaders }));
		expect(metaOnly.tasks).toEqual([]);
		expect(metaOnly.projects.some(p => p.id === project.id)).toBe(true);

		const openInProject = await json<SpaceView>(
			app.fetch(`/api/view?tasks=open&project=${project.id}&clients=false`, { headers: aiHeaders }),
		);
		expect(openInProject.tasks.map(t => t.id).toSorted()).toEqual([openId, driftedChildId].toSorted());
		const openTask = openInProject.tasks.find(t => t.id === openId)!;
		const driftedTask = openInProject.tasks.find(t => t.id === driftedChildId)!;
		expect(driftedTask.projectId).toBe(project.id);
		expect(openTask.clients).toEqual({ created: null, edited: null });
		expect(openTask.reactions).toHaveLength(1);
		expect(openInProject.tasks.some(t => t.id === doneParentId || t.id === childOfDoneId || t.id === otherOpenId)).toBe(
			false,
		);

		const single = await json<SpaceView>(app.fetch(`/api/view?task=${childOfDoneId}`, { headers: aiHeaders }));
		expect(single.tasks.map(t => t.id)).toEqual([childOfDoneId]);
		expect(single.tasks[0]!.parentId).toBe(doneParentId);
		expect(single.tasks[0]!.projectId).toBe(project.id);

		const singleOpen = await json<SpaceView>(
			app.fetch(`/api/view?tasks=open&task=${childOfDoneId}`, { headers: aiHeaders }),
		);
		expect(singleOpen.tasks).toEqual([]);

		// Narrow guest stays restricted to their share and keeps readOnly accurate under filters.
		await shareWith(app, owner, { kind: 'task', id: openId }, guest.person.id, 'view');
		const guestOpen = await json<SpaceView>(
			call(guest, 'GET', `/api/view?space=${owner.person.id}&tasks=open&project=${project.id}&clients=false`),
		);
		expect(guestOpen.tasks.map(t => t.id).toSorted()).toEqual([openId, driftedChildId].toSorted());
		expect(guestOpen.readOnly.toSorted()).toEqual([openId, driftedChildId].toSorted());
		const guestHidden = await json<SpaceView>(
			call(guest, 'GET', `/api/view?space=${owner.person.id}&task=${otherOpenId}`),
		);
		expect(guestHidden.tasks).toEqual([]);
		expect(guestHidden.readOnly).toEqual([]);
		void token;
	});

	test('an AI account with only a task shared sees that task and its activity, and nothing else', async () => {
		const shown = await newTask('For the bot');
		const hidden = await newTask('Not for the bot');
		const { person: ai, token } = await aiAccount(app, owner, 'Narrow');
		const { shares } = await json<{ shares: ShareView[] }>(call(owner, 'GET', '/api/shares'));
		const whole = shares.find(s => s.grantee?.id === ai.id && s.target.kind === 'space')!;
		expect((await call(owner, 'DELETE', `/api/shares?id=${whole.id}`)).status).toBe(200);
		await json<ShareView>(
			call(owner, 'POST', '/api/shares', {
				target: { kind: 'task', id: shown },
				audience: { kind: 'user', userId: ai.id, role: 'view' },
			}),
		);
		const headers = tokenHeaders(token);
		const view = await json<SpaceView>(app.fetch('/api/view', { headers }));
		expect(view.tasks.map(task => task.id)).toEqual([shown]);
		expect((await app.fetch(`/api/activity?id=${shown}`, { headers })).status).toBe(200);
		expect((await app.fetch(`/api/activity?id=${hidden}`, { headers })).status).toBe(404);
		expect((await app.fetch(`/api/comments?id=${hidden}`, { headers })).status).toBe(404);
	});

	test('an AI account checks access like a person: rows for a narrowed share, none as the whole space’s manager', async () => {
		const project = crypto.randomUUID();
		expect(
			await upload(app, owner, [
				{
					op: 'put',
					table: 'projects',
					id: project,
					values: { id: project, user_id: owner.person.id, name: 'Errands', created_at: 1 },
				},
			]),
		).toEqual([]);
		const inside = await newTask('Buy stamps', { projectId: project });
		const outside = await newTask('Not the bot’s');
		const { person: ai, headers } = await aiAccount(app, owner, 'Errand bot');
		expect(await accessRows(ai.id)).toEqual([]);
		const { shares } = await json<{ shares: ShareView[] }>(call(owner, 'GET', '/api/shares'));
		const whole = shares.find(s => s.grantee?.id === ai.id && s.target.kind === 'space')!;
		await call(owner, 'DELETE', `/api/shares?id=${whole.id}`);
		await shareWith(app, owner, { kind: 'project', id: project }, ai.id, 'edit');
		expect(await accessRows(ai.id)).toEqual([`project:${project}:edit`, `task:${inside}:edit`]);
		const edit = (id: string) =>
			app.fetch(`/api/tasks?id=${id}&space=${owner.person.id}`, {
				method: 'PATCH',
				headers,
				body: JSON.stringify({ title: 'Edited by the bot' }),
			});
		expect((await edit(inside)).status).toBe(200);
		expect((await edit(outside)).status).toBe(404);
		const [row] = await app
			.dbOf(owner.person.id)
			.select({ title: tasks.title })
			.from(tasks)
			.where(eq(tasks.id, inside));
		expect(row).toEqual({ title: 'Edited by the bot' });
		expect((await call(owner, 'DELETE', `/api/ai?id=${ai.id}`)).status).toBe(200);
		expect(await accessRows(ai.id)).toEqual([]);
	});
});

describe('people search', () => {
	test('a name or email prefix finds every human with their email, an empty one lists them all, never the caller', async () => {
		const email = `stranger-${crypto.randomUUID()}@procrastimate.test`;
		const signedUp = await app.fetch('/api/auth/sign-up/email', {
			method: 'POST',
			headers: { 'content-type': 'application/json', origin: ORIGIN },
			body: JSON.stringify({ email, password: 'test-password-1', name: 'Stranger' }),
		});
		expect(signedUp.status).toBe(200);
		const stranger = (await signedUp.json()) as { user: { id: string } };
		await aiAccount(app, owner, 'Scout');
		await aiAccount(app, guest, 'Elsewhere bot');
		const search = async (q: string) =>
			(await json<{ people: Person[] }>(call(owner, 'GET', `/api/people?q=${encodeURIComponent(q)}`))).people;
		const strangerFound: Person = { id: stranger.user.id, name: 'Stranger', kind: 'human', ownerId: null, email };
		expect(await search(email.toUpperCase())).toEqual([strangerFound]);
		expect(await search('Stra')).toEqual([strangerFound]);
		expect(await search(email.slice(0, 12))).toEqual([strangerFound]);
		const everyone = (await search('')).map(person => person.name);
		expect(everyone).toContain('Guest');
		expect(everyone).toContain('Stranger');
		expect(everyone).toContain('Scout');
		expect(everyone).not.toContain('Owner');
		expect(everyone).not.toContain('Elsewhere bot');
		expect((await search('Scout'))[0]?.email).toBeUndefined();
	});

	test('people search finds a foreign AI account only when credited on a visible task', async () => {
		const guestBot = await aiAccount(app, guest, `GuestBot-${crypto.randomUUID().slice(0, 6)}`);
		const unsharedOwnerBot = await aiAccount(app, owner, `Unshared-${crypto.randomUUID().slice(0, 6)}`);
		const creatorBot = await aiAccount(app, owner, `Creator-${crypto.randomUUID().slice(0, 6)}`);
		const completerBot = await aiAccount(app, owner, `Completer-${crypto.randomUUID().slice(0, 6)}`);

		const ownerPeople = (await json<{ people: Person[] }>(call(owner, 'GET', '/api/people?q='))).people.map(p => p.id);
		expect(ownerPeople).not.toContain(guestBot.person.id);

		const guestBefore = (await json<{ people: Person[] }>(call(guest, 'GET', '/api/people?q='))).people.map(p => p.id);
		expect(guestBefore).not.toContain(unsharedOwnerBot.person.id);
		expect(guestBefore).not.toContain(creatorBot.person.id);
		expect(guestBefore).not.toContain(completerBot.person.id);

		const botTask = await json<{ id: string }>(
			app.fetch('/api/tasks', {
				method: 'POST',
				headers: creatorBot.headers,
				body: JSON.stringify({ title: 'Bot made this' }),
			}),
		);
		expect(
			(await app.fetch(`/api/tasks/complete?id=${botTask.id}`, { method: 'POST', headers: completerBot.headers }))
				.status,
		).toBe(200);
		await shareWith(app, owner, { kind: 'task', id: botTask.id }, guest.person.id, 'view');

		const guestAfter = (await json<{ people: Person[] }>(call(guest, 'GET', '/api/people?q='))).people.map(p => p.id);
		expect(guestAfter).toContain(creatorBot.person.id);
		expect(guestAfter).toContain(completerBot.person.id);
		expect(guestAfter).not.toContain(unsharedOwnerBot.person.id);
	});
});
