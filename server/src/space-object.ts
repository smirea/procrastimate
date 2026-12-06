import type { DurableObjectState } from '@cloudflare/workers-types';
import { DurableObject } from 'cloudflare:workers';
import { drizzle } from 'drizzle-orm/durable-sqlite';
import { durableDriver } from 'sync-engine/cloudflare';
import { handle } from './api';
import { createApp, type App, type Directory } from './app';
import { NODE_HEADER } from './caller';
import { config, hostedNodeConfig, ownNodeConfig, type Env, type NodeConfig } from './config';
import {
	backupDatabase,
	bucketFiles,
	deletePrefix,
	emptyTables,
	MANIFEST,
	nodeBackup,
	restoreBackup,
	type ProgressStore,
	type RestoreProgress,
} from './db/backup';
import type { Db } from './db/sqlite';
import { openStore, type Database, type Store } from './db/store';
import { authorizeImages, sweepImages } from './images';
import { importLegacy, type LegacyPage, type LegacySource } from './import-legacy';
import { headMessage, liveProtocol, protocolHeaders, type Live } from './live';
import { nextBackupAt, nextWake, type BackupState } from './node-schedule';
import { deliverDue, pushSender } from './push';
import { dbRambleData } from './ramble';
import { reportError } from './sentry';
import { centralFetch, SPACE_INTERNAL } from './stubs';
import { generateVapidKeys, VAPID_SUBJECT, type Vapid } from './web-push';
import { deliverWebhooks, fetchWebhook } from './webhooks';

/** The object's own storage keys: whose node it is, a restore under way, the last backup, and a node's own push keys. */
const OWNER = 'owner';
const RESTORING = 'restoring';
const BACKUP = 'backup';
const VAPID = 'vapid';

/**
 * A node: one user's space in one object's SQLite storage, with the node's whole API on top. The account service's
 * Worker holds one per user it hosts, and a Worker on a user's own Cloudflare account holds theirs: the same class
 * either way. It runs one request at a time, so the engine's hooks and the routes' reads and writes need no locks.
 * Sync sockets hibernate, and `ping` is answered without waking the object. What it owes nobody in particular, due
 * pushes, webhooks, and its daily backup, it does on its own alarm (`node-schedule.ts`).
 *
 * An object is not told the name it was made from, so its host says whose node it is on every request, and the
 * first one is kept: the alarm has no request to read it from.
 */
