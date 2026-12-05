import type { Env } from './config';
import { errorResponse } from './errors';
import { callerFor } from './node-host';
import { tokenVerifier } from './node-token';
import { Ramble as RambleObject } from './ramble-object';
import { SpaceObject } from './space-object';
import { serveNode } from './worker-node';

/**
 * The Cloudflare entry of a node on its owner's own account, which `wrangler.node.jsonc` names: one user's space and
 * nothing else. It has no accounts and no sessions. It trusts one account service, `AUTH_ISSUER`, whose public keys
 * it fetches, and serves one user, `OWNER_USER_ID`; the app talks to it straight from the browser and the phone, so
 * it answers the app's origin across origins.
 */

export const Space = SpaceObject;
export const Ramble = RambleObject;

const verifiers = new Map<string, ReturnType<typeof tokenVerifier>>();
function verifier(issuer: string) {
	let verify = verifiers.get(issuer);
	if (!verify) {
		const keys = async () => {
			const response = await fetch(`${issuer}/api/keys`, { signal: AbortSignal.timeout(10_000) });
			if (!response.ok) throw new Error(`${issuer} answered ${response.status} for its keys`);
			return ((await response.json()) as { keys: JsonWebKey[] }).keys;
		};
		verifiers.set(issuer, (verify = tokenVerifier(keys, issuer)));
	}
	return verify;
}

const ALLOWED_HEADERS =
	'authorization, content-type, x-procrastimate-client, x-procrastimate-device, x-procrastimate-device-name';

/** The app is served by the account service, so that origin alone may call from a browser. A phone sends none. */
function cors(response: Response, issuer: string): Response {
	if (response.status === 101) return response;
	const headers = new Headers(response.headers);
	headers.set('access-control-allow-origin', issuer);
	headers.set('vary', 'origin');
	return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		const owner = env.OWNER_USER_ID?.trim();
		const issuer = env.AUTH_ISSUER?.trim().replace(/\/+$/, '');
		if (!owner || !issuer) throw new Error('A node needs AUTH_ISSUER and OWNER_USER_ID');
		if (request.method === 'OPTIONS') {
			return new Response(null, {
				status: 204,
				headers: {
					'access-control-allow-origin': issuer,
					'access-control-allow-methods': 'GET, HEAD, POST, PUT, PATCH, DELETE',
					'access-control-allow-headers': ALLOWED_HEADERS,
					'access-control-max-age': '86400',
				},
			});
		}
		if (!new URL(request.url).pathname.startsWith('/api/')) return errorResponse('NOT_FOUND', 'Not found');
		// Links a node makes open the app, which lives with the account service, whoever asked for them.
		const headers = new Headers(request.headers);
		headers.set('origin', issuer);
		const from = new Request(request, { headers });
		const caller = await callerFor(from, owner, verifier(issuer), null);
		return cors(await serveNode(from, env, owner, caller), issuer);
	},
};
