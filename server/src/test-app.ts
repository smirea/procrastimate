import { getTableColumns } from 'drizzle-orm';
import type { SyncResponse, Write } from 'sync-engine/core';
import { CLIENT_HEADER, DEVICE_HEADER } from '../../shared/auth';
import { tasks } from '../../shared/db/schema';
import type { Person, ShareView } from '../../shared/sharing';
import type { R2Bucket } from '@cloudflare/workers-types';
import type { QuotaController } from 'sync-engine/cloudflare';
import { handle } from './api';
import { createApp, type App } from './app';
import { config, withLocalStandIns, type Env } from './config';
import { bunStore } from './db/bun-store';
import type { Live } from './live';
import { errorResponse } from './errors';
import { isImageRoute } from './image-bytes';
import { localImages } from './images';
import { localBucket } from './local-bucket';

/**
 * The server under test: a fresh in-memory SQLite database per `testApp()`, migrated like the Bun server's, behind
 * the same `handle` the `App` object serves. Tests call routes the way clients do; nothing here reaches into the
 * store.
 */

export const ORIGIN = 'https://procrastimate.test';

export async function testEnv(overrides: Partial<Env> = {}): Promise<Env> {
	return { ...(await withLocalStandIns({})), ...overrides };
}

let bucket: R2Bucket | undefined;
/** One bucket for the whole test run; ids keep tests apart. */
export const testBucket = () => (bucket ??= localBucket(null));

export type TestApp = App & {
	fetch: (path: string, init?: RequestInit) => Promise<Response>;
	/** Every SQL statement Drizzle ran since the last `statements.length = 0`, for the write-cost tests. */
	statements: string[];
	/** Every head the app published to its sync sockets. */
	published: number[];
	/** Settles once the work the app deferred so far is done. */
	settled: () => Promise<void>;
};

/** A fresh database, migrated, with the app on top. Sockets are refused. */
export async function testApp(options: { env?: Partial<Env>; quota?: QuotaController } = {}): Promise<TestApp> {
	const statements: string[] = [];
	const published: number[] = [];
	const store = bunStore(':memory:', { logQuery: query => void statements.push(query) });
	const env = await testEnv(options.env);
	const live: Live = {
		accept: () => errorResponse('NOT_IMPLEMENTED', 'No sockets in tests'),
		publish: commit => void published.push(commit.head),
	};
	const deferred: Promise<void>[] = [];
	const app = await createApp(
		config(env),
		store,
		live,
		work => void deferred.push(work),
		() => {},
		options.quota ?? null,
	);
	return {
		...app,
		fetch: (path, init) => {
			const request = new Request(`${ORIGIN}${path}`, init);
			return isImageRoute(request) ? localImages(request, app, testBucket()) : handle(request, app);
		},
		statements,
		published,
		settled: async () => {
			while (deferred.length) await deferred.shift();
		},
	};
}

export type Session = { person: Person; token: string; headers: Record<string, string> };

const webClient = JSON.stringify({ kind: 'web', version: '1.0', device: 'test', os: 'test', timeZone: 'UTC' });

export async function signUp(app: TestApp, name = 'Test', deviceId: string = crypto.randomUUID()): Promise<Session> {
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
	return {
		person: { id: user.id, name: user.name, kind: 'human', ownerId: null },
		token,
		headers: {
			authorization: `Bearer ${token}`,
			origin: ORIGIN,
			'content-type': 'application/json',
			[CLIENT_HEADER]: webClient,
			[DEVICE_HEADER]: deviceId,
		},
	};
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

/** A device: its engine client id and the next sequence its outbox would give a write. */
export type Device = { session: Session; client: string; seq: number; cursor: number };

export const device = (session: Session): Device => ({ session, client: crypto.randomUUID(), seq: 0, cursor: 0 });

type Pending =
	| { op: 'put' | 'patch'; table: string; id: string; values: Record<string, unknown> }
	| { op: 'delete'; table: string; id: string };

/** One `POST /api/sync` from `device` carrying `writes`, numbered the way its outbox would, from its cursor. */
export async function syncAs(app: TestApp, from: Device, writes: Pending[] = []): Promise<SyncResponse> {
	const numbered = writes.map(write => ({ ...write, seq: ++from.seq }) as Write);
	const response = await json<SyncResponse>(
		app.fetch('/api/sync', {
			method: 'POST',
			headers: from.session.headers,
			body: JSON.stringify({ protocol: 2, client: from.client, cursor: from.cursor, writes: numbered }),
		}),
	);
	from.cursor = response.head;
	return response;
}

/** The writes a device's sync refused, as the old upload route listed them. */
export const upload = async (app: TestApp, session: Session, writes: readonly unknown[]): Promise<Rejected> =>
	(await syncAs(app, device(session), writes as Pending[])).rejected.map(({ table, id, reason }) => ({
		table,
		id,
		reason,
	}));
