import { AsyncLocalStorage } from 'node:async_hooks';
import type { R2Bucket } from '@cloudflare/workers-types';
import type { Server } from 'bun';
import type { Config } from './config';
import type { Store } from './db/store';
import { errorResponse } from './errors';
import {
	CLOSED,
	greeting,
	liveProtocol,
	protocolHeaders,
	readerOf,
	sender,
	SESSION_ENDED,
	type Live,
	type Reader,
} from './live';
import { createLocal, type Local, type LocalOptions } from './local';
import { dbRambleData, rambleRoute, upstreamOf, upstreamUrl, type ConnectUpstream } from './ramble';
import type { OpenSocket } from './ramble-gemini';
import type { Socket, StreamEvents } from './sockets';

type SocketData = { start: (socket: Socket) => StreamEvents; events?: StreamEvents };

/** The sync sockets on Bun: a set of open sockets, `ping` answered with `pong` like the Durable Object's auto-response. */
function bunLive(
	store: Store,
	stream: (request: Request, protocol: string | null, start: SocketData['start']) => Response,
): Live {
	const sockets = new Map<Socket, Reader>();
	return {
		accept: (request, opened) =>
			stream(request, liveProtocol(request), socket => {
				const reader = readerOf(request, opened);
				sockets.set(socket, reader);
				socket.send(greeting(store, reader));
				return {
					message: data => data === 'ping' && socket.send('pong'),
					close: () => sockets.delete(socket),
				};
			}),
		publish(commit) {
			const messageFor = sender(store, commit);
			for (const [socket, reader] of sockets) {
				const message = messageFor(reader);
				if (message === CLOSED) socket.close(SESSION_ENDED.code, SESSION_ENDED.reason);
				else if (message !== null) socket.send(message);
			}
		},
	};
}

/** ElevenLabs from Bun, whose `WebSocket` client can set the key header. */
function bunUpstream(apiKey: string): ConnectUpstream {
	return ({ keyterms }, events) =>
		new Promise((resolve, reject) => {
			// Bun's client takes headers; the DOM typing the root config loads does not know them.
			const socket = new WebSocket(upstreamUrl(keyterms), { headers: { 'xi-api-key': apiKey } } as never);
			socket.addEventListener('open', () =>
				resolve({ send: text => socket.send(text), close: () => socket.close(1000, 'Done') }),
			);
			socket.addEventListener('message', ({ data }) => typeof data === 'string' && events.message(data));
			socket.addEventListener('close', () => {
				reject(new Error('ElevenLabs refused the connection'));
				events.close();
			});
		});
}

/** A WebSocket from Bun. Gemini sends its messages as binary frames, so they are decoded to text. */
const bunSocket: OpenSocket = (url, events) =>
	new Promise((resolve, reject) => {
		const socket = new WebSocket(url);
		socket.binaryType = 'arraybuffer';
		let opened = false;
		socket.addEventListener('open', () => {
			opened = true;
			resolve({ send: text => socket.send(text), close: () => socket.close(1000, 'Done') });
		});
		socket.addEventListener('message', ({ data }) =>
			events.message(typeof data === 'string' ? data : new TextDecoder().decode(data as ArrayBuffer)),
		);
		socket.addEventListener('close', ({ code, reason }) => {
			if (!opened) reject(new Error(`The upstream refused the connection: ${code} ${reason}`));
			else events.close();
		});
	});

/**
 * The Bun dev server: the account service and every node it hosts on Bun's HTTP server, each node's sync sockets and
 * Ramble socket with it. Bun upgrades through `server.upgrade` and needs the fetch handler to answer nothing, so an
 * accepted upgrade returns a marker response that `fetch` swaps for `undefined`. No idle timeout, since sync sockets
 * stay open.
 */
export async function serveDev(
	port: number,
	settings: Config,
	databases: Pick<LocalOptions, 'central' | 'openNode' | 'forgetNode'>,
	bucket: R2Bucket,
): Promise<{ server: Server<SocketData>; local: Local }> {
	const upgraded = new WeakSet<Response>();
	let server: Server<SocketData> | undefined;
	// Bun upgrades only the request it handed to `fetch`, and a node is served a copy of it under its own path.
	const incoming = new AsyncLocalStorage<Request>();
	const upgrade = (_request: Request, protocol: string | null, start: SocketData['start']) => {
		const original = incoming.getStore();
		if (!original || !server?.upgrade(original, { data: { start }, headers: protocolHeaders(protocol) })) {
			return errorResponse('BAD_REQUEST', 'Upgrade failed');
		}
		const marker = new Response(null);
		upgraded.add(marker);
		return marker;
	};
	const connect = upstreamOf(settings, bunUpstream, bunSocket);
	const local = await createLocal({
		...databases,
		config: settings,
		bucket,
		live: (_owner, store) => bunLive(store, upgrade),
		ramble: app => rambleRoute(dbRambleData(app.db), upgrade, connect),
	});
	server = Bun.serve<SocketData>({
		development: true,
		idleTimeout: 0,
		port,
		async fetch(request) {
			const response = await incoming.run(request, () => local.fetch(request));
			return upgraded.has(response) ? undefined : response;
		},
		websocket: {
			open(socket) {
				socket.data.events = socket.data.start(socket);
			},
			close(socket) {
				socket.data.events?.close();
			},
			message(socket, message) {
				socket.data.events?.message(typeof message === 'string' ? message : new Uint8Array(message));
			},
		},
	});
	return { server, local };
}
