import { beforeAll, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { tasks } from '../../shared/db/schema';
import type { AgentTask } from '../../shared/sharing';
import { loadFamilies } from './space';
import { aiAccount, json, signUp, testApp, type Session, type TestApp } from './test-app';

let app: TestApp;
beforeAll(async () => {
	app = await testApp();
});

type Caller = { headers: Record<string, string> };
const call = <T>(as: Caller, method: string, path: string, body?: unknown) =>
	json<T>(
		app.fetch(path, { method, headers: as.headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
	);
const add = (as: Caller, title: string, parentId?: string) =>
	call<AgentTask>(as, 'POST', '/api/tasks', { title, ...(parentId && { parentId }) });
const stored = (owner: Session) =>
	Object.fromEntries(
		app
			.dbOf(owner.person.id)
			.select()
			.from(tasks)
			.where(eq(tasks.userId, owner.person.id))
			.all()
			.map(task => [task.title, task]),
	);
const titles = (rows: Record<string, { completedAt: number | null }>, done: boolean) =>
	Object.keys(rows)
		.filter(title => (rows[title]!.completedAt !== null) === done)
		.toSorted();

/**
 * Two families and a task on its own, written by the space's AI account. It manages the space, so like the owner
 * its commands read the family of the task they name.
 */
async function space() {
	const owner = await signUp(app, 'Owner');
	const bot = await aiAccount(app, owner);
	const chores = await add(bot, 'Chores');
	const dishes = await add(bot, 'Dishes', chores.id);
	const rinse = await add(bot, 'Rinse', dishes.id);
	const laundry = await add(bot, 'Laundry', chores.id);
	const trip = await add(bot, 'Trip');
	const pack = await add(bot, 'Pack', trip.id);
	const loose = await add(bot, 'Loose');
	return { owner, bot, chores, dishes, rinse, laundry, trip, pack, loose };
}

test('a command about a task reads its root, everything under that root and the newest task of the space, and no other task', async () => {
	const { owner, rinse, pack } = await space();
	const read = (ids: string[]) => loadFamilies(app.dbOf(owner.person.id), owner.person.id, ids).map(task => task.title);
	expect(read([rinse.id])).toEqual(['Chores', 'Dishes', 'Rinse', 'Laundry', 'Loose']);
	expect(read([pack.id, rinse.id])).toEqual(['Chores', 'Dishes', 'Rinse', 'Laundry', 'Trip', 'Pack', 'Loose']);
	expect(read([])).toEqual(['Loose']);
	expect(read([crypto.randomUUID()])).toEqual(['Loose']);
});

test('completing a task completes every open task under it and none outside its family', async () => {
	const { owner, bot, chores } = await space();
	await call(bot, 'POST', `/api/tasks/complete?id=${chores.id}`);
	expect(titles(stored(owner), true)).toEqual(['Chores', 'Dishes', 'Laundry', 'Rinse']);
	expect(titles(stored(owner), false)).toEqual(['Loose', 'Pack', 'Trip']);
});

test('reopening a subtask reopens the completed tasks above it and leaves its siblings done', async () => {
	const { owner, bot, chores, rinse } = await space();
	await call(bot, 'POST', `/api/tasks/complete?id=${chores.id}`);
	await call(bot, 'POST', `/api/tasks/reopen?id=${rinse.id}`);
	expect(titles(stored(owner), true)).toEqual(['Laundry']);
});

test('a command about a task whose stored parents loop reads the loop once, and every task of it or under it as top level', async () => {
	const { owner, bot, chores, rinse } = await space();
	app.dbOf(owner.person.id).update(tasks).set({ parentId: rinse.id }).where(eq(tasks.id, chores.id)).run();
	expect(loadFamilies(app.dbOf(owner.person.id), owner.person.id, [rinse.id]).map(task => task.title)).toEqual([
		'Chores',
		'Dishes',
		'Rinse',
		'Laundry',
		'Loose',
	]);
	await call(bot, 'POST', `/api/tasks/complete?id=${chores.id}`);
	expect(titles(stored(owner), true)).toEqual(['Chores']);
});

test('deleting a task deletes everything under it and nothing else', async () => {
	const { owner, bot, dishes } = await space();
	await call(bot, 'DELETE', `/api/tasks?id=${dishes.id}`);
	expect(Object.keys(stored(owner)).toSorted()).toEqual(['Chores', 'Laundry', 'Loose', 'Pack', 'Trip']);
});

test('a new subtask goes last among its siblings and is dated after the newest task of the space', async () => {
	const { owner, bot, chores } = await space();
	await add(bot, 'Fold', chores.id);
	const { Fold, Laundry, Dishes, ...rest } = stored(owner);
	expect([Dishes!.order, Laundry!.order, Fold!.order]).toEqual([0, 1, 2]);
	expect(Fold!.createdAt).toBeGreaterThan(
		Math.max(Laundry!.createdAt, ...Object.values(rest).map(task => task.createdAt)),
	);
});

test('a subtask added under a completed task reopens it and the completed tasks above it', async () => {
	const { owner, bot, chores, dishes } = await space();
	await call(bot, 'POST', `/api/tasks/complete?id=${chores.id}`);
	await add(bot, 'Dry', dishes.id);
	expect(titles(stored(owner), true)).toEqual(['Laundry', 'Rinse']);
});

test('moving a task to a project moves every task under it and no other', async () => {
	const { owner, bot, chores } = await space();
	const home = await call<{ id: string }>(owner, 'POST', '/api/projects', { name: 'Home' });
	await call(bot, 'PATCH', `/api/tasks?id=${chores.id}`, { projectId: home.id });
	const rows = stored(owner);
	expect(
		Object.keys(rows)
			.filter(title => rows[title]!.projectId === home.id)
			.toSorted(),
	).toEqual(['Chores', 'Dishes', 'Laundry', 'Rinse']);
});
