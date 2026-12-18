import { OpenAPIHandler } from '@orpc/openapi/fetch';
import { onError } from '@orpc/server';
import { SENTRY_TUNNEL_PATH } from '../../shared/sentry';
import { clientOf, forgetSession, readActor, readSigned } from './actor';
import type { App } from './app';
import { errorResponse } from './errors';
import { faviconRoute, isFaviconRoute } from './link-preview';
import { clientIdOf } from './live';
import { authRoute } from './stf';
import { router } from './router';
import { reportError, reportRpcError, sentryTunnel } from './sentry';
import {
	BodyTooLarge,
	handleSync,
	isQuotaExceededError,
	REJECTED_HEADER,
	requestText,
	withBearer,
	type QuotaExceededError,
} from 'sync-engine/core';
import { syncContext } from './writes';

const quotaErrors = new WeakMap<Request, QuotaExceededError>();
const rpc = new OpenAPIHandler(router, {
	interceptors: [
		onError((error, { context }) => {
			if (isQuotaExceededError(error)) {
				quotaErrors.set(context.request, error);
				return;
			}
			reportRpcError(error);
		}),
	],
});

/**
 * `POST /api/sync`, sync-engine's one round trip, for signed-in humans: an AI account writes through the agent API.
 * The hooks in `writes.ts` decide each write as this actor, and a refusal is reported as a warning.
 */
async function syncRoute(request: Request, app: App): Promise<Response> {
	const actor = await readActor(request, app);
	if (!actor) return errorResponse('UNAUTHORIZED', 'Not signed in');
	if (actor.kind !== 'human') return errorResponse('FORBIDDEN', 'AI accounts write through the agent API');
	const client = clientOf(request);
	if (!client) return errorResponse('BAD_REQUEST', 'Invalid client header');
	// The engine keeps each client's last sequence by client id; scoping it to the user keeps anyone who learned another
	// device's id from acknowledging that device's writes away. The device's sync socket is known by the same id.
	// A device gzips a long push, so the body is read with the engine's reader, which inflates it up to its limit.
	let body: string;
	try {
		body = await requestText(request);
	} catch (error) {
		return error instanceof BodyTooLarge
			? errorResponse('PAYLOAD_TOO_LARGE', 'The push is too large', 413)
			: errorResponse('BAD_REQUEST', 'The body could not be read');
	}
	let clientId: string | null = null;
	try {
		const parsed = JSON.parse(body) as { client?: unknown };
		if (typeof parsed.client === 'string') {
			clientId = clientIdOf(actor.id, parsed.client);
			body = JSON.stringify({ ...parsed, client: clientId });
		}
	} catch {
		// handleSync answers 400 for a body that is not JSON.
	}
	const response = await handleSync(
		app.store.space,
		new Request(request.url, { method: 'POST', body, headers: { 'content-type': 'application/json' } }),
		syncContext(actor, client, { clientId }),
	);
	// The engine names the answers that rejected writes, so no other answer is cloned and parsed to look for them.
	if (response.ok && response.headers.has(REJECTED_HEADER)) {
		const { rejected } = (await response.clone().json()) as { rejected: unknown[] };
		reportError(new Error('sync: rejected writes'), 'warning', { rejected });
	}
	return response;
}

/** `GET /api/live`. A browser cannot set headers on a WebSocket, so its token is the `bearer.<token>` subprotocol. */
async function liveRoute(request: Request, app: App): Promise<Response> {
	if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
		return errorResponse('UPGRADE_REQUIRED', 'Expected a WebSocket', 426);
	}
	const bearing = withBearer(request);
	const signed = await readSigned(bearing, app);
	const actor = signed?.actor ?? (await readActor(bearing, app));
	if (!actor || actor.kind !== 'human') return errorResponse('UNAUTHORIZED', 'Not signed in');
	return app.live.accept(request, { actor: actor.id, session: signed?.session ?? null });
}

/**
 * One fetch handler for `/api/*` but Ramble's socket and attachment bytes. `dev-server.ts` serves it with Bun and the `App` Durable Object
 * on Cloudflare, so it stays free of Bun and Node APIs. Committed writes reach sync sockets via `store.onCommit`.
 */
export async function handle(request: Request, app: App): Promise<Response> {
	return route(request, app);
}

/**
 * The Sentry tunnel, sync and its live socket, link icons, the contract's procedures, then Better Auth. Attachment
 * bytes never come here: whoever holds the bucket answers them (`image-bytes.ts`).
 */
async function route(request: Request, app: App): Promise<Response> {
	const url = new URL(request.url);
	if (request.method === 'POST' && url.pathname === SENTRY_TUNNEL_PATH) return sentryTunnel(request, app.config);
	if (request.method === 'POST' && url.pathname === '/api/sync') return syncRoute(request, app);
	if (url.pathname === '/api/live') return liveRoute(request, app);
	if (isFaviconRoute(request)) return faviconRoute(request, app);
	const { matched, response } = await rpc.handle(request, { context: { app, request } });
	const quotaError = quotaErrors.get(request);
	if (quotaError) {
		quotaErrors.delete(request);
		throw quotaError;
	}
	if (matched) {
		if (url.pathname === '/api/auth/profile') response.headers.set('cache-control', 'private, no-store');
		return response;
	}
	if (url.pathname === '/api/auth/sign-out') forgetSession(request);
	if (url.pathname.startsWith('/api/auth/')) {
		const path = authRoute(request, url.pathname, app.config);
		if (!path) return errorResponse('NOT_FOUND', 'Not found');
		if (path !== url.pathname) {
			url.pathname = path;
			return app.auth.handler(new Request(url, request));
		}
		const reply = await app.auth.handler(request);
		if (path !== '/api/auth/callback/stf') return reply;
		// bearer() also processes redirects. Browsers need only the HttpOnly cookie.
		const headers = new Headers(reply.headers);
		headers.delete('set-auth-token');
		return new Response(reply.body, { status: reply.status, headers });
	}
	return errorResponse('NOT_FOUND', 'Not found');
}