export class SpaceObject extends DurableObject<Env> {
	private readonly database: Database;
	private readonly live: Live;
	private app: Promise<App> | undefined;

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx as never, env);
		const storage = ctx.storage;
		this.database = { db: drizzle(storage as never) as unknown as Db, driver: durableDriver(storage) };
		ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
		this.live = {
			accept: request => {
				const { 0: client, 1: server } = new WebSocketPair();
				ctx.acceptWebSocket(server as never);
				return new Response(null, {
					status: 101,
					webSocket: client,
					headers: protocolHeaders(liveProtocol(request)),
				} as ResponseInit);
			},
			publish: head => {
				for (const socket of ctx.getWebSockets()) {
					try {
						socket.send(headMessage(head));
					} catch {
						// A socket mid-close throws on send, and it has no one left to nudge.
					}
				}
			},
		};
	}

	override async fetch(request: Request): Promise<Response> {
		const url = new URL(request.url);
		const owner = request.headers.get(NODE_HEADER) ?? url.searchParams.get('user');
		if (!owner) return Response.json({ error: 'No node named' }, { status: 400 });
		if (url.pathname === SPACE_INTERNAL.wipe) {
			// Its owner moved to a node of their own and asked for this copy to go. The object starts over if asked again.
			await this.ctx.blockConcurrencyWhile(async () => {
				for (const socket of this.ctx.getWebSockets()) socket.close(1001, 'moved');
				await this.ctx.storage.deleteAlarm();
				await this.ctx.storage.deleteAll();
				this.app = undefined;
			});
			return Response.json(null);
		}
		const kv = this.ctx.storage.kv;
		const kept = kv.get<string>(OWNER);
		if (kept === undefined) kv.put(OWNER, owner);
		else if (kept !== owner) return Response.json({ error: 'This node is someone else’s' }, { status: 403 });
		const app = await this.open(owner);
		const response = await this.route(request, app);
		await this.schedule(app);
		return response;
	}

	private async route(request: Request, app: App): Promise<Response> {
		const url = new URL(request.url);
		if (!url.pathname.startsWith('/internal/')) return handle(request, app);
		const ramble = dbRambleData(app.db);
		switch (url.pathname) {
			case SPACE_INTERNAL.images: {
				const grant = await authorizeImages(request, app);
				return grant instanceof Response ? grant : Response.json(grant);
			}
			case SPACE_INTERNAL.rambleZone:
				return Response.json(await ramble.zone(app.ownerId));
			case SPACE_INTERNAL.rambleKeyterms:
				return Response.json(await ramble.keyterms(app.ownerId));
			case SPACE_INTERNAL.rambleStored:
				return Response.json(await ramble.usage(app.ownerId).stored(url.searchParams.get('day') ?? ''));
			case SPACE_INTERNAL.rambleAdd:
				await ramble.usage(app.ownerId).add(url.searchParams.get('day') ?? '', Number(url.searchParams.get('seconds')));
				return Response.json(null);
		}
		return Response.json({ error: 'Not found' }, { status: 404 });
	}

	private open(owner: string): Promise<App> {
		return (this.app ??= this.ctx.blockConcurrencyWhile(async () => {
			const store = openStore(this.database, owner);
			await this.restorePending(store);
			await importLegacy(store, this.legacy(owner), Date.now());
			const config = await this.config();
			return createApp(config, store, this.live, this.directory(config), work => this.ctx.waitUntil(work));
		}));
	}

	/** A node beside the account service takes its bindings; one on its owner's account has its own few. */
	private async config(): Promise<NodeConfig> {
		if (this.env.CENTRAL) return hostedNodeConfig(config(this.env), this.env.ATTACHMENTS !== undefined);
		const kv = this.ctx.storage.kv;
		let keys = kv.get<Pick<Vapid, 'publicKey' | 'privateKey'>>(VAPID);
		if (!keys) kv.put(VAPID, (keys = await generateVapidKeys()));
		return ownNodeConfig(this.env, { ...keys, subject: VAPID_SUBJECT });
	}

	private directory({ issuer }: NodeConfig): Directory {
		const answer = async (pending: Promise<Response>) => {
			const response = await pending;
			return response.ok ? ((await response.json()) as { id: string; name: string } | null) : null;
		};
		const owner = this.ctx.storage.kv.get<string>(OWNER) ?? '';
		if (!issuer) {
			return {
				person: id => answer(centralFetch(this.env, 'person', { user: id })),
				shared: async grantees => {
					const init = { method: 'POST', body: JSON.stringify(grantees) };
					const response = await centralFetch(this.env, 'grantees', { user: owner }, init);
					if (!response.ok) throw new Error(`The account service answered ${response.status} for the share list`);
				},
			};
		}
		const ask = (path: string, init?: RequestInit) =>
			fetch(`${issuer}${path}`, { ...init, signal: AbortSignal.timeout(10_000) });
		return {
			person: id => answer(ask(`/api/directory/person?id=${encodeURIComponent(id)}`)).catch(() => null),
			// The service reads the list back from this node rather than trusting whoever calls it.
			shared: async () => {
				const response = await ask('/api/directory/refresh', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ owner }),
				});
				if (!response.ok) throw new Error(`The account service answered ${response.status} for the share list`);
			},
		};
	}

	/** Only a node beside the account service can hold rows from before nodes: they are in that service's database. */
	private legacy(owner: string): LegacySource {
		if (!this.env.CENTRAL) return async () => null;
		return async (table, after) => {
			const response = await centralFetch(this.env, 'legacy', { user: owner, table, after });
			if (!response.ok) throw new Error(`The account service answered ${response.status} for ${table}`);
			return (await response.json()) as LegacyPage | null;
		};
	}

	/**
	 * A backup of this node waiting at its restore prefix in the backups bucket is loaded into a database that holds
	 * no task yet, before any request runs, then deleted, so it loads once. Its progress lives in the object's own
	 * storage, committed with each part, so a restore longer than one start allows resumes on the next start.
	 */
	private async restorePending({ db, ownerId }: Store): Promise<void> {
		const bucket = this.env.BACKUPS;
		if (!bucket) return;
		const target = nodeBackup(ownerId);
		const kv = this.ctx.storage.kv;
		const progress: ProgressStore = {
			load: () => kv.get<RestoreProgress>(RESTORING),
			save: next => (next ? kv.put(RESTORING, next) : void kv.delete(RESTORING)),
		};
		const resuming = progress.load() !== undefined;
		if (!resuming && target.occupied(db)) return;
		if (!(await bucket.head(`${target.restore}${MANIFEST}`))) {
			if (resuming) emptyTables(db, target);
			progress.save(undefined);
			return;
		}
		const counts = await restoreBackup(db, bucketFiles(bucket, target.restore), Date.now(), target, progress);
		// Done before the staged files go: a reset mid-cleanup must find a finished restore, not a half-filled one.
		progress.save(undefined);
		await deletePrefix(bucket, target.restore);
		console.log(`Restored ${target.restore}: ${JSON.stringify(counts)}`);
	}

	private backupState(): BackupState | null {
		if (!this.env.BACKUPS) return null;
		const kv = this.ctx.storage.kv;
		let state = kv.get<BackupState>(BACKUP);
		// A new node's first backup waits for the next 09:00, and for a first write.
		if (!state) kv.put(BACKUP, (state = { at: Date.now(), head: 0 }));
		return state;
	}

	/** Sets the alarm for the node's next unprompted work, or clears it when there is none. */
	private async schedule(app: App): Promise<void> {
		const wake = nextWake(app.db, Date.now(), app.store.space.head(), this.backupState());
		const set = await this.ctx.storage.getAlarm();
		if (wake === null) {
			if (set !== null) await this.ctx.storage.deleteAlarm();
		} else if (set !== wake) await this.ctx.storage.setAlarm(wake);
	}

	/** The due pushes and webhooks go out, and once a day past 09:00 UTC the node is dumped to R2 and its orphaned attachment bytes swept. */
	async alarm(): Promise<void> {
		const owner = this.ctx.storage.kv.get<string>(OWNER);
		if (!owner) return;
		const app = await this.open(owner);
		const now = Date.now();
		const before = app.store.space.head();
		try {
			await Promise.all([
				deliverDue(app.db, now, pushSender(app.config.vapid)),
				deliverWebhooks(app.db, now, fetchWebhook),
			]);
			await this.backup(app, now);
		} catch (error) {
			reportError(error);
		}
		const head = app.store.space.head();
		if (head > before) app.live.publish(head);
		await this.schedule(app);
	}

	private async backup(app: App, now: number): Promise<void> {
		const bucket = this.env.BACKUPS;
		const state = this.backupState();
		const head = app.store.space.head();
		if (!bucket || !state || state.head === head || now < nextBackupAt(state.at)) return;
		// The backup reads the database a page at a time with R2 writes in between, so nothing else may run meanwhile.
		await this.ctx.blockConcurrencyWhile(() => backupDatabase(app.db, bucket, new Date(now), nodeBackup(app.ownerId)));
		this.ctx.storage.kv.put(BACKUP, { at: now, head } satisfies BackupState);
		if (this.env.ATTACHMENTS) await sweepImages(app.db, this.env.ATTACHMENTS, app.ownerId, now);
	}

	webSocketMessage(): void {}

	webSocketClose(socket: WebSocket, code: number): void {
		try {
			socket.close(code, 'closing');
		} catch {
			// Already closed.
		}
	}
}
