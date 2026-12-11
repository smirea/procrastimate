import type { NodeToken, Sources } from 'shared/api/contract.ts';
import { SYNC_ENDPOINT } from 'shared/local-database.ts';

/**
 * Where each space this browser reads lives, and the tokens its nodes take. The account service knows who the user is
 * and which nodes they sync (`/api/directory/sources`); everything a space holds is asked of its node, with a token
 * the account service signs for that node alone. Runs in the page, in the feedback popup, and in the database worker,
 * which all reach the account service with the session cookie.
 */

/** A token is used for at most this long, however the device's clock and the server's disagree. */
const TOKEN_USE_MS = 50 * 60_000;
const TOKEN_MIN_USE_MS = 60_000;

type Held = { token: string; until: number };
type NodesMessage = { kind: 'directory'; sources: Sources } | { kind: 'forget-directory' } | { kind: 'forget-tokens' };

let directory: Promise<Sources> | null = null;
const tokens = new Map<string, Promise<Held>>();
const answered = new Set<(response: Response) => void>();
const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('procrastimate-nodes');

/** Hears every answer `nodes.ts` gets from the account service or a node, such as the quota breaker's 503. */
export function onNodeResponse(listener: (response: Response) => void): () => void {
	answered.add(listener);
	return () => void answered.delete(listener);
}

function observe(response: Response): Response {
	for (const listener of answered) listener(response);
	return response;
}

function applyDirectory(sources: Sources): void {
	if (directory) void directory.then(held => held.user !== sources.user && tokens.clear()).catch(() => {});
	directory = Promise.resolve(sources);
}

channel?.addEventListener('message', ({ data }: MessageEvent<NodesMessage>) => {
	if (data.kind === 'directory') applyDirectory(data.sources);
	else if (data.kind === 'forget-directory') {
		directory = null;
		tokens.clear();
	} else if (data.kind === 'forget-tokens') {
		tokens.clear();
	}
});

async function ask<T>(path: string, init: RequestInit = {}): Promise<T> {
	const response = observe(await fetch(path, { ...init, credentials: 'include' }));
	if (!response.ok) throw new NodeError(response.status, `${path} answered ${response.status}`);
	return (await response.json()) as T;
}

export class NodeError extends Error {
	constructor(
		readonly status: number,
		message: string,
	) {
		super(message);
	}
}

/** The user's nodes as the account service lists them, asked once until `forgetDirectory` or `useDirectory`. */
export function loadDirectory(): Promise<Sources> {
	directory ??= ask<Sources>('/api/directory/sources').catch(error => {
		directory = null;
		throw error;
	});
	return directory;
}

/** A list the caller already holds: one just fetched, or the one kept for a start offline. */
export function useDirectory(sources: Sources): void {
	applyDirectory(sources);
	channel?.postMessage({ kind: 'directory', sources } satisfies NodesMessage);
}

/** After a sign-out, or when the list may have changed. */
export function forgetDirectory(): void {
	directory = null;
	tokens.clear();
	channel?.postMessage({ kind: 'forget-directory' } satisfies NodesMessage);
}

/** A token carries the user's name, so a new name needs new ones. */
export function forgetTokens(): void {
	tokens.clear();
	channel?.postMessage({ kind: 'forget-tokens' } satisfies NodesMessage);
}

/** A node's address in full: a node the account service hosts is a path on it. */
export const absoluteUrl = (url: string) => new URL(url, self.location.origin).href.replace(/\/+$/, '');

/** What the sync engine syncs, from the directory's list. */
export const syncSources = (sources: Sources) =>
	sources.sources.map(source => ({ id: source.id, endpoint: `${absoluteUrl(source.url)}${SYNC_ENDPOINT}` }));

/** The node of `space`, or of the user for null. A space the list does not name is asked for once more, then refused. */
async function nodeOf(space: string | null): Promise<{ id: string; url: string }> {
	const find = (sources: Sources) => {
		const id = space ?? sources.user;
		const source = sources.sources.find(entry => entry.id === id);
		return source ? { id, url: absoluteUrl(source.url) } : null;
	};
	const known = find(await loadDirectory());
	if (known) return known;
	forgetDirectory();
	const fresh = find(await loadDirectory());
	if (!fresh) throw new NodeError(404, 'No node holds that space');
	return fresh;
}

async function mint(space: string): Promise<Held> {
	const { token, expiresAt } = await ask<NodeToken>('/api/node-token', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ audience: space }),
	});
	const life = Math.max(TOKEN_MIN_USE_MS, Math.min(TOKEN_USE_MS, expiresAt - Date.now() - TOKEN_MIN_USE_MS));
	return { token, until: Date.now() + life };
}

/** A token `space`'s node takes as the user, kept until shortly before it ends. */
export async function nodeToken(space: string): Promise<string> {
	const held = await tokens.get(space)?.catch(() => null);
	if (held && held.until > Date.now()) return held.token;
	const minted = mint(space);
	tokens.set(space, minted);
	try {
		return (await minted).token;
	} catch (error) {
		if (tokens.get(space) === minted) tokens.delete(space);
		throw error;
	}
}

/** A request to the node of `space`, signed as the user. `path` starts at `/api`. */
export async function nodeFetch(
	space: string | null,
	path: string,
	init: RequestInit = {},
	baseUrl?: string,
): Promise<Response> {
	const node = baseUrl && space ? { id: space, url: baseUrl.replace(/\/+$/, '') } : await nodeOf(space);
	const headers = new Headers(init.headers);
	headers.set('authorization', `Bearer ${await nodeToken(node.id)}`);
	return observe(await fetch(`${node.url}${path}`, { ...init, headers }));
}

/** An address a browser tab or a socket opens, which cannot carry a header, with the token it needs beside it. */
export async function nodeAddress(space: string | null, path: string): Promise<{ url: URL; token: string }> {
	const node = await nodeOf(space);
	return { url: new URL(`${node.url}${path}`), token: await nodeToken(node.id) };
}
