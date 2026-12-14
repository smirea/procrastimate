import { bearerToken } from 'sync-engine/core';
import { contract, MARKDOWN, nodeContract } from '../../shared/api/contract';
import { IMAGES_PATH } from '../../shared/images';
import { FAVICON_PATH } from '../../shared/links';
import { RAMBLE_SOCKET_PATH } from '../../shared/ramble/protocol';
import { SENTRY_TUNNEL_PATH } from '../../shared/sentry';
import { originOf } from './app';
import { authMethods } from './better-auth';
import { HOSTED_NODE_PATH } from './central-directory';
import type { Config } from './config';
import { startDocs } from './docs';
import { errorResponse } from './errors';
import { looksLikeJwt } from './node-token';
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

const CENTRAL_ROUTES = collectContractRoutes(contract);
const NODE_ROUTES = collectContractRoutes(nodeContract);

function hasBearerHeader(request: Request): boolean {
	const header = request.headers.get('authorization') ?? '';
	return header.toLowerCase().startsWith('bearer ') && header.slice(7).trim().length > 0;
}

function hasSessionCookie(request: Request): boolean {
	const cookie = request.headers.get('cookie');
	return cookie !== null && SESSION_COOKIE.test(cookie);
}

function hasQueryBearer(request: Request): boolean {
	const token = new URL(request.url).searchParams.get('bearer');
	return token !== null && looksLikeJwt(token);
}

function hasCredential(request: Request, options: { subprotocol?: boolean; queryBearer?: boolean } = {}): boolean {
	if (hasBearerHeader(request) || hasSessionCookie(request)) return true;
	if (options.subprotocol && bearerToken(request) !== null) return true;
	if (options.queryBearer && hasQueryBearer(request)) return true;
	return false;
}

function normalizePath(pathname: string): string {
	return pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
}

/**
 * Shared edge checks for non-contract node routes (sync, live socket, Ramble socket, images, favicon). Returns `null`
 * when matched and admitted, `undefined` when the path is not one of these routes, or an early error response.
 */
function gateSpecialNodeRoute(request: Request, method: string, normalized: string): Response | null | undefined {
	if (normalized === '/api/live') {
		if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
			return errorResponse('UPGRADE_REQUIRED', 'Expected a WebSocket', 426);
		}
		if (!hasCredential(request, { subprotocol: true })) return errorResponse('UNAUTHORIZED', 'Not signed in');
		return null;
	}
	if (normalized === RAMBLE_SOCKET_PATH) {
		if (!hasCredential(request, { subprotocol: true })) return errorResponse('UNAUTHORIZED', 'Not signed in');
		return null;
	}
	if (normalized === IMAGES_PATH) {
		if (!IMAGE_METHODS.has(method)) return errorResponse('NOT_FOUND', 'Not found');
		const queryBearer = method === 'GET' || method === 'HEAD';
		if (!hasCredential(request, { queryBearer })) return errorResponse('UNAUTHORIZED', 'Not signed in');
		return null;
	}
	if (normalized === FAVICON_PATH) {
		if (method !== 'GET') return errorResponse('NOT_FOUND', 'Not found');
		if (!hasCredential(request)) return errorResponse('UNAUTHORIZED', 'Not signed in');
		return null;
	}
	if (method === 'POST' && normalized === '/api/sync') {
		if (!hasCredential(request)) return errorResponse('UNAUTHORIZED', 'Not signed in');
		return null;
	}
	return undefined;
}

/**
 * Edge gate for a node's `/api/*` routes (both hosted `/n/<owner>/api/*` and standalone own-node Workers).
 * `vapidPublicKey` is provided on the hosted Worker so `GET /api/push/key` answers without waking a DO; an own node
 * generates its VAPID keys in DO storage and passes `null`.
 */
export function gateNodeRequest(request: Request, pathname: string, vapidPublicKey: string | null): Response | null {
	const method = request.method.toUpperCase();
	const normalized = normalizePath(pathname);

	if (method === 'GET' && normalized === '/api/status') return Response.json({ ok: true });
	if (method === 'GET' && normalized === '/api/push/key' && vapidPublicKey !== null) {
		return Response.json({ publicKey: vapidPublicKey });
	}
	if (method === 'GET' && normalized === '/api/docs') {
		return new Response(startDocs(originOf(request)), {
			headers: {
				'Content-Type': MARKDOWN,
				'Content-Disposition': 'inline; filename="procrastimate.md"',
			},
		});
	}

	const special = gateSpecialNodeRoute(request, method, normalized);
	if (special !== undefined) return special;

	const matched = NODE_ROUTES.get(`${method} ${normalized}`);
	if (matched) {
		if (matched.auth && !hasCredential(request)) return errorResponse('UNAUTHORIZED', 'Not signed in');
		return null;
	}

	return errorResponse('NOT_FOUND', 'Not found');
}

/**
 * Answers stateless public routes, rejects unknown `/api/*` and `/n/<owner>/api/*` paths with `404`, and refuses
 * auth-required routes that carry no credential with `401`, all in the stateless Worker before waking any Durable
 * Object. Returns `null` when the request should proceed to the Durable Object.
 */
export async function gateWorkerRequest(request: Request, cfg: Config): Promise<Response | null> {
	const { pathname } = new URL(request.url);
	const direct = HOSTED_NODE_PATH.exec(pathname);
	if (direct) return gateNodeRequest(request, direct[2]!, cfg.vapid.publicKey);

	const method = request.method.toUpperCase();
	const normalized = normalizePath(pathname);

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

	const special = gateSpecialNodeRoute(request, method, normalized);
	if (special !== undefined) return special;

	const matched = CENTRAL_ROUTES.get(`${method} ${normalized}`);
	if (matched) {
		if (matched.auth && !hasCredential(request)) return errorResponse('UNAUTHORIZED', 'Not signed in');
		return null;
	}

	if (pathname.startsWith('/api/auth/')) return null;
	return errorResponse('NOT_FOUND', 'Not found');
}
