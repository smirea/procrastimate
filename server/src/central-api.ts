import { OpenAPIHandler } from '@orpc/openapi/fetch';
import { onError } from '@orpc/server';
import { isQuotaExceededError, withBearer, type QuotaExceededError } from 'sync-engine/core';
import { SENTRY_TUNNEL_PATH } from '../../shared/sentry';
import { bearer, isApiToken, tokenOwner } from './actor';
import { forgetSession, sessionActor, toNode, type Central } from './central';
import { centralRouter } from './central-router';
import { errorResponse } from './errors';
import { reportRpcError, sentryTunnel } from './sentry';

const quotaErrors = new WeakMap<Request, QuotaExceededError>();
const rpc = new OpenAPIHandler(centralRouter, {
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

/** The owner a public link's token names: `<ownerId>.<shareId>`. */
const linkOwner = (token: string | null) => token?.split('.')[0] || null;

/**
 * What the account service does not answer goes to a node, chosen by what the request carries: an API token names its
 * owner, a public link names its owner, and a session goes to its own user's node, or to the one `?space=` names,
 * where the user is a guest. The node decides what the caller may do there.
 */
async function gateway(request: Request, central: Central): Promise<Response> {
	const url = new URL(request.url);
	const token = bearer(request);
	if (token && isApiToken(token)) {
		const owner = tokenOwner(token);
		return owner ? toNode(central, owner, request, null) : errorResponse('UNAUTHORIZED', 'Not signed in');
	}
	if (url.pathname === '/api/shared') {
		const owner = linkOwner(url.searchParams.get('token'));
		return owner ? toNode(central, owner, request, null) : errorResponse('NOT_FOUND', 'No such link');
	}
	const actor = await sessionActor(withBearer(request), central);
	if (!actor) return errorResponse('UNAUTHORIZED', 'Not signed in');
	return toNode(central, url.searchParams.get('space') || actor.id, request, actor);
}

/**
 * The account service's fetch handler for `/api/*`: the Sentry tunnel, its own procedures, Better Auth, and then the
 * gateway. `/api/me` is how a launcher checks an API token, which only the token's node can read, so the node answers
 * that one. `local.ts` serves it with Bun and the `Central` Durable Object on Cloudflare.
 */
export async function handleCentral(request: Request, central: Central): Promise<Response> {
	const url = new URL(request.url);
	if (request.method === 'POST' && url.pathname === SENTRY_TUNNEL_PATH) return sentryTunnel(request, central.config);
	const token = bearer(request);
	if (url.pathname === '/api/me' && token && isApiToken(token)) return gateway(request, central);
	const { matched, response } = await rpc.handle(request, { context: { central, request } });
	const quotaError = quotaErrors.get(request);
	if (quotaError) {
		quotaErrors.delete(request);
		throw quotaError;
	}
	if (matched) return response;
	if (url.pathname === '/api/auth/sign-out') forgetSession(request);
	if (url.pathname.startsWith('/api/auth/')) return central.auth.handler(request);
	return gateway(request, central);
}
