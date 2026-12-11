import type { ScheduledController } from '@cloudflare/workers-types';
import { instrumentDurableObjectWithSentry, withSentry } from '@sentry/cloudflare';
import { createQuotaGate, handleQuotaControl, QUOTA_TRIPPED_HEADER } from 'sync-engine/cloudflare';
import { QUOTA_RESET_PATH } from '../../shared/api/contract';
import type { Actor } from '../../shared/auth';
import { CentralObject } from './central-object';
import { HOSTED_NODE_PATH } from './central-directory';
import { config, type Env } from './config';
import { errorResponse } from './errors';
import { callerFor, nodeRequest } from './node-host';
import { tokenVerifier } from './node-token';
import { Ramble as RambleObject } from './ramble-object';
import { sentryOptions } from './sentry';
import { SpaceObject } from './space-object';
import { CENTRAL_INTERNAL, centralFetch, centralStub } from './stubs';
import { gateWorkerRequest } from './worker-gate';
import { serveNode } from './worker-node';

/**
 * The Cloudflare entry `wrangler.jsonc` names: the account service and the nodes it hosts. Static assets never reach
 * it. `/n/<user>/api/*` is that user's node, whose caller the Worker works out without waking the account service
 * for a node token, and `/api/*` is the account service, which passes what is not its own to a node.
 */

export const Central = instrumentDurableObjectWithSentry(sentryOptions, CentralObject);
export const Space = instrumentDurableObjectWithSentry(sentryOptions, SpaceObject);
export const Ramble = instrumentDurableObjectWithSentry(sentryOptions, RambleObject as never);

const quotaGate = createQuotaGate({ project: 'procrastimate' });

const verifiers = new WeakMap<Env, ReturnType<typeof tokenVerifier>>();
function verifier(env: Env) {
	let verify = verifiers.get(env);
	if (!verify) {
		const keys = async () => {
			const response = quotaGate.observe(
				(await centralStub(env).fetch('https://internal/api/keys')) as unknown as Response,
			);
			if (!response.ok) throw new Error(`keys answered ${response.status}`);
			return ((await response.json()) as { keys: JsonWebKey[] }).keys;
		};
		verifiers.set(env, (verify = tokenVerifier(keys, null)));
	}
	return verify;
}

/**
 * Whether the account service hosts a node for `user`, remembered for a minute per isolate: an object is made the
 * first time it is asked for, so a path that names nobody must never reach one.
 */
const HOSTED_MS = 60_000;
const hosted = new Map<string, { hosted: boolean; until: number }>();
async function isHosted(env: Env, user: string): Promise<boolean | Response> {
	const known = hosted.get(user);
	if (known && known.until > Date.now()) return known.hosted;
	const response = quotaGate.observe(await centralFetch(env, 'hosted', { user }));
	if (response.headers.has(QUOTA_TRIPPED_HEADER) || !response.ok) return response;
	const answer = (await response.json()) as boolean;
	if (hosted.size >= 1000) hosted.clear();
	hosted.set(user, { hosted: answer, until: Date.now() + HOSTED_MS });
	return answer;
}

async function fetch(request: Request, env: Env): Promise<Response> {
	// Before routing, so a misconfigured deploy fails every request with the missing key named.
	const cfg = config(env);
	const control = await handleQuotaControl(request, {
		secret: cfg.quotaTripSecret,
		forward: req => centralStub(env).fetch(req as never) as unknown as Promise<Response>,
		gate: quotaGate,
		healthPath: CENTRAL_INTERNAL.health,
	});
	if (control) return control;
	const { pathname } = new URL(request.url);
	// Other `/internal/*` paths exist only for Worker-to-DO stub calls, never from the public internet.
	if (pathname.startsWith('/internal/')) return new Response('Not found', { status: 404 });
	const early = await gateWorkerRequest(request, cfg);
	if (early) return early;
	// Past the gate, so the owner can reset a tripped quota; the object reads the session exempt and checks who asks.
	if (request.method === 'POST' && pathname === QUOTA_RESET_PATH) {
		const response = (await centralStub(env).fetch(request as never)) as unknown as Response;
		if (response.ok) quotaGate.clear();
		return response;
	}
	const blocked = quotaGate.check(request);
	if (blocked) return blocked;
	const direct = HOSTED_NODE_PATH.exec(pathname);
	if (!direct) {
		return quotaGate.observe((await centralStub(env).fetch(request as never)) as unknown as Response);
	}
	const [, owner, path] = direct as unknown as [string, string, string];
	const hostedCheck = await isHosted(env, owner);
	if (hostedCheck instanceof Response) return hostedCheck;
	if (!hostedCheck) return errorResponse('NOT_FOUND', 'No such space');
	let quotaBlock: Response | null = null;
	const session = async (authed: Request) => {
		const response = quotaGate.observe(await centralFetch(env, 'session', {}, { headers: authed.headers }));
		if (response.headers.has(QUOTA_TRIPPED_HEADER)) {
			quotaBlock = response;
			return null;
		}
		return response.ok ? ((await response.json()) as Actor | null) : null;
	};
	const asked = nodeRequest(request, path);
	const verified = await callerFor(asked, owner, verifier(env), session);
	if (quotaBlock) return quotaBlock;
	return quotaGate.observe(await serveNode(asked, env, owner, verified?.actor ?? null, verified?.expiresAt ?? null));
}

/** A throw marks the cron check-in failed. */
async function scheduled(controller: ScheduledController, env: Env) {
	config(env);
	// Always reach the DO for the daily backup cron so a tripped DO marks the skipped backup and arms its post-reset alarm.
	const response = quotaGate.observe(await centralFetch(env, 'cron', { at: controller.scheduledTime }));
	if (response.headers.has(QUOTA_TRIPPED_HEADER)) {
		console.log(`cron ${controller.cron} deferred until after UTC reset: project quota tripped`);
		return;
	}
	if (!response.ok) throw new Error(`cron ${controller.cron} failed: ${response.status} ${await response.text()}`);
	const said = (await response.json()) as string;
	if (said) console.log(said);
}

// A copy, because `withSentry` patches the handler object it is given.
export default withSentry(sentryOptions, { fetch, scheduled } as never);
