import { eq } from 'drizzle-orm';
import type { QuotaController } from 'sync-engine/cloudflare';
import type { Actor } from '../../shared/auth';
import { serverConfig } from '../../shared/db/schema';
import { bearer } from './actor';
import { originOf } from './app';
import { createAuth, readSession, type Auth } from './better-auth';
import { nodeOf } from './central-directory';
import type { Config } from './config';
import { user } from './db/auth-schema';
import { nodes, pointers } from './db/central-schema';
import type { Db } from './db/sqlite';
import type { Database } from './db/store';
import { errorResponse } from './errors';
import { generateSigningKey, importSigningKey, signNodeToken, type SigningKey, type StoredKey } from './node-token';
import { identify } from './sentry';

/**
 * The account service: who everyone is, where their data lives, and the tokens their nodes accept. It holds no task.
 * A request it does not answer itself it passes to a node, as the session's user, so anything that only knows this
 * one origin (an agent's token, Notouroboros, a public link) still reaches the right space
 * (`docs/decisions/multi-tenant.md`).
 */

/** The nodes this service hosts itself, each reached in whatever way its host has: a Durable Object, or a store in this process. */
export type HostedNodes = {
	fetch(owner: string, request: Request, caller: Actor | null): Promise<Response>;
	/** Deletes everything this service holds of `owner`'s space: the node, its attachment bytes, and its backups. */
	forget(owner: string): Promise<void>;
	/** Clears today's quota counters on every hosted node after the owner resets the project quota. */
	resetQuota?(): Promise<void>;
};

export type Central = {
	config: Config;
	db: Db;
	driver: Database['driver'];
	auth: Auth;
	hosted: HostedNodes;
	/** Reaches a node on its owner's own account. Tests answer it themselves. */
	fetch: typeof fetch;
	/** The Durable Object's daily quota meter; null on Bun, which meters nothing. */
	quota: QuotaController | null;
	/** The key node tokens are signed with, made on first use and kept in the database. */
	signing(): Promise<{ key: SigningKey; jwks: JsonWebKey[] }>;
};

const SIGNING_KEY = 'node_signing_key';
const MULTI_TENANT = 'multi_tenant';

export async function createCentral(
	config: Config,
	{ db, driver }: Database,
	hosted: HostedNodes,
	fetcher: typeof fetch = fetch,
	quota: QuotaController | null = null,
): Promise<Central> {
	let signing: Promise<{ key: SigningKey; jwks: JsonWebKey[] }> | undefined;
	const loadSigning = async () => {
		const row = db.select().from(serverConfig).where(eq(serverConfig.key, SIGNING_KEY)).get();
		let stored = row ? (JSON.parse(row.value) as StoredKey) : null;
		if (!stored) {
			stored = await generateSigningKey();
			db.insert(serverConfig)
				.values({ key: SIGNING_KEY, value: JSON.stringify(stored) })
				.run();
		}
		return { key: await importSigningKey(stored), jwks: [stored.publicJwk] };
	};
	adoptExistingUsers(db, driver);
	return {
		config,
		db,
		driver,
		auth: await createAuth(config, db),
		hosted,
		fetch: fetcher,
		quota,
		signing: () => (signing ??= loadSigning()),
	};
}

/**
 * Once, in a database from before each user had a node: everyone already here keeps their data where it was, on
 * this service, so each gets a hosted node, which fills itself from the old tables (`import-legacy.ts`), and the old
 * `access` rows say who syncs whose node.
 */
function adoptExistingUsers(db: Db, driver: Database['driver']): void {
	if (db.select().from(serverConfig).where(eq(serverConfig.key, MULTI_TENANT)).get()) return;
	const legacy = driver.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'access'").length > 0;
	db.transaction(tx => {
		const now = Date.now();
		for (const { id } of tx.select({ id: user.id }).from(user).where(eq(user.kind, 'human')).all()) {
			tx.insert(nodes).values({ userId: id, url: null, createdAt: now, held: true }).onConflictDoNothing().run();
		}
		if (legacy) {
			for (const row of driver.exec('SELECT DISTINCT owner, grantee FROM access')) {
				const human = tx
					.select({ id: user.id })
					.from(user)
					.where(eq(user.id, String(row.grantee)))
					.get();
				if (human) {
					tx.insert(pointers)
						.values({ owner: String(row.owner), grantee: String(row.grantee) })
						.onConflictDoNothing()
						.run();
				}
			}
		}
		tx.insert(serverConfig)
			.values({ key: MULTI_TENANT, value: String(now) })
			.run();
	});
}

