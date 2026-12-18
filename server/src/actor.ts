import { ORPCError } from '@orpc/server';
import { and, eq, or } from 'drizzle-orm';
import { appClientSchema, CLIENT_HEADER, DEVICE_HEADER, DEVICE_PROTOCOL_PREFIX, type Actor } from '../../shared/auth';
import { apiTokens } from '../../shared/db/schema';
import { user } from './db/auth-schema';
import type { Client } from '../../shared/values';
import type { App } from './app';
import { readSession, readSessionRow } from './better-auth';
import { identify } from './sentry';

/**
 * Who a request is from: a Better Auth session, or a `pm.<ownerId>.<secret>` bearer, which names the owner whose
 * `api_tokens` row holds the secret's hash and acts as that row's AI account, or as the owner for a personal token. A session bearer, which
 * iOS and both clients' sync send, is resolved once every five minutes per isolate, the trust the web's signed cookie cache gives, so a revoked
 * token works for at most five minutes. A minute matched the sync engine's periodic pull, so every pull read the session again: about 100 ms of
 * the object's CPU each in production.
 */

const TOKEN_PREFIX = 'pm.';
const SESSION_CACHE_MS = 5 * 60_000;
const SESSION_CACHE_ROWS = 1000;

/** Who a session bearer is, with the id of the `session` row that says so. */
export type Signed = { actor: Actor; session: string };

const sessions = new Map<string, Signed & { until: number }>();

async function signedIn(token: string, request: Request, app: App): Promise<Signed | null> {
	const cached = sessions.get(token);
	if (cached && cached.until > Date.now()) return cached;
	const found = await readSessionRow(request, app);
	if (!found) {
		sessions.delete(token);
		return null;
	}
	if (sessions.size >= SESSION_CACHE_ROWS) sessions.clear();
	const signed = { actor: found.user, session: found.session };
	sessions.set(token, { ...signed, until: Date.now() + SESSION_CACHE_MS });
	return signed;
}

/** Sign-out drops the token from this isolate's cache, so the signed-out device is refused at once. */
export function forgetSession(request: Request): void {
	const token = bearer(request);
	if (token) sessions.delete(token);
}

function bearer(request: Request): string | null {
	const header = request.headers.get('authorization') ?? '';
	return header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : null;
}

async function tokenActor(token: string, app: App): Promise<Actor | null> {
	const [ownerId, secret, ...rest] = token.slice(TOKEN_PREFIX.length).split('.');
	if (!ownerId || !secret || rest.length) return null;
	const [actor] = await app.db
		.select({ id: user.id, name: user.name, kind: user.kind, ownerId: user.ownerId })
		.from(apiTokens)
		.innerJoin(user, eq(user.id, apiTokens.aiUserId))
		.where(
			and(
				eq(apiTokens.userId, ownerId),
				eq(apiTokens.tokenHash, await sha256(secret)),
				or(eq(user.id, ownerId), and(eq(user.kind, 'ai'), eq(user.ownerId, ownerId))),
			),
		);
	return actor ?? null;
}

/** Also names the caller in Sentry, for the rest of the request. */
export async function readActor(request: Request, app: App): Promise<Actor | null> {
	const token = bearer(request);
	const actor = token
		? token.startsWith(TOKEN_PREFIX)
			? await tokenActor(token, app)
			: ((await signedIn(token, request, app))?.actor ?? null)
		: await readSession(request, app);
	if (actor) identify(actor);
	return actor;
}

/** Who opens a sync socket: the bearer of a session, whose row the socket checks again before it sends changes. */
export async function readSigned(request: Request, app: App): Promise<Signed | null> {
	const token = bearer(request);
	if (!token || token.startsWith(TOKEN_PREFIX)) return null;
	const signed = await signedIn(token, request, app);
	if (signed) identify(signed.actor);
	return signed;
}

export async function requireActor(request: Request, app: App): Promise<Actor> {
	const actor = await readActor(request, app);
	if (!actor) throw new ORPCError('UNAUTHORIZED', { message: 'Not signed in' });
	return actor;
}

/** An AI account acts through the agent API. */
export async function requireHuman(request: Request, app: App): Promise<Actor> {
	const actor = await requireActor(request, app);
	if (actor.kind !== 'human') throw new ORPCError('FORBIDDEN', { message: 'Not for AI accounts' });
	return actor;
}

/** Only a human session can exercise the current Auth grant. Personal API tokens stay app-scoped. */
export async function isStefanSession(request: Request, app: App): Promise<boolean> {
	const actor = await requireHuman(request, app);
	if (bearer(request)?.startsWith(TOKEN_PREFIX) || !app.config.directory) return false;
	const profile = await app.config.directory.profile(actor.id);
	return profile?.sub === actor.id && 'role' in profile && profile.role === 'stefan';
}

/** The space a request is for: `?space=`, else the actor's own, which for an AI is its owner's. */
export function spaceOf(actor: Actor, space?: string | null): string {
	return space || actor.ownerId || actor.id;
}

/**
 * The app a request came from. The web and iOS send `x-procrastimate-client`; any other caller is an `api` client known
 * by its `User-Agent`. A header that does not parse is null, so the request is refused rather than recorded as `api`.
 */
export function clientOf(request: Request): Client | null {
	const header = request.headers.get(CLIENT_HEADER);
	if (header === null) {
		const agent = request.headers.get('user-agent');
		return { kind: 'api', version: null, device: agent ? agent.slice(0, 200) : null, os: null, timeZone: null };
	}
	try {
		const parsed = appClientSchema.safeParse(JSON.parse(header));
		return parsed.success ? parsed.data : null;
	} catch {
		return null;
	}
}

const encoder = new TextEncoder();
const DEVICE_ID = /^[A-Za-z0-9_-]{8,80}$/;

export async function sha256(value: string): Promise<string> {
	const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
	return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}

/** The install id a push route or a socket upgrade names, from its header or its subprotocol. */
export function deviceIdFrom(request: Request): string | null {
	const header = request.headers.get(DEVICE_HEADER);
	if (header && DEVICE_ID.test(header)) return header;
	const protocols = (request.headers.get('Sec-WebSocket-Protocol') ?? '').split(',').map(value => value.trim());
	const protocol = protocols.find(value => value.startsWith(DEVICE_PROTOCOL_PREFIX));
	const id = protocol ? protocol.slice(DEVICE_PROTOCOL_PREFIX.length) : '';
	return DEVICE_ID.test(id) ? id : null;
}
