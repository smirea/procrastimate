import { expect, test } from 'bun:test';
import type { Sources } from '../../shared/api/contract';
import type { Actor } from '../../shared/auth';
import { people, taskAttachments, taskClients, tasks } from '../../shared/db/schema';
import { nodeBehind, syncColumns } from '../../shared/db/sync';
import { bunStore } from './db/bun-store';
import { forgetLegacy, importLegacy, legacyPage, type LegacySource } from './import-legacy';
import { exportNode, importNode } from './node-move';
import { generateSigningKey, importSigningKey, NODE_TOKEN_SECONDS, signNodeToken, tokenVerifier } from './node-token';
import {
	chooseHostedHome,
	json,
	shareWith,
	signUp,
	taskRow,
	testApp,
	upload,
	type Session,
	type TestApp,
} from './test-app';

const ISSUER = 'https://accounts.test';
const guest: Actor = { id: 'guest', name: 'Guest', kind: 'human', ownerId: null };

test('a node token is taken only by the node it was signed for, from the service it trusts, while it lasts', async () => {
	const stored = await generateSigningKey();
	const key = await importSigningKey(stored);
	const now = Date.UTC(2026, 11, 4);
	const { token, expiresAt } = await signNodeToken(key, ISSUER, 'owner', guest, now);
	const verify = tokenVerifier(async () => [stored.publicJwk], ISSUER);

	expect(await verify(token, 'owner', now)).toMatchObject({ id: 'guest', name: 'Guest', kind: 'human' });
	expect(await verify(token, 'someone-else', now)).toBeNull();
	expect(expiresAt).toBe(now + NODE_TOKEN_SECONDS * 1000);
	expect(await verify(token, 'owner', expiresAt + 30_000)).not.toBeNull();
	expect(await verify(token, 'owner', expiresAt + 61_000)).toBeNull();

	expect(await tokenVerifier(async () => [stored.publicJwk], 'https://elsewhere.test')(token, 'owner', now)).toBeNull();
	const forged = await signNodeToken(
		{ kid: stored.kid, key: (await importSigningKey(await generateSigningKey())).key },
		ISSUER,
		'owner',
		guest,
		now,
	);
	expect(await verify(forged.token, 'owner', now)).toBeNull();
});

const sourcesOf = (app: TestApp, session: Session) =>
	json<Sources>(app.fetch('/api/directory/sources', { headers: session.headers }));

test('an account has no node until it chooses one, and nothing of a space answers before', async () => {
	const app = await testApp();
	const fresh = await signUp(app, 'Fresh', undefined, false);
	expect(await sourcesOf(app, fresh)).toEqual({ user: fresh.person.id, home: null, leftover: false, sources: [] });
	expect((await app.fetch('/api/view', { headers: fresh.headers })).status).toBe(412);

	await chooseHostedHome(app, fresh);
	expect(await sourcesOf(app, fresh)).toEqual({
		user: fresh.person.id,
		home: { kind: 'hosted', url: null },
		leftover: false,
		sources: [{ id: fresh.person.id, url: `/n/${fresh.person.id}`, name: 'Fresh' }],
	});
	expect((await app.fetch('/api/view', { headers: fresh.headers })).status).toBe(200);
});

test('a device is told to sync a sharer’s node while something there is shared with it, and its own first', async () => {
	const app = await testApp();
	const owner = await signUp(app, 'Owner');
	const friend = await signUp(app, 'Friend');
	const id = crypto.randomUUID();
	expect(
		await upload(app, owner, [{ op: 'put', table: 'tasks', id, values: taskRow(id, owner.person.id, 'Shared') }]),
	).toEqual([]);
	const ids = async () => (await sourcesOf(app, friend)).sources.map(source => source.id);
	expect(await ids()).toEqual([friend.person.id]);

	await shareWith(app, owner, { kind: 'task', id }, friend.person.id, 'view');
	await app.settled();
	expect(await ids()).toEqual([friend.person.id, owner.person.id]);
	expect(await sourcesOf(app, owner)).toMatchObject({ sources: [{ id: owner.person.id }] });

	const leave = `/api/shares/mine?space=${owner.person.id}`;
	expect((await app.fetch(leave, { method: 'DELETE', headers: friend.headers })).status).toBe(200);
	await app.settled();
	expect(await ids()).toEqual([friend.person.id]);
});

/** A database from before nodes: every user's rows in one, beside the accounts. */
function legacyDatabase() {
	const { driver } = bunStore(':memory:', 'unused');
	driver.exec('CREATE TABLE user (id TEXT PRIMARY KEY, name TEXT, kind TEXT, owner_id TEXT)');
	const insert = (table: string, values: Record<string, unknown>) => {
		const names = Object.keys(values);
		driver.exec(
			`INSERT INTO "${table}" (${names.map(name => `"${name}"`).join(', ')}) VALUES (${names.map(() => '?').join(', ')})`,
			Object.values(values) as never,
		);
	};
	for (const [id, name, kind, owner] of [
		['ann', 'Ann', 'human', null],
		['bob', 'Bob', 'human', null],
		['ann-bot', 'Butler', 'ai', 'ann'],
		['bob-bot', 'Valet', 'ai', 'bob'],
	]) {
		insert('user', { id, name, kind, owner_id: owner });
	}
	const attId = 'att-legacy-1';
	for (const [id, owner] of [
		['a1', 'ann'],
		['a2', 'ann'],
		['b1', 'bob'],
	] as const) {
		insert(
			'tasks',
			taskRow(
				id,
				owner,
				id,
				id === 'a1' ? { attachments: JSON.stringify([{ id: attId, width: 10, height: 10 }]) } : {},
			),
		);
		insert('log', {
			user_id: owner,
			op_id: `legacy-${id}`,
			kind: 'task',
			id,
			op: 'put',
			fields: '{}',
			actor: owner,
			client: JSON.stringify({ kind: 'web', version: '1', device: 'Chrome', os: 'macOS', timeZone: 'UTC' }),
			at: 100,
		});
	}
	return driver;
}

