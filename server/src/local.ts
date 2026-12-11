import type { R2Bucket } from '@cloudflare/workers-types';
import type { QuotaController } from 'sync-engine/cloudflare';
import type { Actor } from '../../shared/auth';
import { handle } from './api';
import { createApp, type App } from './app';
import { withCaller } from './caller';
import { createCentral, sessionActor, type Central } from './central';
import { handleCentral } from './central-api';
import { HOSTED_NODE_PATH, humanById, nodeOf, setGrantees } from './central-directory';
import { hostedNodeConfig, type Config } from './config';
import type { Database, Store } from './db/store';
import { openCentral } from './db/store';
import { deletePrefix } from './db/backup';
import { errorResponse } from './errors';
import { isImageRoute } from './image-bytes';
import { localImages } from './images';
import { importLegacy, legacyPage } from './import-legacy';
import type { Live } from './live';
import { callerFor, isRambleSocket, nodeRamble, nodeRequest } from './node-host';
import { tokenVerifier } from './node-token';
import type { RambleRoute } from './ramble';

/**
 * The account service and the nodes it hosts in one process, as the Bun server and the tests run them: the same
 * handlers the Worker's Durable Objects serve, each node over its own database, opened the first time it is asked for.
 */
export type LocalOptions = {
	config: Config;
	central: Database;
	/** A node's database, made when it does not exist. */
	openNode(owner: string): Store;
	/** A node's sync sockets. */
	live(owner: string, store: Store): Live;
	/** Attachment bytes, for every node. Null turns attachments off. */
	bucket: R2Bucket | null;
	/** Ramble's socket for a node, where the host can hold one. */
	ramble?(app: App): RambleRoute;
	/** Deletes a node's database, when its owner moved away and asked for the copy to go. */
	forgetNode?(owner: string): void | Promise<void>;
	/** Reaches nodes that are not hosted here. */
	fetch?: typeof fetch;
	keepAlive?(work: Promise<void>): void;
	/** Optional quota meter override, for tests of the quota reset route. */
	quota?: QuotaController;
};

export type Local = {
	central: Central;
	/** The node of a user this service hosts, started on first use. */
	node(owner: string): Promise<App>;
	fetch(request: Request): Promise<Response>;
};

export async function createLocal(options: LocalOptions): Promise<Local> {
	const { config, bucket } = options;
	const database = openCentral(options.central);
	const nodes = new Map<string, Promise<App>>();
	const routes = new WeakMap<App, RambleRoute>();

	const open = async (owner: string): Promise<App> => {
		const store = options.openNode(owner);
		await importLegacy(store, async (table, after) => legacyPage(database.driver, owner, table, after), Date.now());
		const directory = {
			person: async (id: string) => humanById(database.db, id),
			shared: async (grantees: readonly string[]) => setGrantees(database.db, owner, grantees),
		};
		return createApp(
			hostedNodeConfig(config, bucket !== null),
			store,
			options.live(owner, store),
			directory,
			options.keepAlive,
		);
	};
	const node = (owner: string) => {
		let started = nodes.get(owner);
		if (!started) nodes.set(owner, (started = open(owner)));
		return started;
	};

	const serve = async (
		owner: string,
		request: Request,
		caller: Actor | null,
		expiresAt: number | null = null,
	): Promise<Response> => {
		const app = await node(owner);
		const signed = withCaller(request, caller, {}, expiresAt);
		if (isImageRoute(signed)) {
			return bucket ? localImages(signed, app, bucket) : errorResponse('NOT_FOUND', 'This node stores no attachments');
		}
		if (isRambleSocket(signed)) {
			if (!options.ramble) return errorResponse('NOT_IMPLEMENTED', 'No sockets here');
			let route = routes.get(app);
			if (!route) routes.set(app, (route = options.ramble(app)));
			return nodeRamble(signed, app, route);
		}
		return handle(signed, app);
	};

	const forget = async (owner: string) => {
		nodes.delete(owner);
		await options.forgetNode?.(owner);
		if (bucket) await deletePrefix(bucket, `${owner}/`);
	};
	const central = await createCentral(config, database, { fetch: serve, forget }, options.fetch, options.quota ?? null);
	const verify = tokenVerifier(async () => (await central.signing()).jwks, null);

	return {
		central,
		node,
		async fetch(request) {
			const direct = HOSTED_NODE_PATH.exec(new URL(request.url).pathname);
			if (!direct) return handleCentral(request, central);
			const [, owner, path] = direct as unknown as [string, string, string];
			const row = nodeOf(central.db, owner);
			if (!row || row.url !== null) return errorResponse('NOT_FOUND', 'No such space');
			const asked = nodeRequest(request, path);
			const verified = await callerFor(asked, owner, verify, authed => sessionActor(authed, central));
			return serve(owner, asked, verified?.actor ?? null, verified?.expiresAt ?? null);
		},
	};
}
