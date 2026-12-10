import { AsyncLocalStorage } from 'node:async_hooks';
import type { DurableObjectState } from '@cloudflare/workers-types';
import { DurableObject } from 'cloudflare:workers';
import { drizzle } from 'drizzle-orm/durable-sqlite';
import {
	compressed,
	durableDriver,
	meteredStorage,
	QUOTA_RESET_PATH as INTERNAL_QUOTA_RESET_PATH,
	QUOTA_TRIP_PATH,
	QUOTA_TRIPPED_HEADER,
	quotaTrippedResponse,
	type QuotaController,
} from 'sync-engine/cloudflare';
import { isQuotaExceededError } from 'sync-engine/core';
import { QUOTA_RESET_PATH } from '../../shared/api/contract';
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
import { openStore, type Store } from './db/store';
import { deliveryHorizon, nextDeliveryAt } from './delivery';
import { authorizeImages, sweepImages } from './images';
import {
	CLOSED,
	greeting,
	kept,
	liveProtocol,
	protocolHeaders,
	readerOf,
	sender,
	SESSION_ENDED,
	UNKNOWN_READER,
	type Live,
	type Reader,
} from './live';
import { deliverDue, pushSender } from './push';
import { dbRambleData } from './ramble';
import { reportError } from './sentry';
import { deliverWebhooks, fetchWebhook } from './webhooks';

/**
 * The one object that holds the database: every user's synced rows, the server's tables, and Better Auth's, in its
 * SQLite storage, with the whole API on top. It runs one request at a time, so the engine's hooks and the routes'
 * reads and writes need no locks. Sync sockets hibernate, and `ping` is answered without waking the object.
 */
/** The object's own storage key for a restore under way and how far it got. */
const RESTORING = 'restoring';
const QUOTA_RESET_ALARM_DELAY_MS = 60_000;
/** Set for the owner's quota reset alone, so it can read the session that proves who asks while the breaker is tripped. */
const exemption = new AsyncLocalStorage<true>();

function equalSecret(a: string, b: string): boolean {
	const encoder = new TextEncoder();
	const ab = encoder.encode(a);
	const bb = encoder.encode(b);
	let diff = ab.length ^ bb.length;
	const length = Math.max(ab.length, bb.length);
	for (let index = 0; index < length; index++) {
		diff |= (ab[index] ?? 0) ^ (bb[index] ?? 0);
	}
	return diff === 0;
}

