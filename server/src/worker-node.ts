import type { Actor } from '../../shared/auth';
import { NODE_HEADER, withCaller } from './caller';
import type { Env } from './config';
import { errorResponse } from './errors';
import { imagesRoute, isImageRoute, type Grant } from './image-bytes';
import { isRambleSocket } from './node-host';
import { RAMBLE_ACTOR_HEADER } from './ramble-object';
import { SPACE_INTERNAL, spaceStub } from './stubs';

/**
 * A request for `owner`'s node, on either Worker, once its caller is known. Most of it is the `Space` object's.
 * Attachment bytes the Worker streams to and from the bucket itself once the node has granted the request, so the
 * body never reaches the object, and Ramble's socket goes to the owner's `Ramble` object, so an hour of audio frames
 * never runs on the object every request waits on.
 */
export async function serveNode(
	request: Request,
	env: Env,
	owner: string,
	caller: Actor | null,
	expiresAt: number | null = null,
): Promise<Response> {
	const signed = withCaller(request, caller, { [NODE_HEADER]: owner }, expiresAt);
	const space = spaceStub(env, owner);
	if (isImageRoute(signed)) {
		const bucket = env.ATTACHMENTS;
		if (!bucket) return errorResponse('NOT_FOUND', 'This node stores no attachments');
		return imagesRoute(signed, bucket, async () => {
			const url = new URL(signed.url);
			url.pathname = SPACE_INTERNAL.images;
			// A `HEAD` is asked as the `GET` it reads like, since its answer would carry no grant. The body never goes.
			const method = signed.method === 'HEAD' ? 'GET' : signed.method;
			const answer = (await space.fetch(url.toString(), {
				method,
				headers: signed.headers,
			} as never)) as unknown as Response;
			return answer.ok ? ((await answer.json()) as Grant) : answer;
		});
	}
	if (isRambleSocket(signed)) {
		if (!caller || caller.kind !== 'human') return errorResponse('UNAUTHORIZED', 'Not signed in');
		if (caller.id !== owner) return errorResponse('FORBIDDEN', 'Only the owner of this space');
		const ramble = env.RAMBLE;
		if (!ramble) throw new Error('The RAMBLE Durable Object binding is missing');
		const headers = new Headers(signed.headers);
		headers.set(RAMBLE_ACTOR_HEADER, JSON.stringify(caller));
		const stub = ramble.get(ramble.idFromName(owner));
		return stub.fetch(new Request(signed, { headers }) as never) as unknown as Promise<Response>;
	}
	return space.fetch(signed as never) as unknown as Promise<Response>;
}
