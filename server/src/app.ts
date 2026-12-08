import type { QuotaController } from 'sync-engine/cloudflare';
import { createAuth, type Auth } from './better-auth';
import type { Config } from './config';
import type { Store } from './db/store';
import type { Db } from './db/sqlite';
import type { Live } from './live';
import { reportError } from './sentry';

/**
 * Everything a request handler needs, built once per process by the Bun dev server and once per object by the `App`
 * Durable Object. Routes read `app`, never the raw bindings. `live` holds the sync sockets.
 */
export type App = {
	config: Config;
	db: Db;
	store: Store;
	auth: Auth;
	live: Live;
	/** Runs `work` after the response, such as naming a feedback task. Committed writes publish through `store.onCommit`. */
	defer: (work: () => Promise<void>) => void;
	/** Reconciles the Durable Object's delivery alarm after push or webhook state changes; no-op on Bun. */
	scheduleDelivery: () => void;
	/** The Durable Object's daily quota meter; null on Bun, which meters nothing. */
	quota: QuotaController | null;
};

export async function createApp(
	settings: Config,
	store: Store,
	live: Live,
	keepAlive: (work: Promise<void>) => void = () => {},
	scheduleDelivery: () => void = () => {},
	quota: QuotaController | null = null,
): Promise<App> {
	store.onCommit(commit => live.publish(commit));
	const defer = (work: () => Promise<void>) => {
		keepAlive(work().catch(error => void reportError(error)));
	};
	return {
		config: settings,
		db: store.db,
		store,
		auth: await createAuth(settings, store),
		live,
		defer,
		scheduleDelivery,
		quota,
	};
}

/** Behind Vite's dev proxy only the browser's `Origin` names the app's port; a bot's request has none. */
export const originOf = (request: Request) => request.headers.get('origin') ?? new URL(request.url).origin;