test('a node’s first start copies its owner’s rows out of the old database (WITHOUT ROWID included), rebuilds projections, nobody else’s, and only once', async () => {
	const old = legacyDatabase();
	const source: LegacySource = async (table, after) => legacyPage(old, 'ann', table, after);
	const node = bunStore(':memory:', 'ann');

	let failing = true;
	const cutShort: LegacySource = (table, after) => {
		if (table === 'people' && failing) throw new Error('cut short');
		return source(table, after);
	};
	await expect(importLegacy(node, cutShort, 1)).rejects.toThrow('cut short');
	failing = false;
	await importLegacy(node, cutShort, 1);

	expect(
		node.db
			.select({ id: tasks.id })
			.from(tasks)
			.all()
			.map(row => row.id)
			.sort(),
	).toEqual(['a1', 'a2']);
	expect(
		node.db
			.select({ id: people.id })
			.from(people)
			.all()
			.map(row => row.id)
			.sort(),
	).toEqual(['ann', 'ann-bot', 'bob']);

	expect(node.db.select().from(taskAttachments).all()).toEqual([
		{ owner: 'ann', attachmentId: 'att-legacy-1', taskId: 'a1' },
	]);
	expect(
		node.db
			.select({ owner: taskClients.owner, taskId: taskClients.taskId })
			.from(taskClients)
			.all()
			.sort((a, b) => a.taskId.localeCompare(b.taskId)),
	).toEqual([
		{ owner: 'ann', taskId: 'a1' },
		{ owner: 'ann', taskId: 'a2' },
	]);

	old.exec("INSERT INTO user (id, name, kind) VALUES ('late', 'Late', 'human')");
	expect(await importLegacy(node, source, 2)).toBe(0);
});

test('forgetting a user’s old rows leaves a node started for them later empty, and everyone else’s rows alone', async () => {
	const old = legacyDatabase();
	forgetLegacy(old, 'ann');
	const tasksOf = async (owner: string) => {
		const node = bunStore(':memory:', owner);
		await importLegacy(node, async (table, after) => legacyPage(old, owner, table, after), 1);
		return node.db
			.select({ id: tasks.id })
			.from(tasks)
			.all()
			.map(row => row.id);
	};
	expect(await tasksOf('ann')).toEqual([]);
	expect(await tasksOf('bob')).toEqual(['b1']);
});

test('a space moved to another node arrives whole, replaces what that node held, and makes every device start over', async () => {
	const app = await testApp();
	const owner = await signUp(app, 'Mover');
	const put = (id: string, title: string) => ({
		op: 'put',
		table: 'tasks',
		id,
		values: taskRow(id, owner.person.id, title),
	});
	const [kept, stale] = [crypto.randomUUID(), crypto.randomUUID()];
	expect(await upload(app, owner, [put(kept, 'Kept')])).toEqual([]);
	const source = app.storeOf(owner.person.id);

	const destination = bunStore(':memory:', owner.person.id);
	destination.space.change(server => server.put('tasks', stale, taskRow(stale, owner.person.id, 'Stale') as never));
	const headBefore = destination.space.head();
	const rows = await importNode(destination, await exportNode(source), Date.now());

	expect(rows.tasks).toBe(1);
	const all = (store: typeof source) => store.db.select().from(tasks).all();
	expect(all(destination)).toEqual(all(source));
	expect(destination.space.head()).toBeGreaterThan(headBefore);
});

test('an unauthenticated or forged API token cannot read the human directory through /api/people', async () => {
	const app = await testApp();
	const owner = await signUp(app, 'Owner');
	const forged = await app.fetch('/api/people?q=', {
		headers: { authorization: 'Bearer pm.nonexistent.anything' },
	});
	expect(forged.status).toBe(401);

	const wrongSecret = await app.fetch('/api/people?q=', {
		headers: { authorization: `Bearer pm.${owner.person.id}.wrongsecret` },
	});
	expect(wrongSecret.status).toBe(401);
});

test('a node is behind the app when the app syncs a table or column the node lacks, and never for having more', () => {
	const app = { tasks: ['id', 'title'], labels: ['id'] };
	expect(nodeBehind(app, app)).toBe(false);
	expect(nodeBehind({ tasks: ['id', 'title', 'newer'], labels: ['id'], extra: ['id'] }, app)).toBe(false);
	expect(nodeBehind({ tasks: ['id'], labels: ['id'] }, app)).toBe(true);
	expect(nodeBehind({ tasks: ['id', 'title'] }, app)).toBe(true);
	expect(nodeBehind(syncColumns)).toBe(false);
});
