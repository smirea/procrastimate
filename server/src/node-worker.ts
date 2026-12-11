import { createQuotaGate, handleQuotaControl, QUOTA_TRIPPED_HEADER } from 'sync-engine/cloudflare';
import { QUOTA_RESET_PATH } from '../../shared/api/contract';
import { NODE_HEADER } from './caller';
import { quotaSettings, type Env } from './config';
import { callerFor } from './node-host';
import { tokenVerifier } from './node-token';
import { Ramble as RambleObject } from './ramble-object';
import { SpaceObject } from './space-object';
import { SPACE_INTERNAL, spaceStub } from './stubs';
import { gateNodeRequest } from './worker-gate';
import { serveNode } from './worker-node';

/**
 * The Cloudflare entry of a node on its owner's own account, which `wrangler.node.jsonc` names: one user's space and
 * nothing else. It has no accounts and no sessions. It trusts one account service, `AUTH_ISSUER`, whose public keys
 * it fetches, and serves one user, `OWNER_USER_ID`; the app talks to it straight from the browser and the phone, so
 * it answers the app's origin across origins.
 */

export const Space = SpaceObject;
export const Ramble = RambleObject;

const quotaGate = createQuotaGate({ project: 'procrastimate-node' });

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
	'authorization, content-encoding, content-type, x-procrastimate-client, x-procrastimate-device, x-procrastimate-device-name';
const EXPOSED_HEADERS = `Retry-After, ${QUOTA_TRIPPED_HEADER}`;

/** The app is served by the account service, so that origin alone may call from a browser. A phone sends none. */
function cors(response: Response, issuer: string): Response {
	if (response.status === 101) return response;
	const headers = new Headers(response.headers);
	headers.set('access-control-allow-origin', issuer);
	headers.set('access-control-expose-headers', EXPOSED_HEADERS);
	headers.set('vary', 'origin');
	return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		const owner = env.OWNER_USER_ID?.trim();
		const issuer = env.AUTH_ISSUER?.trim().replace(/\/+$/, '');
		if (!owner || !issuer) throw new Error('A node needs AUTH_ISSUER and OWNER_USER_ID');
		const control = await handleQuotaControl(request, {
			secret: quotaSettings(env).quotaTripSecret,
			forward: req => {
				const headers = new Headers(req.headers);
				headers.set(NODE_HEADER, owner);
				return spaceStub(env, owner).fetch(new Request(req, { headers }) as never) as unknown as Promise<Response>;
			},
			gate: quotaGate,
			healthPath: SPACE_INTERNAL.health,
		});
		if (control) return control;
		const { pathname } = new URL(request.url);
		if (pathname.startsWith('/internal/')) return new Response('Not found', { status: 404 });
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
		// Links a node makes open the app, which lives with the account service, whoever asked for them.
		const headers = new Headers(request.headers);
		headers.set('origin', issuer);
		const from = new Request(request, { headers });
		const early = gateNodeRequest(from, pathname, null);
		if (early) return cors(early, issuer);
		// Past the gate, so the own-node owner can reset a tripped quota on their own account.
		if (request.method === 'POST' && pathname === QUOTA_RESET_PATH) {
			const verified = await callerFor(from, owner, verifier(issuer), null);
			const response = await serveNode(from, env, owner, verified?.actor ?? null, verified?.expiresAt ?? null);
			if (response.ok) quotaGate.clear();
			return cors(response, issuer);
		}
		const blocked = quotaGate.check(from);
		if (blocked) return cors(blocked, issuer);
		const verified = await callerFor(from, owner, verifier(issuer), null);
		return cors(
			quotaGate.observe(await serveNode(from, env, owner, verified?.actor ?? null, verified?.expiresAt ?? null)),
			issuer,
		);
	},
};
