import type { ScheduledController } from '@cloudflare/workers-types';
import { instrumentDurableObjectWithSentry, withSentry } from '@sentry/cloudflare';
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
import { centralFetch, centralStub } from './stubs';
import { serveNode } from './worker-node';

/**
 * The Cloudflare entry `wrangler.jsonc` names: the account service and the nodes it hosts. Static assets never reach
 * it. `/n/<user>/api/*` is that user's node, whose caller the Worker works out without waking the account service
 * for a node token, and `/api/*` is the account service, which passes what is not its own to a node.
 */

export const Central = instrumentDurableObjectWithSentry(sentryOptions, CentralObject);
export const Space = instrumentDurableObjectWithSentry(sentryOptions, SpaceObject);
export const Ramble = instrumentDurableObjectWithSentry(sentryOptions, RambleObject as never);

const verifiers = new WeakMap<Env, ReturnType<typeof tokenVerifier>>();
function verifier(env: Env) {
	let verify = verifiers.get(env);
	if (!verify) {
		const keys = async () => {
			const response = (await centralStub(env).fetch('https://internal/api/keys')) as unknown as Response;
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
async function isHosted(env: Env, user: string): Promise<boolean> {
	const known = hosted.get(user);
	if (known && known.until > Date.now()) return known.hosted;
	const answer = (await (await centralFetch(env, 'hosted', { user })).json()) as boolean;
	if (hosted.size >= 1000) hosted.clear();
	hosted.set(user, { hosted: answer, until: Date.now() + HOSTED_MS });
	return answer;
}

async function fetch(request: Request, env: Env): Promise<Response> {
	// Before routing, so a misconfigured deploy fails every request with the missing key named.
	config(env);
	const direct = HOSTED_NODE_PATH.exec(new URL(request.url).pathname);
	if (!direct) return centralStub(env).fetch(request as never) as unknown as Promise<Response>;
	const [, owner, path] = direct as unknown as [string, string, string];
	if (!(await isHosted(env, owner))) return errorResponse('NOT_FOUND', 'No such space');
	const session = async (authed: Request) =>
		(await (await centralFetch(env, 'session', {}, { headers: authed.headers })).json()) as Actor | null;
	const asked = nodeRequest(request, path);
	return serveNode(asked, env, owner, await callerFor(asked, owner, verifier(env), session));
}

/** A throw marks the cron check-in failed. */
async function scheduled(controller: ScheduledController, env: Env) {
	config(env);
	const response = await centralFetch(env, 'cron', { at: controller.scheduledTime });
	if (!response.ok) throw new Error(`cron ${controller.cron} failed: ${response.status} ${await response.text()}`);
	console.log((await response.json()) as string);
}

// A copy, because `withSentry` patches the handler object it is given.
export default withSentry(sentryOptions, { fetch, scheduled } as never);
