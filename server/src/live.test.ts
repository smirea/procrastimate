import { beforeAll, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { seriesOf, type Commit, type LiveMessage } from 'sync-engine/core';
import { session } from './db/auth-schema';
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
const commits: Commit[] = [];
beforeAll(async () => {
	app = await testApp();
	app.store.onCommit(commit => void commits.push(commit));
});

const sessionOf = async (signed: Session) =>
	(await app.db.select({ id: session.id }).from(session).where(eq(session.userId, signed.person.id)))[0]!.id;

/** The reader a device's socket opens as, at the engine's revision 1. */
const socketOf = async (from: Device): Promise<Reader> =>
	readerOf(new Request(`${ORIGIN}/api/live?rev=1&client=${from.client}`), {
		actor: from.session.person.id,
		session: await sessionOf(from.session),
	});

/** What the last commit sends a socket. */
const sent = (reader: Reader) => sender(app.store, commits.at(-1)!)(reader);
const keys = (message: ReturnType<typeof sent>) =>
	((JSON.parse(message as string) as LiveMessage).rows ?? []).map(row => `${row.table}:${row.id}`);

const put = (owner: Session, id: string, title: string) =>
	({ op: 'put', table: 'tasks', id, values: taskRow(id, owner.person.id, title) }) as const;

test('a commit reaches the other devices of its user as the rows it changed, and the device that wrote it as nothing', async () => {
	const owner = await signUp(app, 'Owner');
	const [laptop, phone] = [device(owner), device(owner)];
	const id = crypto.randomUUID();
	await syncAs(app, laptop, [put(owner, id, 'Milk')]);

	expect(keys(sent(await socketOf(phone)))).toEqual([`tasks:${id}`]);
	expect(sent(await socketOf(laptop))).toBeNull();
});

test('a socket is sent the rows of another space only where they are shared with its user, and the head either way', async () => {
	const host = await signUp(app, 'Host');
	const guest = await signUp(app, 'Guest');
	const [laptop, phone] = [device(host), await socketOf(device(guest))];
	const [shared, hidden] = [crypto.randomUUID(), crypto.randomUUID()];
	await syncAs(app, laptop, [put(host, shared, 'Shared'), put(host, hidden, 'Hidden')]);
	await shareWith(app, host, { kind: 'task', id: shared }, guest.person.id, 'view');

	await syncAs(app, laptop, [{ op: 'patch', table: 'tasks', id: hidden, values: { title: 'Still hidden' } }]);
	const nothing = JSON.parse(sent(phone) as string) as LiveMessage;
	expect(nothing).toEqual({ head: commits.at(-1)!.head, from: commits.at(-1)!.from, rows: [] });

	await syncAs(app, laptop, [{ op: 'patch', table: 'tasks', id: shared, values: { title: 'Renamed' } }]);
	expect(keys(sent(phone))).toEqual([`tasks:${shared}`]);
});

test('a socket is sent a commit as its own revision reads it, also after another socket of its user was sent it', async () => {
	const owner = await signUp(app, 'Pulse');
	const [laptop, phone, tablet] = [device(owner), device(owner), device(owner)];
	const id = crypto.randomUUID();
	const series = JSON.stringify(Array.from({ length: 60 }, (_, n) => [1_765_200_000 + n * 60, 60 + n]));
	await syncAs(app, laptop, [
		{ op: 'put', table: 'tasks', id, values: { ...taskRow(id, owner.person.id, 'Pulse'), notes: series } },
	]);

	const messageFor = sender(app.store, commits.at(-1)!);
	const notes = (reader: Reader): unknown =>
		(JSON.parse(messageFor(reader) as string) as { rows: { values: { notes: unknown } }[] }).rows[0]!.values.notes;
	expect(notes({ ...(await socketOf(phone)), rev: 2 })).toEqual(seriesOf(series));
	expect(notes(await socketOf(tablet))).toBe(series);
});

test('a socket whose session was signed out since it opened is closed, not sent the commit', async () => {
	const owner = await signUp(app, 'Leaver');
	const phone = await socketOf(device(owner));
	await app.fetch('/api/auth/sign-out', { method: 'POST', headers: owner.headers });

	const other = await signUp(app, 'Stayer');
	await syncAs(app, device(other), [put(other, crypto.randomUUID(), 'Eggs')]);
	expect(sent(phone)).toBe(CLOSED);
});

test('a socket opened with no session is sent the head and never a row, so it pulls with its credential', async () => {
	const owner = await signUp(app, 'Token');
	const laptop = device(owner);
	const reader = readerOf(new Request(`${ORIGIN}/api/live?rev=1&client=${crypto.randomUUID()}`), {
		actor: owner.person.id,
		session: null,
	});
	await syncAs(app, laptop, [put(owner, crypto.randomUUID(), 'Bread')]);
	expect(JSON.parse(sent(reader) as string)).toEqual({ head: commits.at(-1)!.head });
});
