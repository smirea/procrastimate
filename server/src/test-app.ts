import { getTableColumns } from 'drizzle-orm';
import type { SyncResponse, Write } from 'sync-engine/core';
import { CLIENT_HEADER, DEVICE_HEADER } from '../../shared/auth';
import { tasks } from '../../shared/db/schema';
import type { Person, ShareView } from '../../shared/sharing';
import type { R2Bucket } from '@cloudflare/workers-types';
import type { QuotaController } from 'sync-engine/cloudflare';
import { config, withLocalStandIns, type Config, type Env } from './config';
import { bunDatabase, bunStore } from './db/bun-store';
import type { Db } from './db/sqlite';
import type { Store } from './db/store';
import type { Live } from './live';
import { errorResponse } from './errors';
import { createLocal, type Local } from './local';
import { localBucket } from './local-bucket';

/**
 * The servers under test: the account service over a fresh in-memory database, and a node per user, each over its
 * own, made the first time something asks for it, behind the same handlers the Durable Objects serve. Tests call
 * routes the way clients do; `node` is for the few that read what a route cannot show.
 */

export const ORIGIN = 'https://procrastimate.test';

export async function testEnv(overrides: Partial<Env> = {}): Promise<Env> {
	return { ...(await withLocalStandIns({})), ...overrides };
}

let bucket: R2Bucket | undefined;
/** One bucket for the whole test run; ids keep tests apart. */
export const testBucket = () => (bucket ??= localBucket(null));

export type TestApp = Omit<Local, 'fetch'> & {
	config: Config;
	/** A request to the account service, which passes what is not its own to the caller's node, or to `/n/<user>/api/...`, a node itself. */
	fetch: (path: string, init?: RequestInit) => Promise<Response>;
	/** The database of a signed-up user's node, for what no route shows. */
	dbOf: (owner: string) => Db;
	/** The store of a signed-up user's node. */
	storeOf: (owner: string) => Store;
	/** Every SQL statement Drizzle ran, on the account service or a node, since the last `statements.length = 0`. */
	statements: string[];
	/** Every head a node published to its sync sockets. */
	published: number[];
	/** Settles once the work the nodes deferred so far is done. */
	settled: () => Promise<void>;
};

/** Fresh databases, migrated, with the servers on top. Sockets are refused. */
export async function testApp(
	options: { env?: Partial<Env>; fetch?: typeof fetch; quota?: QuotaController } = {},
): Promise<TestApp> {
	const statements: string[] = [];
	const published: number[] = [];
	const env = await testEnv(options.env);
	const live: Live = {
		accept: () => errorResponse('NOT_IMPLEMENTED', 'No sockets in tests'),
		publish: commit => void published.push(commit.head),
	};
	const deferred: Promise<void>[] = [];
	const settings = config(env);
	const stores = new Map<string, Store>();
	const storeOf = (owner: string) => {
		const store = stores.get(owner);
		if (!store) throw new Error(`No node started for ${owner}: sign the user up first`);
		return store;
	};
	const local = await createLocal({
		config: settings,
		central: bunDatabase(':memory:', { logQuery: query => void statements.push(query) }),
		openNode: owner => {
			const store = bunStore(':memory:', owner, { logQuery: query => void statements.push(query) });
			stores.set(owner, store);
			return store;
		},
		live: () => live,
		bucket: testBucket(),
		fetch: options.fetch,
		keepAlive: work => void deferred.push(work),
		quota: options.quota,
	});
	return {
		...local,
		config: settings,
		dbOf: owner => storeOf(owner).db,
		storeOf,
		fetch: (path, init) => local.fetch(new Request(`${ORIGIN}${path}`, init)),
		statements,
		published,
		settled: async () => {
			while (deferred.length) await deferred.shift();
		},
	};
}

export type Session = { person: Person; token: string; headers: Record<string, string> };

const webClient = JSON.stringify({ kind: 'web', version: '1.0', device: 'test', os: 'test', timeZone: 'UTC' });

/** A new user, with a node this service hosts unless `home` is false, as the app's first screen chooses. */
export async function signUp(
	app: TestApp,
	name = 'Test',
	deviceId: string = crypto.randomUUID(),
	home = true,
): Promise<Session> {
	const response = await app.fetch('/api/auth/sign-up/email', {
		method: 'POST',
		headers: { 'content-type': 'application/json', origin: ORIGIN },
		body: JSON.stringify({
			email: `${name.toLowerCase()}-${crypto.randomUUID()}@procrastimate.test`,
			password: 'test-password-1',
			name,
		}),
	});
	if (!response.ok) throw new Error(`sign-up failed: ${response.status} ${await response.text()}`);
	const token = response.headers.get('set-auth-token');
	if (!token) throw new Error('sign-up did not return a session token');
	const { user } = (await response.json()) as { user: { id: string; name: string } };
	const headers = {
		authorization: `Bearer ${token}`,
		origin: ORIGIN,
		'content-type': 'application/json',
		[CLIENT_HEADER]: webClient,
		[DEVICE_HEADER]: deviceId,
	};
	const session: Session = { person: { id: user.id, name: user.name, kind: 'human', ownerId: null }, token, headers };
	if (home) await chooseHostedHome(app, session);
	return session;
}

/** The first screen's "keep it here": the account service hosts the user's node, which starts now. */
export async function chooseHostedHome(app: TestApp, session: Session): Promise<void> {
	await json(
		app.fetch('/api/directory/home', {
			method: 'PUT',
			headers: session.headers,
			body: JSON.stringify({ kind: 'hosted', url: null }),
		}),
	);
	await app.node(session.person.id);
}

