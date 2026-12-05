import type { Actor } from '../../shared/auth';

/**
 * How a node's host tells it who signed a request. The host is the only thing in front of a node, so it drops
 * whatever arrived under this name and sets what it verified: nothing outside can claim to be someone.
 */
const CALLER_HEADER = 'x-procrastimate-caller';
/** Says whose node a hosted request is for, since a Durable Object does not know the name it was made from. */
export const NODE_HEADER = 'x-procrastimate-node';

export function withCaller(request: Request, caller: Actor | null, extra: Record<string, string> = {}): Request {
	const headers = new Headers(request.headers);
	headers.delete(CALLER_HEADER);
	if (caller) headers.set(CALLER_HEADER, encodeURIComponent(JSON.stringify(caller)));
	for (const [name, value] of Object.entries(extra)) headers.set(name, value);
	return new Request(request, { headers });
}

export function callerOf(request: Request): Actor | null {
	const header = request.headers.get(CALLER_HEADER);
	return header ? (JSON.parse(decodeURIComponent(header)) as Actor) : null;
}
