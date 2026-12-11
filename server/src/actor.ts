import { ORPCError } from '@orpc/server';
import { and, eq } from 'drizzle-orm';
import { appClientSchema, CLIENT_HEADER, DEVICE_HEADER, DEVICE_PROTOCOL_PREFIX, type Actor } from '../../shared/auth';
import { apiTokens, shares } from '../../shared/db/schema';
import type { Client } from '../../shared/values';
import { rememberCaller, type App } from './app';
import { callerOf } from './caller';
import { personById } from './people';
import { identify } from './sentry';

/**
 * Who a request to a node is from. A human is whoever the node's host says signed it: the host checked the account
 * service's token, or is the account service passing a session along (`node-host.ts`), and names them in a header the
 * node reads and no outside request can set. A `pm.<ownerId>.<secret>` bearer needs no account service: the node's
 * own `api_tokens` row holds the secret's hash, and it acts as that row's AI account, or as the owner for a personal
 * token.
 */

const TOKEN_PREFIX = 'pm.';
export const isApiToken = (token: string) => token.startsWith(TOKEN_PREFIX);

/** The owner a `pm.` token names, which says whose node answers it. */
export function tokenOwner(token: string): string | null {
	const [ownerId, secret, ...rest] = token.slice(TOKEN_PREFIX.length).split('.');
	return ownerId && secret && !rest.length ? ownerId : null;
}

export function bearer(request: Request): string | null {
	const header = request.headers.get('authorization') ?? '';
	return header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : null;
}

async function tokenActor(token: string, app: App): Promise<Actor | null> {
	const ownerId = tokenOwner(token);
	if (ownerId !== app.ownerId) return null;
	const secret = token.slice(TOKEN_PREFIX.length + ownerId.length + 1);
	const row = app.db
		.select({ aiUserId: apiTokens.aiUserId })
		.from(apiTokens)
		.where(and(eq(apiTokens.userId, ownerId), eq(apiTokens.tokenHash, await sha256(secret))))
		.get();
	if (!row) return null;
	const person = await personById(app.db, row.aiUserId);
	if (!person) return null;
	const own = person.id === ownerId || (person.kind === 'ai' && person.ownerId === ownerId);
	return own ? person : null;
}

/** Also names the caller in Sentry, for the rest of the request. */
export async function readActor(request: Request, app: App): Promise<Actor | null> {
	const token = bearer(request);
	if (token && isApiToken(token)) {
		const actor = await tokenActor(token, app);
		if (actor) identify(actor);
		return actor;
	}
	const caller = callerOf(request);
	if (!caller) return null;
	identify(caller);
	if (caller.id === app.ownerId || isGrantee(app, caller.id)) rememberCaller(app, caller);
	return caller;
}

const isGrantee = ({ db, ownerId }: App, id: string) =>
	db
		.select({ id: shares.id })
		.from(shares)
		.where(and(eq(shares.userId, ownerId), eq(shares.grantee, id)))
		.limit(1)
		.get() !== undefined;

export async function requireActor(request: Request, app: App): Promise<Actor> {
	const actor = await readActor(request, app);
	if (!actor) throw new ORPCError('UNAUTHORIZED', { message: 'Not signed in' });
	return actor;
}

/** A signed-in human, never an AI account: for routes a guest may call on a shared space. */
export async function requireHuman(request: Request, app: App): Promise<Actor> {
	const actor = await requireActor(request, app);
	if (actor.kind !== 'human') throw new ORPCError('FORBIDDEN', { message: 'Not for AI accounts' });
	return actor;
}

/**
 * The node's owner, signed in as themselves: the routes that run the space, and those that spend the node's own keys
 * and quota, which a guest brings their own node for.
 */
export async function requireOwner(request: Request, app: App): Promise<Actor> {
	const actor = await requireActor(request, app);
	if (actor.kind !== 'human') throw new ORPCError('FORBIDDEN', { message: 'Not for AI accounts' });
	if (actor.id !== app.ownerId) throw new ORPCError('FORBIDDEN', { message: 'Only the owner of this space' });
	return actor;
}

/**
 * The space a request is for, which is this node's and no other: `?space=` only says which node a caller meant, and
 * the account service routed by it, so a request that names another reached the wrong node.
 */
export function spaceOf(app: App, space?: string | null): string {
	if (space && space !== app.ownerId) throw new ORPCError('NOT_FOUND', { message: 'That space lives on another node' });
	return app.ownerId;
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