/**
 * A session bearer, which iOS and both clients' token requests send, is resolved once every five minutes per isolate,
 * the trust the web's signed cookie cache gives, so a revoked token works for at most five minutes.
 */
const SESSION_CACHE_MS = 5 * 60_000;
const SESSION_CACHE_ROWS = 1000;
const sessions = new Map<string, { actor: Actor; until: number }>();

/** The human a session names, from its bearer or its cookie. Also names them in Sentry, for the rest of the request. */
export async function sessionActor(request: Request, { auth }: Central): Promise<Actor | null> {
	const token = bearer(request);
	const cached = token ? sessions.get(token) : undefined;
	if (cached && cached.until > Date.now()) {
		identify(cached.actor);
		return cached.actor;
	}
	const actor = await readSession(request, auth);
	if (!actor) {
		if (token) sessions.delete(token);
		return null;
	}
	if (token) {
		if (sessions.size >= SESSION_CACHE_ROWS) sessions.clear();
		sessions.set(token, { actor, until: Date.now() + SESSION_CACHE_MS });
	}
	identify(actor);
	return actor;
}

/** Sign-out drops the token from this isolate's cache, so the signed-out device is refused at once. */
export function forgetSession(request: Request): void {
	const token = bearer(request);
	if (token) sessions.delete(token);
}

/** What the gateway may pass along. Cookies are this service's sessions, and nothing of a node's. */
const FORWARDED =
	/^(accept|content-type|origin|user-agent|sec-websocket-.*|upgrade|connection|x-procrastimate-.*|if-.*|range)$/;

/**
 * Sends a request to `owner`'s node as `caller`: to a hosted one through its host, to one on its owner's account
 * over the internet with a token signed for it. A request that carries its own credential for the node, an API token
 * or a public link, goes as it came.
 */
export async function toNode(
	central: Central,
	owner: string,
	request: Request,
	caller: Actor | null,
): Promise<Response> {
	const row = nodeOf(central.db, owner);
	if (!row) {
		return caller?.id === owner
			? errorResponse('PRECONDITION_FAILED', 'Choose where your data lives first', 412)
			: errorResponse('NOT_FOUND', 'No such space');
	}
	return toNodeAt(central, owner, row.url, request, caller);
}

/** `toNode` for a node at `address`, null for the one this service hosts, whatever the directory lists for `owner`. */
export async function toNodeAt(
	central: Central,
	owner: string,
	address: string | null,
	request: Request,
	caller: Actor | null,
): Promise<Response> {
	if (address === null) return central.hosted.fetch(owner, request, caller);
	const url = new URL(request.url);
	const origin = originOf(request);
	const headers = new Headers();
	for (const [name, value] of request.headers) if (FORWARDED.test(name)) headers.set(name, value);
	headers.set('origin', origin);
	// The answer is passed on as it comes. Bun's `fetch` decodes a compressed body and keeps the header that says it
	// is compressed, which a browser then fails on, so the node is asked for plain bytes.
	headers.set('accept-encoding', 'identity');
	const own = bearer(request);
	if (caller) {
		const { key } = await central.signing();
		const { token } = await signNodeToken(key, origin, owner, caller, Date.now());
		headers.set('authorization', `Bearer ${token}`);
	} else if (own) {
		headers.set('authorization', `Bearer ${own}`);
	}
	const body = request.method === 'GET' || request.method === 'HEAD' ? undefined : await request.arrayBuffer();
	return central.fetch(`${address}${url.pathname}${url.search}`, { method: request.method, headers, body });
}
