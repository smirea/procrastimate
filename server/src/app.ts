import { eq } from 'drizzle-orm';
import type { QuotaController } from 'sync-engine/cloudflare';
import { settings } from '../../shared/db/schema';
import type { Person } from '../../shared/sharing';
import type { NodeConfig } from './config';
import type { Store } from './db/store';
import type { Db } from './db/sqlite';
import type { Live } from './live';
import { rememberHuman } from './people';
import { reportError } from './sentry';

/** What a node and the account service say to each other, which is all the service ever hears of a space. */
export type Directory = {
	/** Who a user id is, when the owner shares with someone the node has not met. */
	person(id: string): Promise<Pick<Person, 'id' | 'name'> | null>;
	/** Everyone the owner shares with now, so the service tells their devices to sync this node, or to stop. */
	shared(grantees: readonly string[]): Promise<void>;
};

/**
 * A node: one user's space and everything a request handler needs to serve it, built once per process by the Bun
 * server and once per object by the `Space` Durable Object. Routes read `app`, never the raw bindings. `live` holds
 * the sync sockets.
 */
export type App = {
	config: NodeConfig;
	/** Whose space this is. Every row here is theirs, and a guest reaches only what their `access` rows name. */
	ownerId: string;
	db: Db;
	store: Store;
	live: Live;
	directory: Directory;
	/** Runs `work` after the response, such as naming a feedback task. Committed writes publish through `store.onCommit`. */
	defer: (work: () => Promise<void>) => void;
	/** Reconciles the Durable Object's delivery alarm after push or webhook state changes; no-op on Bun. */
	scheduleDelivery: () => void;
	/** The Durable Object's daily quota meter; null on Bun, which meters nothing. */
	quota: QuotaController | null;
};

export function createApp(
	config: NodeConfig,
	store: Store,
	live: Live,
	directory: Directory,
	keepAlive: (work: Promise<void>) => void = () => {},
	scheduleDelivery: () => void = () => {},
	quota: QuotaController | null = null,
): App {
	store.onCommit(commit => live.publish(commit));
	const defer = (work: () => Promise<void>) => {
		keepAlive(work().catch(error => void reportError(error)));
	};
	ensureSettings(store);
	return { config, ownerId: store.ownerId, db: store.db, store, live, directory, defer, scheduleDelivery, quota };
}

/** Settings exist for the owner from the node's first start; clients only ever patch them. Through the engine, so the row syncs. */
export function ensureSettings({ db, space, ownerId }: Store): void {
	if (db.select({ id: settings.id }).from(settings).where(eq(settings.id, ownerId)).get()) return;
	space.change(server => server.put('settings', ownerId, { user_id: ownerId }));
}

/** The name a human signed their latest request with, kept for whoever the node names later. Written only when it changed. */
const remembered = new WeakMap<Db, Map<string, string>>();
export function rememberCaller({ db }: App, caller: Pick<Person, 'id' | 'name'>): void {
	let names = remembered.get(db);
	if (!names) remembered.set(db, (names = new Map()));
	if (names.get(caller.id) === caller.name) return;
	rememberHuman(db, caller);
	names.set(caller.id, caller.name);
}

/** Behind Vite's dev proxy only the browser's `Origin` names the app's port; a bot's request has none. */
export const originOf = (request: Request) => request.headers.get('origin') ?? new URL(request.url).origin;
