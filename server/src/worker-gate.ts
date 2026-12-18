import { bearerToken } from 'sync-engine/core';
import { contract, MARKDOWN } from '../../shared/api/contract';
import { IMAGES_PATH } from '../../shared/images';
import { FAVICON_PATH } from '../../shared/links';
import { RAMBLE_SOCKET_PATH } from '../../shared/ramble/protocol';
import { SENTRY_TUNNEL_PATH } from '../../shared/sentry';
import { originOf } from './app';
import { authRoute } from './stf';
import { authMethods } from './better-auth';
import type { Config } from './config';
import { startDocs } from './docs';
import { errorResponse } from './errors';
import { sentryTunnel } from './sentry';

const SESSION_COOKIE = /(?:^|;\s*)(?:__Secure-|__Host-)?procrastimate\./;
const IMAGE_METHODS = new Set(['GET', 'HEAD', 'PUT', 'POST']);

type ContractRouteInfo = { auth: boolean };

function collectContractRoutes(
	node: unknown,
	out = new Map<string, ContractRouteInfo>(),
): Map<string, ContractRouteInfo> {
	if (!node || typeof node !== 'object') return out;
	if ('~orpc' in node) {
		const def = (
			node as {
				'~orpc'?: { errorMap?: Record<string, unknown>; meta?: { '~openapi'?: { method?: string; path?: string } } };
			}
		)['~orpc'];
		const openapi = def?.meta?.['~openapi'];
		if (openapi?.method && openapi.path) {
			out.set(`${openapi.method.toUpperCase()} ${openapi.path}`, {
				auth: 'UNAUTHORIZED' in (def?.errorMap ?? {}),
			});
		}
		return out;
	}
	for (const child of Object.values(node)) collectContractRoutes(child, out);
	return out;
}

const CONTRACT_ROUTES = collectContractRoutes(contract);

function hasBearerHeader(request: Request): boolean {
	const header = request.headers.get('authorization') ?? '';
	return header.toLowerCase().startsWith('bearer ') && header.slice(7).trim().length > 0;
}

function hasSessionCookie(request: Request): boolean {
	const cookie = request.headers.get('cookie');
	return cookie !== null && SESSION_COOKIE.test(cookie);
}

function hasCredential(request: Request, allowSubprotocol: boolean): boolean {
	if (hasBearerHeader(request) || hasSessionCookie(request)) return true;
	return allowSubprotocol && bearerToken(request) !== null;
}

/**
 * Answers stateless public routes, rejects unknown `/api/*` paths with `404`, and refuses auth-required routes that
 * carry no session cookie or bearer token with `401`, all in the stateless Worker before waking the `App` object.
 * Returns `null` when the request should proceed to the Durable Object.
 */
export async function gateWorkerRequest(request: Request, cfg: Config): Promise<Response | null> {
	const { pathname } = new URL(request.url);
	const method = request.method.toUpperCase();
	const normalized = pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;

	if (method === 'POST' && normalized === SENTRY_TUNNEL_PATH) return sentryTunnel(request, cfg);
	if (method === 'GET' && normalized === '/api/status') return Response.json({ ok: true });
	if (method === 'GET' && normalized === '/api/auth/methods') return Response.json(authMethods(cfg));
	if (method === 'GET' && normalized === '/api/push/key') return Response.json({ publicKey: cfg.vapid.publicKey });
	if (method === 'GET' && normalized === '/api/docs') {
		return new Response(startDocs(originOf(request)), {
			headers: {
				'Content-Type': MARKDOWN,
				'Content-Disposition': 'inline; filename="procrastimate.md"',
			},
		});
	}

	if (normalized === '/api/live') {
		if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
			return errorResponse('UPGRADE_REQUIRED', 'Expected a WebSocket', 426);
		}
		if (!hasCredential(request, true)) return errorResponse('UNAUTHORIZED', 'Not signed in');
		return null;
	}
	if (normalized === RAMBLE_SOCKET_PATH) {
		if (!hasCredential(request, true)) return errorResponse('UNAUTHORIZED', 'Not signed in');
		return null;
	}
	if (normalized === IMAGES_PATH) {
		if (!IMAGE_METHODS.has(method)) return errorResponse('NOT_FOUND', 'Not found');
		if (!hasCredential(request, false)) return errorResponse('UNAUTHORIZED', 'Not signed in');
		return null;
	}
	if (normalized === FAVICON_PATH) {
		if (method !== 'GET') return errorResponse('NOT_FOUND', 'Not found');
		if (!hasCredential(request, false)) return errorResponse('UNAUTHORIZED', 'Not signed in');
		return null;
	}
	if (method === 'POST' && normalized === '/api/sync') {
		if (!hasCredential(request, false)) return errorResponse('UNAUTHORIZED', 'Not signed in');
		return null;
	}

	const matched = CONTRACT_ROUTES.get(`${method} ${normalized}`);
	if (matched) {
		if (matched.auth && !hasCredential(request, false)) return errorResponse('UNAUTHORIZED', 'Not signed in');
		return null;
	}

	if (pathname.startsWith('/api/auth/') && authRoute(request, pathname, cfg)) return null;
	return errorResponse('NOT_FOUND', 'Not found');
}
