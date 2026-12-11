import { AsyncLocalStorage } from 'node:async_hooks';
import type { DurableObjectState } from '@cloudflare/workers-types';
import { DurableObject } from 'cloudflare:workers';
import { isNull } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/durable-sqlite';
import {
	compressed,
	durableDriver,
	meteredStorage,
	QUOTA_RESET_PATH as INTERNAL_QUOTA_RESET_PATH,
	QUOTA_TRIP_PATH,
	QUOTA_TRIPPED_HEADER,
	quotaTrippedResponse,
	timingSafeEqual,
	type QuotaController,
} from 'sync-engine/cloudflare';
import { isQuotaExceededError } from 'sync-engine/core';
import { QUOTA_RESET_PATH } from '../../shared/api/contract';
import { NODE_HEADER } from './caller';
import { createCentral, sessionActor, type Central } from './central';
import { handleCentral } from './central-api';
import { humanById, nodeOf, setGrantees } from './central-directory';
import { config, type Env } from './config';
import {
	backupDatabase,
	bucketFiles,
	CENTRAL_BACKUP,
	deletePrefix,
	emptyTables,
	MANIFEST,
	nodeBackup,
	restoreBackup,
	type ProgressStore,
	type RestoreProgress,
} from './db/backup';
import { nodes } from './db/central-schema';
import type { Db } from './db/sqlite';
import { migrateCentral, openCentral, type Database } from './db/store';
import { legacyPage, type LegacyCursor } from './import-legacy';
import { reportError } from './sentry';
import { CENTRAL_INTERNAL, SPACE_INTERNAL, spaceFetch, spaceStub } from './stubs';
import { serveNode } from './worker-node';

/** The object's own storage key for a restore under way and how far it got. */
const RESTORING = 'restoring';
const QUOTA_RESET_ALARM_DELAY_MS = 60_000;

type NodeHealth = {
	ok: boolean;
	tripped?: boolean;
	oldestDuePushAt?: number | null;
	oldestDueWebhookAt?: number | null;
	armedAlarmAt?: number | null;
};

function minNullable(a: number | null, b: number | null | undefined): number | null {
	if (b === null || b === undefined) return a;
	if (a === null) return b;
	return Math.min(a, b);
}

function authorizedSecret(request: Request, secret: string | null): boolean {
	if (!secret) return false;
	const auth = request.headers.get('authorization') ?? '';
	const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
	return Boolean(token && timingSafeEqual(token, secret));
}

/**
 * The account service's one object: Better Auth's tables and the directory in its SQLite storage. It was `App`, the
 * object that held every user's rows, and keeps that database: the old tables stay until every node has copied its
 * owner's out (`import-legacy.ts`). It runs one request at a time, and a request for a node only waits here for the
 * node's answer.
 */
