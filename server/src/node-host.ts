import { withBearer } from 'sync-engine/core';
import type { Actor } from '../../shared/auth';
import { IMAGES_PATH } from '../../shared/images';
import { RAMBLE_SOCKET_PATH } from '../../shared/ramble/protocol';
import { bearer, isApiToken, readActor } from './actor';
import { handle } from './api';
import type { App } from './app';
import { errorResponse } from './errors';
import { looksLikeJwt, NODE_TOKEN_SECONDS, tokenExpiry, type Verify } from './node-token';
import { rambleEntry, type RambleRoute } from './ramble';

export type VerifiedCaller = { actor: Actor; expiresAt: number };

/**
 * What stands in front of a node, on every host: it works out who signed a request before the node sees it. A node
 * token is checked against the account service's keys; an API token is the node's own to check; and where the node
 * shares a host with the account service, a session is asked of it, which is how a browser's cookie loads an image.
 */
export async function callerFor(
	request: Request,
	owner: string,
	verify: Verify,
	session: ((request: Request) => Promise<Actor | null>) | null,
): Promise<VerifiedCaller | null> {
	const authed = withBearer(request);
	const token = bearer(authed) ?? addressBearer(request);
	if (token && isApiToken(token)) return null;
	if (token && looksLikeJwt(token)) {
		const actor = await verify(token, owner);
		if (!actor) return null;
		return { actor, expiresAt: tokenExpiry(token) ?? Date.now() + NODE_TOKEN_SECONDS * 1000 };
	}
	const actor = session ? await session(authed) : null;
	return actor ? { actor, expiresAt: Date.now() + NODE_TOKEN_SECONDS * 1000 } : null;
}

/**
 * A file opened in a browser tab is a navigation, which carries no header and, to a node on another origin, no
 * cookie, so its address carries the node token: an hour's read of one node, and never a session or an API token.
 */
function addressBearer(request: Request): string | null {
	if (request.method !== 'GET' && request.method !== 'HEAD') return null;
	const url = new URL(request.url);
	const token = url.pathname === IMAGES_PATH ? url.searchParams.get('bearer') : null;
	return token && looksLikeJwt(token) ? token : null;
}

/** Ramble's socket is the owner's alone: it spends the node's transcription key and reads the owner's names. */
export async function nodeRamble(request: Request, app: App, route: RambleRoute): Promise<Response> {
	const actor = await readActor(request, app);
	if (actor && actor.id !== app.ownerId) return errorResponse('FORBIDDEN', 'Only the owner of this space');
	return rambleEntry(request, actor, route);
}

export const isRambleSocket = (request: Request) => new URL(request.url).pathname === RAMBLE_SOCKET_PATH;

/** A request to a hosted node, with the path the node knows: `/n/<owner>` is the host's to strip. */
export function nodeRequest(request: Request, path: string): Request {
	const url = new URL(request.url);
	url.pathname = path;
	return new Request(url, request);
}
