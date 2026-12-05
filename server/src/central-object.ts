import type { DurableObjectState } from '@cloudflare/workers-types';
import { DurableObject } from 'cloudflare:workers';
import { drizzle } from 'drizzle-orm/durable-sqlite';
import { durableDriver } from 'sync-engine/cloudflare';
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
import type { Db } from './db/sqlite';
import { openCentral, type Database } from './db/store';
import { legacyPage } from './import-legacy';
import { CENTRAL_INTERNAL, spaceFetch } from './stubs';
import { serveNode } from './worker-node';

/** The object's own storage key for a restore under way and how far it got. */
const RESTORING = 'restoring';

/**
 * The account service's one object: Better Auth's tables and the directory in its SQLite storage. It was `App`, the
 * object that held every user's rows, and keeps that database: the old tables stay until every node has copied its
 * owner's out (`import-legacy.ts`). It runs one request at a time, and a request for a node only waits here for the
 * node's answer.
 */
export class CentralObject extends DurableObject<Env> {
	private readonly central: Promise<Central>;
	private readonly database: Database;

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx as never, env);
		const storage = ctx.storage;
		this.database = openCentral({ db: drizzle(storage as never) as unknown as Db, driver: durableDriver(storage) });
		void ctx.blockConcurrencyWhile(() => this.restorePending());
		this.central = createCentral(config(env), this.database, {
			// The same way in as `/n/<owner>`, so attachment bytes asked of the service's own address, as an agent's
			// token and the feedback intake do, reach the bucket and not the node's object, which has no such route.
			fetch: (owner, request, caller) => serveNode(request, env, owner, caller),
			forget: async owner => {
				const wiped = await spaceFetch(env, owner, 'wipe', { user: owner }, { method: 'POST' });
				if (!wiped.ok) throw new Error(`The node answered ${wiped.status} to being emptied`);
				if (env.ATTACHMENTS) await deletePrefix(env.ATTACHMENTS, `${owner}/`);
				if (env.BACKUPS) await deletePrefix(env.BACKUPS, nodeBackup(owner).root);
			},
		});
	}

	override async fetch(request: Request): Promise<Response> {
		const central = await this.central;
		const url = new URL(request.url);
		if (!url.pathname.startsWith('/internal/')) return handleCentral(request, central);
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
			case CENTRAL_INTERNAL.legacy:
				return Response.json(
					legacyPage(
						this.database.driver,
						user,
						url.searchParams.get('table') ?? '',
						Number(url.searchParams.get('after')),
					),
				);
			case CENTRAL_INTERNAL.cron:
				return Response.json(await this.backup(Number(url.searchParams.get('at'))));
		}
		return Response.json({ error: 'Not found' }, { status: 404 });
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