export class CentralObject extends DurableObject<Env> {
	private readonly database: Database;
	private readonly quota: QuotaController;
	private readonly exemption = new AsyncLocalStorage<true>();
	private central: Promise<Central> | undefined;
	private ready = false;
	private migrated = false;

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx as never, env);
		const parsed = config(env);
		const metered = meteredStorage(ctx.storage, {
			project: 'procrastimate',
			webhook: parsed.quotaWebhook ?? undefined,
			tripSecret: parsed.quotaTripSecret ?? undefined,
			waitUntil: work => ctx.waitUntil(work),
			isExempt: () => this.exemption.getStore() === true,
		});
		this.quota = metered.quota;
		// oxlint-disable-next-line sync-engine/no-unmetered-driver -- storage is metered above
		this.database = openCentral(
			{ db: drizzle(metered.storage as never) as unknown as Db, driver: durableDriver(metered.storage) },
			{ migrate: false },
		);
		void ctx.blockConcurrencyWhile(async () => {
			try {
				await this.initialize();
			} catch (error) {
				if (!isQuotaExceededError(error)) throw error;
				await this.armPostResetAlarm();
			}
		});
	}

	private async initialize(): Promise<Central> {
		if (!this.migrated) {
			this.quota.exempt(() => migrateCentral(this.database.driver));
			this.migrated = true;
		}
		await this.restorePending();
		if (!this.central) {
			const creating = createCentral(
				config(this.env),
				this.database,
				{
					// The same way in as `/n/<owner>`, so attachment bytes asked of the service's own address, as an agent's
					// token and the feedback intake do, reach the bucket and not the node's object, which has no such route.
					fetch: (owner, request, caller) => serveNode(request, this.env, owner, caller),
					forget: async owner => {
						const wiped = await spaceFetch(this.env, owner, 'wipe', { user: owner }, { method: 'POST' });
						if (!wiped.ok) throw new Error(`The node answered ${wiped.status} to being emptied`);
						if (this.env.ATTACHMENTS) await deletePrefix(this.env.ATTACHMENTS, `${owner}/`);
						if (this.env.BACKUPS) await deletePrefix(this.env.BACKUPS, nodeBackup(owner).root);
					},
					resetQuota: () => this.resetHostedSpaces(),
				},
				fetch,
				this.quota,
			);
			this.central = creating;
			void creating.catch(() => {
				if (this.central === creating) this.central = undefined;
			});
		}
		const central = await this.central;
		this.ready = true;
		return central;
	}

	private async ensureReady(): Promise<Central> {
		if (this.ready && this.central) return this.central;
		return this.ctx.blockConcurrencyWhile(() => this.initialize());
	}

	private async armPostResetAlarm(): Promise<void> {
		await this.ctx.storage.setAlarm(this.quota.nextResetAt() + QUOTA_RESET_ALARM_DELAY_MS);
	}

	private hostedOwners(): string[] {
		return this.database.db
			.select({ userId: nodes.userId })
			.from(nodes)
			.where(isNull(nodes.url))
			.all()
			.map(row => row.userId);
	}

	private async resetHostedSpaces(): Promise<void> {
		const owners = this.hostedOwners();
		await Promise.allSettled(
			owners.map(owner =>
				spaceFetch(
					this.env,
					owner,
					'resetQuota',
					{ user: owner },
					{ method: 'POST', headers: { [NODE_HEADER]: owner } },
				),
			),
		);
	}

	private async handleHealth(request: Request): Promise<Response> {
		const secret = config(this.env).quotaTripSecret;
		if (!secret) return Response.json({ error: 'Health secret not configured' }, { status: 503 });
		if (!authorizedSecret(request, secret)) {
			return Response.json({ error: 'Unauthorized' }, { status: 401 });
		}
		const now = Date.now();
		let armedAlarmAt = await this.ctx.storage.getAlarm();
		if (this.quota.isTripped()) {
			return Response.json(
				{ ok: true, tripped: true, oldestDuePushAt: null, oldestDueWebhookAt: null, armedAlarmAt, now },
				{ headers: { 'cache-control': 'no-store' } },
			);
		}
		try {
			await this.ensureReady();
			const owners = this.hostedOwners();
			const authHeader = request.headers.get('authorization') ?? '';
			const results = await Promise.all(
				owners.map(async owner => {
					const response = (await spaceStub(this.env, owner).fetch(
						new Request(`https://internal${SPACE_INTERNAL.health}`, {
							headers: { authorization: authHeader, [NODE_HEADER]: owner },
						}) as never,
					)) as unknown as Response;
					if (!response.ok) throw new Error(`node ${owner} health answered ${response.status}`);
					return (await response.json()) as NodeHealth;
				}),
			);
			let tripped = false;
			let oldestDuePushAt: number | null = null;
			let oldestDueWebhookAt: number | null = null;
			for (const result of results) {
				if (result.tripped) tripped = true;
				oldestDuePushAt = minNullable(oldestDuePushAt, result.oldestDuePushAt);
				oldestDueWebhookAt = minNullable(oldestDueWebhookAt, result.oldestDueWebhookAt);
				armedAlarmAt = minNullable(armedAlarmAt, result.armedAlarmAt);
			}
			return Response.json(
				{ ok: true, tripped, oldestDuePushAt, oldestDueWebhookAt, armedAlarmAt, now },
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
			const secret = config(this.env).quotaTripSecret;
			const body = await request.text();
			let owners: string[] = [];
			if (authorizedSecret(request, secret) && !this.quota.isTripped()) {
				try {
					await this.ensureReady();
					owners = this.hostedOwners();
				} catch (error) {
					if (!isQuotaExceededError(error)) throw error;
				}
			}
			const forward = new Request(request.url, { method: 'POST', headers: request.headers, body });
			const response = await this.quota.handleQuotaTrip(forward);
			if (response.ok) {
				await this.armPostResetAlarm();
				// Fan out the trip to hosted Space objects so their delivery and backup alarms pause until UTC reset too.
				await Promise.allSettled(
					owners.map(owner => {
						const headers = new Headers(request.headers);
						headers.set(NODE_HEADER, owner);
						return spaceStub(this.env, owner).fetch(
							new Request(request.url, { method: 'POST', headers, body }) as never,
						);
					}),
				);
			}
			return response;
		}
		if (request.method === 'POST' && url.pathname === INTERNAL_QUOTA_RESET_PATH) {
			const response = await this.quota.handleQuotaReset(request);
			if (response.ok) {
				await this.ctx.storage.setAlarm(Date.now());
				try {
					await this.ensureReady();
					await this.resetHostedSpaces();
				} catch (error) {
					if (!isQuotaExceededError(error)) reportError(error);
				}
			}
			return response;
		}
		if (request.method === 'GET' && url.pathname === CENTRAL_INTERNAL.health) {
			return this.handleHealth(request);
		}
		if (request.method === 'POST' && url.pathname === QUOTA_RESET_PATH) {
			// Exempt so the owner's session can be read while tripped; only `OWNER_USER_ID` may reset.
			const response = await this.exemption.run(true, async () => handleCentral(request, await this.ensureReady()));
			if (response.ok) await this.ctx.storage.setAlarm(Date.now());
			return response;
		}
		try {
			this.quota.assertAdmitted();
			const central = await this.ensureReady();
			let response: Response;
			if (!url.pathname.startsWith('/internal/')) {
				response = await handleCentral(request, central);
			} else {
				response = await this.handleInternal(request, url, central);
			}
			// Convert any framework-swallowed 5xx (such as Better Auth catching a SQLite error) when quota tripped mid-request.
			if (response.status >= 500 && !response.headers.has(QUOTA_TRIPPED_HEADER)) {
				this.quota.assertAdmitted();
			}
			return url.pathname.startsWith('/internal/') ? response : compressed(request, response);
		} catch (error) {
			if (isQuotaExceededError(error)) {
				if (url.pathname === CENTRAL_INTERNAL.cron) this.quota.markSkippedBackup();
				await this.armPostResetAlarm();
				return quotaTrippedResponse(error);
			}
			throw error;
		}
	}

	private async handleInternal(request: Request, url: URL, central: Central): Promise<Response> {
		const user = url.searchParams.get('user') ?? '';
		switch (url.pathname) {
			case CENTRAL_INTERNAL.session:
				return Response.json(await sessionActor(request, central));
			case CENTRAL_INTERNAL.hosted:
				return Response.json(nodeOf(central.db, user)?.url === null);
			case CENTRAL_INTERNAL.person:
				return Response.json(humanById(central.db, user));
			case CENTRAL_INTERNAL.grantees:
				setGrantees(central.db, user, (await request.json()) as string[]);
				return Response.json(null);
			case CENTRAL_INTERNAL.legacy: {
				const raw = url.searchParams.get('after');
				const after: LegacyCursor = raw !== null ? (JSON.parse(raw) as LegacyCursor) : null;
				return Response.json(legacyPage(this.database.driver, user, url.searchParams.get('table') ?? '', after));
			}
			case CENTRAL_INTERNAL.cron:
				return Response.json(await this.backup(Number(url.searchParams.get('at'))));
		}
		return Response.json({ error: 'Not found' }, { status: 404 });
	}

	/** Runs a daily backup that was deferred when the project quota breaker was tripped at 09:00 UTC. */
	async alarm(): Promise<void> {
		if (this.quota.isTripped()) {
			await this.armPostResetAlarm();
			return;
		}
		try {
			await this.ensureReady();
			const skippedBackup = this.quota.consumeSkippedBackup();
			if (skippedBackup) {
				try {
					const summary = await this.backup(Date.now());
					console.log(`Deferred central backup (${skippedBackup}): ${summary}`);
				} catch (error) {
					if (isQuotaExceededError(error)) {
						this.quota.markSkippedBackup();
						await this.armPostResetAlarm();
						return;
					}
					reportError(error);
				}
			}
		} catch (error) {
			if (isQuotaExceededError(error)) {
				await this.armPostResetAlarm();
				return;
			}
			reportError(error);
		}
	}

	/**
	 * A backup waiting at the restore prefix in the backups bucket is loaded into a database that holds no user yet,
	 * before any request runs, then deleted, so it loads once. Its progress lives in the object's own storage,
	 * committed with each part, so a restore longer than one start allows (a reset at `blockConcurrencyWhile`'s 30
	 * seconds) resumes on the next start instead of starting over. Progress with no backup left to finish empties
	 * the half-filled tables.
	 */
	private async restorePending(): Promise<void> {
		const bucket = this.env.BACKUPS;
		if (!bucket) return;
		const { db } = this.database;
		const kv = this.ctx.storage.kv;
		const progress: ProgressStore = {
			load: () => kv.get<RestoreProgress>(RESTORING),
			save: next => (next ? kv.put(RESTORING, next) : void kv.delete(RESTORING)),
		};
		const resuming = progress.load() !== undefined;
		if (!resuming && CENTRAL_BACKUP.occupied(db)) return;
		const prefix = CENTRAL_BACKUP.restore;
		if (!(await bucket.head(`${prefix}${MANIFEST}`))) {
			if (resuming) emptyTables(db, CENTRAL_BACKUP);
			progress.save(undefined);
			return;
		}
		const counts = await restoreBackup(db, bucketFiles(bucket, prefix), Date.now(), CENTRAL_BACKUP, progress);
		// Done before the staged files go: a reset mid-cleanup must find a finished restore, not a half-filled one.
		progress.save(undefined);
		await deletePrefix(bucket, prefix);
		console.log(`Restored ${prefix}: ${JSON.stringify(counts)}`);
	}

	/** The daily cron: the accounts and the directory are dumped to R2. Each node backs itself up on its own alarm. */
	private async backup(at: number): Promise<string> {
		const bucket = this.env.BACKUPS;
		if (!bucket) throw new Error('The BACKUPS R2 binding is missing');
		const { db } = this.database;
		// The backup reads the database a page at a time with R2 writes in between, so nothing else may run meanwhile.
		const backup = await this.ctx.blockConcurrencyWhile(() => backupDatabase(db, bucket, new Date(at), CENTRAL_BACKUP));
		const rows = Object.values(backup.rows).reduce((sum, count) => sum + count, 0);
		return `Backed up ${rows} rows to ${backup.prefix} in ${backup.parts} parts`;
	}
}
