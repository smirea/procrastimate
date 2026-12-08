import { and, eq, gt } from 'drizzle-orm';
import { LIVE_PROTOCOL, liveReader, type Commit, type LiveReader } from 'sync-engine/core';
import { session } from './db/auth-schema';
import type { Db } from './db/sqlite';
import type { Store } from './db/store';
import { readerContext } from './writes';

/**
 * The sync sockets: a device holds one open at `/api/live`. Every user's rows share one space, so every socket hears
 * every commit, and each is sent that commit's changes as its own reader sees them (`view`), which a commit that
 * shows the reader nothing leaves empty. A device then pulls only when it reconnects too far behind for its greeting.
 * The Durable Object hibernates its sockets and answers `ping` with `pong` without waking; the Bun dev server holds
 * them in memory.
 */
export type Live = {
	/** Answers the upgrade of a request `liveRoute` let in. */
	accept(request: Request, opened: Opened): Response;
	publish(commit: Commit): void;
};

/** Who opened a socket. `session` is null for a bearer that is no session, such as a personal token. */
export type Opened = { actor: string; session: string | null };

/**
 * What a socket keeps of its reader, small enough for a hibernating socket's attachment. A reader without a session
 * is kept at revision 0, which the engine sends heads and no rows: it pulls, and the pull proves who it is.
 */
export type Reader = Opened & Pick<LiveReader, 'rev' | 'client'>;

export const UNKNOWN_READER: Reader = { actor: '', session: null, rev: 0, client: null };

/** The engine keeps each client's last sequence by this id, and names it as the writer of a commit. */
export const clientIdOf = (actor: string, client: string) => `${actor}:${client}`;

/** The reader a socket's URL names, as the engine greets it. */
export function readerOf(request: Request, opened: Opened): Reader & LiveReader {
	const said = liveReader(request.url);
	return {
		...opened,
		...said,
		rev: opened.session === null ? 0 : said.rev,
		client: said.client === null ? null : clientIdOf(opened.actor, said.client),
	};
}

export const kept = ({ actor, session, rev, client }: Reader): Reader => ({ actor, session, rev, client });

export const greeting = (store: Store, reader: Reader & LiveReader) =>
	store.space.greet(reader, readerContext(reader.actor));

/** Sent in place of a message to a socket whose session is gone: the host closes it. */
export const CLOSED = Symbol('closed');
export const SESSION_ENDED = { code: 4401, reason: 'Session ended' } as const;

/** The session a socket was opened with, while it is stored and not expired: one lookup by its key. */
export const storedSession = (db: Db, id: string, now: number) =>
	db
		.select({ id: session.id })
		.from(session)
		.where(and(eq(session.id, id), gt(session.expiresAt, new Date(now))));

/**
 * What each socket is sent for one commit. A session that was signed out or revoked since the socket opened must not
 * keep reading over it, so each session's row is read once per commit, by its key. Every device of one user that
 * reads the same revision is sent the same text, but the one that wrote the commit, which is sent nothing.
 */
export function sender(
	store: Store,
	commit: Commit,
	now = Date.now(),
): (reader: Reader) => string | null | typeof CLOSED {
	const stored = new Map<string, boolean>();
	const texts = new Map<string, string | null>();
	const signedIn = (id: string) => {
		if (!stored.has(id)) stored.set(id, storedSession(store.db, id, now).get() !== undefined);
		return stored.get(id)!;
	};
	return reader => {
		if (reader.session === null || reader.rev < 1) return headMessage(commit.head);
		if (!signedIn(reader.session)) return CLOSED;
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