export class AppObject extends DurableObject<Env> {
	private readonly app: Promise<App>;
	private readonly db: Db;
	private readonly store: Store;
	private readonly quota: QuotaController;
	private ready = false;
	private migrated = false;
	private alarmChain: Promise<void> = Promise.resolve();

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx as never, env);
		const parsed = config(env);
		const metered = meteredStorage(ctx.storage, {
			project: 'procrastimate',
			webhook: parsed.quotaWebhook ?? undefined,
			tripSecret: parsed.quotaTripSecret ?? undefined,
			isExempt: () => exemption.getStore() === true,
			waitUntil: work => ctx.waitUntil(work),
		});
		this.quota = metered.quota;
		this.db = drizzle(metered.storage as never) as unknown as Db;
		// oxlint-disable-next-line sync-engine/no-unmetered-driver -- storage is metered above
		const driver = durableDriver(metered.storage);
		let migrationRan = false;
		this.store = openStore(this.db, driver, {
			migrate: false,
			onDeliveryChange: () => this.enqueueAlarmReconcile(),
			onMigrated: () => {
				migrationRan = true;
			},
		});
		void ctx.blockConcurrencyWhile(async () => {
			try {
				this.migrate();
				const restored = await this.restorePending();
				this.ready = true;
				if (migrationRan || restored) await this.reconcileDeliveryAlarm();
			} catch (error) {
				if (!isQuotaExceededError(error)) throw error;
				await this.armPostResetAlarm();
			}
		});
		ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
		const live: Live = {
			accept: (request, opened) => {
				const { 0: client, 1: server } = new WebSocketPair();
				const reader = readerOf(request, opened);
				ctx.acceptWebSocket(server as never);
				// What the socket's reader said when it connected, which outlives hibernation with the socket.
				server.serializeAttachment(kept(reader));
				server.send(greeting(this.store, reader));
				return new Response(null, {
					status: 101,
					webSocket: client,
					headers: protocolHeaders(liveProtocol(request)),
				} as ResponseInit);
			},
			publish: commit => {
				const messageFor = sender(this.store, commit);
				for (const socket of ctx.getWebSockets()) {
					try {
						// A socket with nothing kept is told the head, and pulls.
						const reader = (socket.deserializeAttachment() as Reader | null) ?? UNKNOWN_READER;
						const message = messageFor(reader);
						if (message === CLOSED) socket.close(SESSION_ENDED.code, SESSION_ENDED.reason);
						else if (message !== null) socket.send(message);
					} catch (error) {
						// A socket mid-close throws on send, and it has no one left to tell. A quota trip is the request's.
						if (isQuotaExceededError(error)) throw error;
					}
				}
			},
		};
		this.app = createApp(
			parsed,
			this.store,
			live,
			work => ctx.waitUntil(work),
			() => this.enqueueAlarmReconcile(),
			this.quota,
		);
	}

	/** The route checks who asks. A reset wakes the alarm now, for a backup or deliveries the trip held back. */
	private resetQuota(request: Request): Promise<Response> {
		return exemption.run(true, async () => {
			await this.ensureReady();
			const response = await handle(request, await this.app);
			if (response.ok) await this.ctx.storage.setAlarm(Date.now());
			return response;
		});
	}

	/** A migration the breaker stopped partway would roll back and run again on every wake (`quota.exempt`). */
	private migrate() {
		this.quota.exempt(() => this.store.space.migrate());
		this.migrated = true;
	}

	private async ensureReady(): Promise<void> {
		if (this.ready) return;
		await this.ctx.blockConcurrencyWhile(async () => {
			if (this.ready) return;
			if (!this.migrated) this.migrate();
			const restored = await this.restorePending();
			this.ready = true;
			if (restored) await this.reconcileDeliveryAlarm();
		});
	}

	private async armPostResetAlarm(): Promise<void> {
		await this.ctx.storage.setAlarm(this.quota.nextResetAt() + QUOTA_RESET_ALARM_DELAY_MS);
	}

	private enqueueAlarmReconcile(): void {
		const task = this.alarmChain.then(() => this.reconcileDeliveryAlarm());
		this.alarmChain = task.catch(() => {});
		this.ctx.waitUntil(task.catch(error => void reportError(error)));
	}

	private async reconcileDeliveryAlarm(): Promise<void> {
		try {
			if (this.quota.isTripped()) {
				await this.armPostResetAlarm();
				return;
			}
			const nextAt = nextDeliveryAt(this.db);
			if (nextAt !== null) {
				await this.ctx.storage.setAlarm(Math.max(Date.now(), nextAt));
				return;
			}
			const existing = await this.ctx.storage.getAlarm();
			if (existing !== null) await this.ctx.storage.deleteAlarm();
		} catch (error) {
			if (isQuotaExceededError(error)) {
				await this.armPostResetAlarm();
				return;
			}
			throw error;
		}
	}

	private async handleHealth(request: Request): Promise<Response> {
		const secret = config(this.env).quotaTripSecret;
		if (!secret) return Response.json({ error: 'Health secret not configured' }, { status: 503 });
		const auth = request.headers.get('authorization') ?? '';
		const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
		if (!token || !equalSecret(token, secret)) {
			return Response.json({ error: 'Unauthorized' }, { status: 401 });
		}
		const now = Date.now();
		const armedAlarmAt = await this.ctx.storage.getAlarm();
		if (this.quota.isTripped()) {
			return Response.json(
				{ ok: true, tripped: true, oldestDuePushAt: null, oldestDueWebhookAt: null, armedAlarmAt, now },
				{ headers: { 'cache-control': 'no-store' } },
			);
		}
		try {
			await this.ensureReady();
			const { oldestDuePushAt, oldestDueWebhookAt } = deliveryHorizon(this.db);
			return Response.json(
				{ ok: true, tripped: false, oldestDuePushAt, oldestDueWebhookAt, armedAlarmAt, now },
				{ headers: { 'cache-control': 'no-store' } },
			);
		} catch (error) {
			if (isQuotaExceededError(error)) {
				return Response.json(
					{ ok: true, tripped: true, oldestDuePushAt: null, oldestDueWebhookAt: null, armedAlarmAt, now },
					{ headers: { 'cache-control': 'no-store' } },
				);
			}
			throw error;
		}
	}

	override async fetch(request: Request): Promise<Response> {
		const url = new URL(request.url);
		if (request.method === 'POST' && url.pathname === QUOTA_TRIP_PATH) {
			const response = await this.quota.handleQuotaTrip(request);
			if (response.ok) await this.armPostResetAlarm();
			return response;
		}
		if (request.method === 'POST' && url.pathname === INTERNAL_QUOTA_RESET_PATH) {
			const response = await this.quota.handleQuotaReset(request);
			if (response.ok) await this.ctx.storage.setAlarm(Date.now());
			return response;
		}
		if (request.method === 'GET' && url.pathname === INTERNAL.health) {
			return this.handleHealth(request);
		}
		if (request.method === 'POST' && url.pathname === QUOTA_RESET_PATH) {
			return this.resetQuota(request);
		}
		try {
			this.quota.assertAdmitted();
			await this.ensureReady();
			const app = await this.app;
			let response: Response;
			if (!url.pathname.startsWith('/internal/')) {
				// Brotli here beats what the edge would do to the same JSON by about a quarter, for the object's own CPU.
				response = await compressed(request, await handle(request, app));
			} else {
				response = await this.handleInternal(request, url, app);
			}
			// Convert any framework-swallowed 5xx (such as Better Auth catching a SQLite error) when quota tripped mid-request.
			if (response.status >= 500 && !response.headers.has(QUOTA_TRIPPED_HEADER)) {
				this.quota.assertAdmitted();
			}
			return response;
		} catch (error) {
			if (isQuotaExceededError(error)) {
				if (url.pathname === INTERNAL.cron && url.searchParams.get('cron') === '0 9 * * *') {
					this.quota.markSkippedBackup();
				}
				await this.armPostResetAlarm();
				return quotaTrippedResponse(error);
			}
			throw error;
		}
	}

	private async handleInternal(request: Request, url: URL, app: App): Promise<Response> {
		const ramble = dbRambleData(this.db);
		const userId = url.searchParams.get('user') ?? '';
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
				return Response.json(await ramble.zone(userId));
			case INTERNAL.rambleKeyterms:
				return Response.json(await ramble.keyterms(userId));
			case INTERNAL.rambleStored:
				return Response.json(await ramble.usage(userId).stored(url.searchParams.get('day') ?? ''));
			case INTERNAL.rambleAdd:
				await ramble.usage(userId).add(url.searchParams.get('day') ?? '', Number(url.searchParams.get('seconds')));
				return Response.json(null);
		}
		return Response.json({ error: 'Not found' }, { status: 404 });
	}

	/**
	 * Runs due Web Push and webhook deliveries (and any daily backup deferred across a tripped UTC day), then schedules
	 * the next exact delivery wake — staying completely idle when nothing is due.
	 */
	async alarm(): Promise<void> {
		if (this.quota.isTripped()) {
			await this.armPostResetAlarm();
			return;
		}
		try {
			await this.ensureReady();
			const app = await this.app;
			const now = Date.now();
			const skippedBackup = this.quota.consumeSkippedBackup();
			if (skippedBackup) {
				try {
					const summary = await this.runBackup(app, now);
					console.log(`Deferred backup (${skippedBackup}): ${summary}`);
				} catch (error) {
					if (isQuotaExceededError(error)) {
						this.quota.markSkippedBackup();
						await this.armPostResetAlarm();
						return;
					}
					throw error;
				}
			}
			const [sent, hooks] = await Promise.all([
				deliverDue(app.db, now, pushSender(app.config.vapid)),
				deliverWebhooks(app.db, now, fetchWebhook),
			]);
			const said = [sent && `Delivered ${sent} push notifications`, hooks && `Delivered ${hooks} webhooks`]
				.filter(Boolean)
				.join('; ');
			if (said) console.log(said);
		} catch (error) {
			if (isQuotaExceededError(error)) {
				await this.armPostResetAlarm();
				return;
			}
			throw error;
		}
		await this.reconcileDeliveryAlarm();
	}

	/**
	 * A backup waiting at `RESTORE_PREFIX` in the backups bucket is loaded into a database that holds no user yet,
	 * before any request runs, then deleted, so it loads once. This is how production's data arrived from Postgres, and
	 * how a backup comes back into a new object. Its progress lives in the object's own storage, committed with each
	 * part, so a restore longer than one start allows (a reset at `blockConcurrencyWhile`'s 30 seconds) resumes on the
	 * next start instead of starting over. Progress with no backup left to finish empties the half-filled tables.
	 */
	private async restorePending(): Promise<boolean> {
		const bucket = this.env.BACKUPS;
		if (!bucket) return false;
		const kv = this.ctx.storage.kv;
		const progress: ProgressStore = {
			load: () => kv.get<RestoreProgress>(RESTORING),
			save: next => (next ? kv.put(RESTORING, next) : void kv.delete(RESTORING)),
		};
		const resuming = progress.load() !== undefined;
		if (!resuming && this.db.select({ id: user.id }).from(user).limit(1).get()) return false;
		if (!(await bucket.head(`${RESTORE_PREFIX}${MANIFEST}`))) {
			if (resuming) emptyServerTables(this.db);
			progress.save(undefined);
			return false;
		}
		const counts = await restoreBackup(this.db, bucketFiles(bucket, RESTORE_PREFIX), Date.now(), progress);
		// Done before the staged files go: a reset mid-cleanup must find a finished restore, not a half-filled one.
		progress.save(undefined);
		await deletePrefix(bucket, RESTORE_PREFIX);
		console.log(`Restored ${RESTORE_PREFIX}: ${JSON.stringify(counts)}`);
		return true;
	}

	private async runBackup(app: App, at: number): Promise<string> {
		if (!this.env.BACKUPS) throw new Error('The BACKUPS R2 binding is missing');
		if (!this.env.ATTACHMENTS) throw new Error('The ATTACHMENTS R2 binding is missing');
		const bucket = this.env.BACKUPS;
		// The backup reads the database a page at a time with R2 writes in between, so nothing else may run meanwhile.
		const backup = await this.ctx.blockConcurrencyWhile(() => backupDatabase(app.db, bucket, new Date(at)));
		await sweepImages(app.db, this.env.ATTACHMENTS, at);
		const rows = Object.values(backup.rows).reduce((sum, count) => sum + count, 0);
		return `Backed up ${rows} rows to ${backup.prefix} in ${backup.parts} parts`;
	}

	/** At 09:00 UTC the database is dumped to R2 and orphaned attachment bytes swept. */
	private readonly crons: Record<CronName, (app: App, at: number) => Promise<string>> = {
		backup: async (app, at) => this.runBackup(app, at),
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