export const tokenHeaders = (token: string): Record<string, string> => ({
	authorization: `Bearer ${token}`,
	origin: ORIGIN,
	'content-type': 'application/json',
});

/** `select tasks`, `insert log`: the verb and the first table each statement names. */
export function named(statement: string): string {
	const verb = /^\(*(select|insert|update|delete)\b/i.exec(statement)?.[1]?.toLowerCase();
	const table = /\b(?:from|into|update)\s+"(\w+)"/i.exec(statement)?.[1];
	return `${verb} ${table}`;
}

export async function json<T>(pending: Response | Promise<Response>): Promise<T> {
	const response = await pending;
	if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
	return (await response.json()) as T;
}

/** `owner` shares `target` with `userId`, as the share sheet does. */
export const shareWith = (
	app: TestApp,
	owner: Session,
	target: { kind: string; id: string },
	userId: string,
	role: 'view' | 'edit',
) =>
	json<ShareView>(
		app.fetch('/api/shares', {
			method: 'POST',
			headers: owner.headers,
			body: JSON.stringify({ target, audience: { kind: 'user', userId, role } }),
		}),
	);

/** A new AI account of `owner`'s, which starts with the whole space shared, and a token for it. */
export async function aiAccount(app: TestApp, owner: Session, name = 'Bot') {
	const post = (path: string, body: unknown) =>
		app.fetch(path, { method: 'POST', headers: owner.headers, body: JSON.stringify(body) });
	const person = await json<Person>(post('/api/ai', { name }));
	const { token } = await json<{ token: string }>(post('/api/ai-tokens', { aiUserId: person.id, name: 'laptop' }));
	return { person, token, headers: tokenHeaders(token) };
}

const taskColumns = getTableColumns(tasks);

/** A whole `tasks` row as the engine's put carries it: every column by its SQL name, JSON columns as text. */
export function taskRow(id: string, userId: string, title: string, extra: Record<string, unknown> = {}) {
	const fields: Record<string, unknown> = {
		id,
		userId,
		parentId: null,
		order: 0,
		title,
		notes: '',
		projectId: null,
		sectionId: null,
		labelIds: '[]',
		due: null,
		recurrence: null,
		priority: 4,
		reminders: '[]',
		location: null,
		event: null,
		attachments: '[]',
		createdAt: 1_700_000_000_000,
		completedAt: null,
		createdBy: null,
		completedBy: null,
		lastCompletedAt: null,
		sourceKey: null,
		...extra,
	};
	return Object.fromEntries(
		Object.entries(fields).map(([key, value]) => [taskColumns[key as keyof typeof taskColumns].name, value]),
	);
}

type Rejected = { table: string; id: string; reason: string }[];

/** A device: its engine client id, the next sequence its outbox would give a write, and its cursor on each node it syncs. */
export type Device = { session: Session; client: string; seq: number; cursors: Map<string, number> };

export const device = (session: Session): Device => ({
	session,
	client: crypto.randomUUID(),
	seq: 0,
	cursors: new Map(),
});

type Pending =
	| { op: 'put' | 'patch'; table: string; id: string; values: Record<string, unknown> }
	| { op: 'delete'; table: string; id: string };

/** Which node each row a test wrote lives on, as a device's database knows from the row's `user_id`. */
const homes = new WeakMap<TestApp, Map<string, string>>();

/**
 * A device's sync, as the engine runs it: each write goes to the node its row lives on, one `POST /api/sync` per
 * node, numbered the way the outbox would, from the device's cursor there. A put names its space in `user_id`; a
 * patch or a delete goes where the row was put. With no writes it pulls from `node`, the device's own unless named,
 * and naming a node sends everything there, for a test of what that node refuses.
 */
export async function syncAs(app: TestApp, from: Device, writes: Pending[] = [], node?: string): Promise<SyncResponse> {
	const own = from.session.person.id;
	let known = homes.get(app);
	if (!known) homes.set(app, (known = new Map()));
	const groups = new Map<string, Write[]>();
	for (const write of writes) {
		const named = write.op === 'put' && typeof write.values.user_id === 'string' ? write.values.user_id : undefined;
		const target = node ?? named ?? known.get(`${write.table}:${write.id}`) ?? own;
		if (named) known.set(`${write.table}:${write.id}`, named);
		const group = groups.get(target) ?? [];
		groups.set(target, group);
		group.push({ ...write, seq: ++from.seq } as Write);
	}
	if (!groups.size) groups.set(node ?? own, []);
	const answers: SyncResponse[] = [];
	for (const [target, numbered] of groups) {
		const response = await json<SyncResponse>(
			app.fetch(`/n/${target}/api/sync`, {
				method: 'POST',
				headers: from.session.headers,
				body: JSON.stringify({
					protocol: 2,
					client: from.client,
					cursor: from.cursors.get(target) ?? 0,
					writes: numbered,
				}),
			}),
		);
		from.cursors.set(target, response.head);
		answers.push(response);
	}
	const last = answers.at(-1)!;
	return {
		...last,
		rows: answers.flatMap(answer => answer.rows),
		rejected: answers.flatMap(answer => answer.rejected),
	};
}

/** The writes a device's sync refused, as the old upload route listed them. */
export const upload = async (
	app: TestApp,
	session: Session,
	writes: readonly unknown[],
	node?: string,
): Promise<Rejected> =>
	(await syncAs(app, device(session), writes as Pending[], node)).rejected.map(({ table, id, reason }) => ({
		table,
		id,
		reason,
	}));
