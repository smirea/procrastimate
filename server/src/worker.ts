import type { ScheduledController } from '@cloudflare/workers-types';
import { instrumentDurableObjectWithSentry, withSentry } from '@sentry/cloudflare';
import { createQuotaGate, handleQuotaControl, QUOTA_TRIPPED_HEADER } from 'sync-engine/cloudflare';
import { QUOTA_RESET_PATH } from '../../shared/api/contract';
import type { Actor } from '../../shared/auth';
import { RAMBLE_SOCKET_PATH } from '../../shared/ramble/protocol';
import { AppObject } from './app-object';
import { appFetch, appStub, INTERNAL } from './app-stub';
import { config, type Env } from './config';
import { imagesRoute, isImageRoute, type Grant } from './image-bytes';
import { rambleEntry, type RambleRoute } from './ramble';
import { Ramble as RambleObject, RAMBLE_ACTOR_HEADER } from './ramble-object';
import { sentryOptions } from './sentry';
import { gateWorkerRequest } from './worker-gate';

/**
 * The Cloudflare entry `wrangler.jsonc` names. Static assets never reach it. `/api/*` goes to the one `App` object,
 * except Ramble's socket, which the Worker authenticates through `App` and hands to the user's `Ramble` object, so
 * an hour of audio frames never runs on the object every request waits on, and attachment bytes, which the Worker
 * streams to and from the bucket itself once `App` has granted the request.
 */

export const App = instrumentDurableObjectWithSentry(sentryOptions, AppObject);
export const Ramble = instrumentDurableObjectWithSentry(sentryOptions, RambleObject as never);

const quotaGate = createQuotaGate({ project: 'procrastimate' });

/** Hands an authenticated upgrade to the user's `Ramble` object. */
function toRambleObject(env: Env): RambleRoute {
	const namespace = env.RAMBLE;
	if (!namespace) throw new Error('The RAMBLE Durable Object binding is missing');
	return async (request, actor) => {
		const headers = new Headers(request.headers);
		headers.set(RAMBLE_ACTOR_HEADER, JSON.stringify(actor));
		const stub = namespace.get(namespace.idFromName(actor.id));
		return stub.fetch(new Request(request, { headers }) as never) as unknown as Promise<Response>;
	};
}

async function ramble(request: Request, env: Env): Promise<Response> {
	const answer = quotaGate.observe(await appFetch(env, 'actor', {}, { headers: request.headers }));
	if (answer.headers.has(QUOTA_TRIPPED_HEADER) || !answer.ok) return answer;
	return rambleEntry(request, (await answer.json()) as Actor | null, toRambleObject(env));
}

/** `App` decides who may touch which object, from the request's headers and query alone: the body never reaches it. */
async function images(request: Request, env: Env): Promise<Response> {
	if (!env.ATTACHMENTS) throw new Error('The ATTACHMENTS R2 binding is missing');
	return imagesRoute(request, env.ATTACHMENTS, async () => {
		const query = Object.fromEntries(new URL(request.url).searchParams);
		// A `HEAD` is asked as the `GET` it reads like, since its answer would carry no grant.
		const method = request.method === 'HEAD' ? 'GET' : request.method;
		const answer = quotaGate.observe(await appFetch(env, 'images', query, { method, headers: request.headers }));
		return answer.ok ? ((await answer.json()) as Grant) : answer;
	});
}

async function fetch(request: Request, env: Env): Promise<Response> {
	// Before routing, so a misconfigured deploy fails every request with the missing key named.
	const cfg = config(env);
	const control = await handleQuotaControl(request, {
		secret: cfg.quotaTripSecret,
		forward: req => appStub(env).fetch(req as never) as unknown as Promise<Response>,
		gate: quotaGate,
		healthPath: INTERNAL.health,
	});
	if (control) return control;
	const { pathname } = new URL(request.url);
	// Other `/internal/*` paths exist only for Worker-to-DO stub calls, never from the public internet.
	if (pathname.startsWith('/internal/')) return new Response('Not found', { status: 404 });
	const early = await gateWorkerRequest(request, cfg);
	if (early) return early;
	// Past the gate, so the owner can reset a tripped quota; the object reads the session exempt and checks who asks.
	if (request.method === 'POST' && pathname === QUOTA_RESET_PATH) {
		const response = (await appStub(env).fetch(request as never)) as unknown as Response;
		if (response.ok) quotaGate.clear();
		return response;
	}
	const blocked = quotaGate.check(request);
	if (blocked) return blocked;
	if (pathname === RAMBLE_SOCKET_PATH) return ramble(request, env);
	if (isImageRoute(request)) return images(request, env);
	return quotaGate.observe((await appStub(env).fetch(request as never)) as unknown as Response);
}

/** A throw marks the cron check-in failed. */
async function scheduled(controller: ScheduledController, env: Env) {
	config(env);
	// Always reach the DO for the daily backup cron so a tripped DO marks the skipped backup and arms its post-reset alarm.
	const response = quotaGate.observe(
		await appFetch(env, 'cron', { cron: controller.cron, at: controller.scheduledTime }),
	);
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
