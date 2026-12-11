import type { DurableObjectNamespace } from '@cloudflare/workers-types';
import type { Env } from './config';

/** The account service is one object: every session and the directory live in its database. */
const CENTRAL_NAME = 'main';

/** What the Worker and the other objects ask an object for, on paths the internet never reaches. */
export const CENTRAL_INTERNAL = {
	/** Who a session names, and whether `node` is a user this service hosts. */
	session: '/internal/session',
	hosted: '/internal/hosted',
	person: '/internal/person',
	/** A hosted node's share list, which only an object of this Worker can send. */
	grantees: '/internal/grantees',
	legacy: '/internal/legacy',
	cron: '/internal/cron',
	health: '/internal/health',
} as const;

export const SPACE_INTERNAL = {
	images: '/internal/images',
	/** Empties the object for good. Only the account service's object asks. */
	wipe: '/internal/wipe',
	rambleZone: '/internal/ramble/zone',
	rambleKeyterms: '/internal/ramble/keyterms',
	rambleStored: '/internal/ramble/stored',
	rambleAdd: '/internal/ramble/add',
	health: '/internal/health',
	/** Clears today's quota counters on a hosted node when the owner resets the project quota via Central. */
	resetQuota: '/internal/space-quota-reset',
} as const;

type Params = Record<string, string | number>;

function internal(path: string, params: Params): string {
	const url = new URL(`https://internal${path}`);
	for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
	return url.toString();
}

function namespace(env: Env, binding: 'CENTRAL' | 'SPACE'): DurableObjectNamespace {
	const found = env[binding];
	if (!found) throw new Error(`The ${binding} Durable Object binding is missing`);
	return found;
}

export function centralStub(env: Env) {
	const central = namespace(env, 'CENTRAL');
	return central.get(central.idFromName(CENTRAL_NAME));
}

export const centralFetch = (
	env: Env,
	call: keyof typeof CENTRAL_INTERNAL,
	params: Params = {},
	init?: RequestInit,
): Promise<Response> =>
	centralStub(env).fetch(internal(CENTRAL_INTERNAL[call], params), init as never) as unknown as Promise<Response>;

/** One object per user: their node, named by their id. */
export function spaceStub(env: Env, owner: string) {
	const spaces = namespace(env, 'SPACE');
	return spaces.get(spaces.idFromName(owner));
}

export const spaceFetch = (
	env: Env,
	owner: string,
	call: keyof typeof SPACE_INTERNAL,
	params: Params = {},
	init?: RequestInit,
): Promise<Response> =>
	spaceStub(env, owner).fetch(internal(SPACE_INTERNAL[call], params), init as never) as unknown as Promise<Response>;
