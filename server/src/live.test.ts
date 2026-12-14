import { beforeAll, expect, test } from 'bun:test';
import { seriesOf, type Commit, type LiveMessage } from 'sync-engine/core';
import { CLOSED, readerOf, sender, type Reader } from './live';
import {
	device,
	ORIGIN,
	shareWith,
	signUp,
	syncAs,
	taskRow,
	testApp,
	type Device,
	type Session,
	type TestApp,
} from './test-app';

let app: TestApp;
beforeAll(async () => {
	app = await testApp();
});

const commitsByOwner = new Map<string, Commit[]>();
function watchCommits(ownerId: string): Commit[] {
	let list = commitsByOwner.get(ownerId);
	if (!list) {
		list = [];
		commitsByOwner.set(ownerId, list);
		app.storeOf(ownerId).onCommit(commit => void list!.push(commit));
	}
	return list;
}

const FUTURE = Date.now() + 60 * 60_000;

/** The reader a device's socket opens as, at the engine's revision 1. */
const socketOf = (from: Device, expiresAt: number | null = FUTURE): Reader =>
	readerOf(new Request(`${ORIGIN}/api/live?rev=1&client=${from.client}`), {
		actor: from.session.person.id,
		expiresAt,
	});

/** What the last commit on `owner`'s node sends a socket. */
const sent = (owner: Session, reader: Reader, now?: number) => {
	const list = watchCommits(owner.person.id);
	return sender(app.storeOf(owner.person.id), list.at(-1)!, now)(reader);
};
const keys = (message: ReturnType<typeof sent>) =>
	((JSON.parse(message as string) as LiveMessage).rows ?? []).map(row => `${row.table}:${row.id}`);

const put = (owner: Session, id: string, title: string) =>
	({ op: 'put', table: 'tasks', id, values: taskRow(id, owner.person.id, title) }) as const;

test('a commit reaches the other devices of its user as the rows it changed, and the device that wrote it as nothing', async () => {
	const owner = await signUp(app, 'Owner');
	watchCommits(owner.person.id);
	const [laptop, phone] = [device(owner), device(owner)];
	const id = crypto.randomUUID();
	await syncAs(app, laptop, [put(owner, id, 'Milk')]);

	expect(keys(sent(owner, socketOf(phone)))).toEqual([`tasks:${id}`]);
	expect(sent(owner, socketOf(laptop))).toBeNull();
});

test('a socket on a node is sent rows only where they are shared with its user, and the head either way', async () => {
	const host = await signUp(app, 'Host');
	const guest = await signUp(app, 'Guest');
	const commits = watchCommits(host.person.id);
	const [laptop, phone] = [device(host), socketOf(device(guest))];
	const [shared, hidden] = [crypto.randomUUID(), crypto.randomUUID()];
	await syncAs(app, laptop, [put(host, shared, 'Shared'), put(host, hidden, 'Hidden')]);
	await shareWith(app, host, { kind: 'task', id: shared }, guest.person.id, 'view');

	await syncAs(app, laptop, [{ op: 'patch', table: 'tasks', id: hidden, values: { title: 'Still hidden' } }]);
	const nothing = JSON.parse(sent(host, phone) as string) as LiveMessage;
	expect(nothing).toEqual({ head: commits.at(-1)!.head, from: commits.at(-1)!.from, rows: [] });

	await syncAs(app, laptop, [{ op: 'patch', table: 'tasks', id: shared, values: { title: 'Renamed' } }]);
	expect(keys(sent(host, phone))).toEqual([`tasks:${shared}`]);
});

test('a socket is sent a commit as its own revision reads it, also after another socket of its user was sent it', async () => {
	const owner = await signUp(app, 'Pulse');
	const commits = watchCommits(owner.person.id);
	const [laptop, phone, tablet] = [device(owner), device(owner), device(owner)];
	const id = crypto.randomUUID();
	const series = JSON.stringify(Array.from({ length: 60 }, (_, n) => [1_765_200_000 + n * 60, 60 + n]));
	await syncAs(app, laptop, [
		{ op: 'put', table: 'tasks', id, values: { ...taskRow(id, owner.person.id, 'Pulse'), notes: series } },
	]);

	const messageFor = sender(app.storeOf(owner.person.id), commits.at(-1)!);
	const notes = (reader: Reader): unknown =>
		(JSON.parse(messageFor(reader) as string) as { rows: { values: { notes: unknown } }[] }).rows[0]!.values.notes;
	expect(notes({ ...socketOf(phone), rev: 2 })).toEqual(seriesOf(series));
	expect(notes(socketOf(tablet))).toBe(series);
});

test('a socket whose node token has expired since it opened is closed, not sent the commit', async () => {
	const owner = await signUp(app, 'Leaver');
	watchCommits(owner.person.id);
	const expiresAt = Date.now() + 1000;
	const phone = socketOf(device(owner), expiresAt);
	await syncAs(app, device(owner), [put(owner, crypto.randomUUID(), 'Eggs')]);
	expect(sent(owner, phone, expiresAt)).toBe(CLOSED);
});

test('a socket opened without a token expiry is sent the head and never a row, so it pulls with its credential', async () => {
	const owner = await signUp(app, 'Token');
	const commits = watchCommits(owner.person.id);
	const laptop = device(owner);
	const reader = socketOf(device(owner), null);
	await syncAs(app, laptop, [put(owner, crypto.randomUUID(), 'Bread')]);
	expect(JSON.parse(sent(owner, reader) as string)).toEqual({ head: commits.at(-1)!.head });
});
