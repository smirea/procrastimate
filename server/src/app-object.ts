import type { DurableObjectState } from '@cloudflare/workers-types';
import { DurableObject } from 'cloudflare:workers';
import { drizzle } from 'drizzle-orm/durable-sqlite';
import { durableDriver } from 'sync-engine/cloudflare';
import { handle } from './api';
import { readActor } from './actor';
import { INTERNAL } from './app-stub';
import { createApp, type App } from './app';
import { config, type Env } from './config';
import { cronNamed, type CronName } from './crons';
import { user } from './db/auth-schema';
import {
	backupDatabase,
	bucketFiles,
	deletePrefix,
	emptyServerTables,
	MANIFEST,
	RESTORE_PREFIX,
	restoreBackup,
	type ProgressStore,
	type RestoreProgress,
} from './db/backup';
import type { Db } from './db/sqlite';
import { openStore } from './db/store';
import { authorizeImages, sweepImages } from './images';
import { headMessage, liveProtocol, protocolHeaders, type Live } from './live';
import { deliverDue, pushSender } from './push';
import { dbRambleData } from './ramble';
import { deliverWebhooks, fetchWebhook } from './webhooks';

/**
 * The one object that holds the database: every user's synced rows, the server's tables, and Better Auth's, in its
 * SQLite storage, with the whole API on top. It runs one request at a time, so the engine's hooks and the routes'
 * reads and writes need no locks. Sync sockets hibernate, and `ping` is answered without waking the object.
 */
/** The object's own storage key for a restore under way and how far it got. */
const RESTORING = 'restoring';

export class AppObject extends DurableObject<Env> {
	private readonly app: Promise<App>;
	private readonly db: Db;

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx as never, env);
		const storage = ctx.storage;
		this.db = drizzle(storage as never) as unknown as Db;
		const store = openStore(this.db, durableDriver(storage));
		void ctx.blockConcurrencyWhile(() => this.restorePending());
		ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
		const live: Live = {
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
		this.app = createApp(config(env), store, live, work => ctx.waitUntil(work));
	}

	override async fetch(request: Request): Promise<Response> {
		const app = await this.app;
		const url = new URL(request.url);
		if (!url.pathname.startsWith('/internal/')) return handle(request, app);
		const ramble = dbRambleData(this.db);
		const user = url.searchParams.get('user') ?? '';
		switch (url.pathname) {
			case INTERNAL.actor:
				return Response.json(await readActor(request, app));
			case INTERNAL.images: {
				const grant = await authorizeImages(request, app);
				return grant instanceof Response ? grant : Response.json(grant);
			}
			case INTERNAL.cron:
				return Response.json(
					await this.crons[cronNamed(url.searchParams.get('cron') ?? '')](app, Number(url.searchParams.get('at'))),
				);
			case INTERNAL.rambleZone:
				return Response.json(await ramble.zone(user));
			case INTERNAL.rambleKeyterms:
				return Response.json(await ramble.keyterms(user));
			case INTERNAL.rambleStored:
				return Response.json(await ramble.usage(user).stored(url.searchParams.get('day') ?? ''));
			case INTERNAL.rambleAdd:
				await ramble.usage(user).add(url.searchParams.get('day') ?? '', Number(url.searchParams.get('seconds')));
				return Response.json(null);
		}
		return Response.json({ error: 'Not found' }, { status: 404 });
	}

	/**
	 * A backup waiting at `RESTORE_PREFIX` in the backups bucket is loaded into a database that holds no user yet,
	 * before any request runs, then deleted, so it loads once. This is how production's data arrived from Postgres, and
	 * how a backup comes back into a new object. Its progress lives in the object's own storage, committed with each
	 * part, so a restore longer than one start allows (a reset at `blockConcurrencyWhile`'s 30 seconds) resumes on the
	 * next start instead of starting over. Progress with no backup left to finish empties the half-filled tables.
	 */
	private async restorePending(): Promise<void> {
		const bucket = this.env.BACKUPS;
		if (!bucket) return;
		const kv = this.ctx.storage.kv;
		const progress: ProgressStore = {
			load: () => kv.get<RestoreProgress>(RESTORING),
			save: next => (next ? kv.put(RESTORING, next) : void kv.delete(RESTORING)),
		};
		const resuming = progress.load() !== undefined;
		if (!resuming && this.db.select({ id: user.id }).from(user).limit(1).get()) return;
		if (!(await bucket.head(`${RESTORE_PREFIX}${MANIFEST}`))) {
			if (resuming) emptyServerTables(this.db);
			progress.save(undefined);
			return;
		}
		const counts = await restoreBackup(this.db, bucketFiles(bucket, RESTORE_PREFIX), Date.now(), progress);
		// Done before the staged files go: a reset mid-cleanup must find a finished restore, not a half-filled one.
		progress.save(undefined);
		await deletePrefix(bucket, RESTORE_PREFIX);
		console.log(`Restored ${RESTORE_PREFIX}: ${JSON.stringify(counts)}`);
	}

	/** Every minute the due pushes and webhooks go out; at 09:00 UTC the database is dumped to R2 and orphaned attachment bytes swept. */
	private readonly crons: Record<CronName, (app: App, at: number) => Promise<string>> = {
		delivery: async (app, at) => {
			const [sent, hooks] = await Promise.all([
				deliverDue(app.db, at, pushSender(app.config.vapid)),
				deliverWebhooks(app.db, at, fetchWebhook),
			]);
			return [sent && `Delivered ${sent} push notifications`, hooks && `Delivered ${hooks} webhooks`]
				.filter(Boolean)
				.join('; ');
		},
		backup: async (app, at) => {
			if (!this.env.BACKUPS) throw new Error('The BACKUPS R2 binding is missing');
			if (!this.env.ATTACHMENTS) throw new Error('The ATTACHMENTS R2 binding is missing');
			const bucket = this.env.BACKUPS;
			// The backup reads the database a page at a time with R2 writes in between, so nothing else may run meanwhile.
			const backup = await this.ctx.blockConcurrencyWhile(() => backupDatabase(app.db, bucket, new Date(at)));
			await sweepImages(app.db, this.env.ATTACHMENTS, at);
			const rows = Object.values(backup.rows).reduce((sum, count) => sum + count, 0);
			return `Backed up ${rows} rows to ${backup.prefix} in ${backup.parts} parts`;
		},
	};

	webSocketMessage(): void {}

	webSocketClose(socket: WebSocket, code: number): void {
		try {
			socket.close(code, 'closing');
		} catch {
			// Already closed.
		}
	}
}
