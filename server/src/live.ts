import { LIVE_PROTOCOL, liveReader, type Commit, type LiveReader } from 'sync-engine/core';
import type { Store } from './db/store';
import { readerContext } from './writes';

/**
 * A node's sync sockets: a device holds one open at `/api/live`. Every commit on the node goes to every open socket
 * as the rows it changed, filtered to what that socket's reader may see (`view`), which a commit that shows the reader
 * nothing leaves empty. A device then pulls only when it reconnects too far behind for its greeting. The `Space`
 * Durable Object hibernates its sockets and answers `ping` with `pong` without waking; the Bun dev server holds them
 * in memory.
 */
export type Live = {
	/** Answers the upgrade of a request `liveRoute` let in. */
	accept(request: Request, opened: Opened): Response;
	publish(commit: Commit): void;
};

/**
 * Who opened a socket. `expiresAt` is the epoch-ms expiry of the node token (or hosted session) that opened it, or
 * null for a bearer without an expiry, such as a personal API token.
 */
export type Opened = { actor: string; expiresAt: number | null };

/**
 * What a socket keeps of its reader, small enough for a hibernating socket's attachment. A reader without a token
 * expiry is kept at revision 0, which the engine sends heads and no rows: it pulls, and the pull proves who it is.
 */
export type Reader = Opened & Pick<LiveReader, 'rev' | 'client'>;

export const UNKNOWN_READER: Reader = { actor: '', expiresAt: null, rev: 0, client: null };

/** The engine keeps each client's last sequence by this id, and names it as the writer of a commit. */
export const clientIdOf = (actor: string, client: string) => `${actor}:${client}`;

/** The reader a socket's URL names, as the engine greets it. */
export function readerOf(request: Request, opened: Opened): Reader & LiveReader {
	const said = liveReader(request.url);
	return {
		...opened,
		...said,
		rev: opened.expiresAt === null ? 0 : said.rev,
		client: said.client === null ? null : clientIdOf(opened.actor, said.client),
	};
}

export const kept = ({ actor, expiresAt, rev, client }: Reader): Reader => ({ actor, expiresAt, rev, client });

export const greeting = (store: Store, reader: Reader & LiveReader) =>
	store.space.greet(reader, readerContext(reader.actor));

/** Sent in place of a message to a socket whose node token has expired: the host closes it. */
export const CLOSED = Symbol('closed');
export const SESSION_ENDED = { code: 4401, reason: 'Session ended' } as const;

/**
 * What each socket is sent for one commit. A node holds no sessions of its own, so a socket keeps the expiry of the
 * short-lived node token that opened it and closes once it passes, forcing a reconnect with a fresh token from the
 * account service. Every device of one user that reads the same revision is sent the same text, except the one that
 * wrote the commit, which is sent nothing.
 */
export function sender(
	store: Store,
	commit: Commit,
	now = Date.now(),
): (reader: Reader) => string | null | typeof CLOSED {
	const texts = new Map<string, string | null>();
	return reader => {
		if (reader.expiresAt === null || reader.rev < 1) return headMessage(commit.head);
		if (now >= reader.expiresAt) return CLOSED;
		if (commit.client !== null && reader.client === commit.client) return null;
		const key = `${reader.rev}:${reader.actor}`;
		if (!texts.has(key)) {
			texts.set(key, store.space.live(commit, { rev: reader.rev, client: null }, readerContext(reader.actor)));
		}
		return texts.get(key)!;
	};
}

/** The engine's subprotocol, echoed only when offered: a client that offered none fails the handshake on an echo. */
export const liveProtocol = (request: Request): string | null =>
	request.headers
		.get('sec-websocket-protocol')
		?.split(',')
		.some(protocol => protocol.trim() === LIVE_PROTOCOL)
		? LIVE_PROTOCOL
		: null;

export const headMessage = (head: number) => JSON.stringify({ head });

export const protocolHeaders = (protocol: string | null): Record<string, string> =>
	protocol ? { 'Sec-WebSocket-Protocol': protocol } : {};
