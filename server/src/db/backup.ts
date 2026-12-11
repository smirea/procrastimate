import type { R2Bucket } from '@cloudflare/workers-types';
import { getTableColumns, getTableName, sql, type Column } from 'drizzle-orm';
import type { SQLiteTable } from 'drizzle-orm/sqlite-core';
import { isQuotaExceededError } from 'sync-engine/core';
import { access } from '../../../shared/db/schema';
import { rebuildOwnerAccess } from '../access';
import { rebuildTaskAttachments } from '../task-attachments';
import { rebuildTaskClients } from '../task-clients';
import { backfillWebhooksNextAt } from '../webhooks';
import { user } from './auth-schema';
import { tasks } from '../../../shared/db/schema';
import { CENTRAL_TABLES, NODE_TABLES } from './migrate';
import type { Db } from './sqlite';

/**
 * A backup is a folder of parts and a manifest, so neither writing nor restoring one ever holds more than a page of
 * rows and one part, whatever the database's size. A part is newline-delimited `[table, row]` pairs, each row as
 * Drizzle reads it; the manifest names how many parts there are and how many rows each table had, and is written
 * last, so a folder without one is a backup that never finished.
 */

const BACKUPS_KEPT = 30;

/**
 * A database a backup covers: the account service's, or one node's. `root` is where its backups live in the bucket,
 * one folder per day, and `restore` where its object looks for one to load into an empty database on start.
 * `occupied` says a database already holds someone's data, which a restore never merges into, and `engine` that it
 * has the sync engine's bookkeeping, which a restore moves past every device's cursor.
 */
export type BackupTarget = {
	tables: readonly SQLiteTable[];
	root: string;
	restore: string;
	engine: boolean;
	occupied(db: Db): boolean;
};

export const CENTRAL_BACKUP: BackupTarget = {
	tables: CENTRAL_TABLES,
	root: 'sqlite/',
	restore: 'restore/pending/',
	engine: false,
	occupied: db => db.select({ id: user.id }).from(user).limit(1).get() !== undefined,
};

export const nodeBackup = (owner: string): BackupTarget => ({
	tables: NODE_TABLES,
	root: `nodes/${owner}/`,
	restore: `restore/${owner}/`,
	engine: true,
	occupied: db => db.select({ id: tasks.id }).from(tasks).limit(1).get() !== undefined,
});
export const MANIFEST = 'manifest.json';

export type Manifest = { format: 2; at: string; parts: number; rows: Record<string, number> };

/** Where a backup's files live: an R2 prefix in the Worker, a folder on disk for the scripts and the Bun server. */
export type BackupFiles = {
	read(name: string): Promise<string | null>;
	write(name: string, body: string): Promise<void>;
};

/**
 * Rows read per query, and the characters at which a part is closed. A Durable Object row is at most 2 MB, so a page
 * is at most 64 MB in the worst case and a part at most `partChars` plus one row.
 */
export const LIMITS = { pageRows: 32, partChars: 4 * 1024 * 1024 };

export const partName = (index: number) => `${String(index).padStart(5, '0')}.ndjson`;

export function bucketFiles(bucket: R2Bucket, prefix: string): BackupFiles {
	return {
		read: async name => {
			const object = await bucket.get(`${prefix}${name}`);
			return object ? await object.text() : null;
		},
		write: async (name, body) => {
			const contentType = name.endsWith('.json') ? 'application/json' : 'application/x-ndjson';
			await bucket.put(`${prefix}${name}`, body, { httpMetadata: { contentType } });
		},
	};
}

/** Collects rows into parts and writes each as it fills. `rows` starts with every table the backup covers, at 0. */
export function backupWriter(files: BackupFiles, tables: readonly string[], partChars = LIMITS.partChars) {
	const rows = Object.fromEntries(tables.map(name => [name, 0]));
	let lines: string[] = [];
	let chars = 0;
	let parts = 0;
	const flush = async () => {
		if (!lines.length) return;
		const body = lines.join('\n');
		lines = [];
		chars = 0;
		await files.write(partName(parts++), body);
	};
	return {
		async add(table: string, row: Record<string, unknown>) {
			const line = JSON.stringify([table, row]);
			lines.push(line);
			chars += line.length + 1;
			rows[table] = (rows[table] ?? 0) + 1;
			if (chars >= partChars) await flush();
		},
		async finish(at: string): Promise<Manifest> {
			await flush();
			const manifest: Manifest = { format: 2, at, parts, rows };
			await files.write(MANIFEST, JSON.stringify(manifest));
			return manifest;
		},
	};
}

/**
 * Every table of the target but the engine's bookkeeping, which a restore starts fresh, read a page at a time by
 * `rowid`, which reads each row once. A synced table the engine created since it keys new tables without a rowid has
 * none and is paged by its key, `id`. The pages are separate reads with writes to R2 between them, so the caller
 * keeps other work out for a consistent copy: the object runs this inside `blockConcurrencyWhile`.
 */
export async function writeBackup(
	db: Db,
	files: BackupFiles,
	at: Date,
	{ tables }: Pick<BackupTarget, 'tables'>,
	limits = LIMITS,
): Promise<Manifest> {
	const writer = backupWriter(files, tables.map(getTableName), limits.partChars);
	for (const table of tables) {
		const name = getTableName(table);
		const columns = getTableColumns(table);
		const shape = db.all<{ wr: number }>(sql.raw(`PRAGMA table_list("${name}")`))[0];
		if (!shape) throw new Error(`The database has no table ${name}`);
		const key = sql.raw(shape.wr ? 'id' : 'rowid');
		let after: string | number | null = null;
		for (;;) {
			const page = db
				.select({ ...columns, __key: sql<string | number>`${key}` })
				.from(table)
				.where(after === null ? undefined : sql`${key} > ${after}`)
				.orderBy(key)
				.limit(limits.pageRows)
				.all() as ({ __key: string | number } & Record<string, unknown>)[];
			for (const { __key, ...row } of page) {
				after = __key;
				await writer.add(name, row);
			}
			if (page.length < limits.pageRows) break;
		}
	}
	return writer.finish(at.toISOString());
}

/** A dumped value as its column takes it again: dates from their JSON text. */
function decode(column: Column, value: unknown): unknown {
	if (value === null || value === undefined) return value;
	if (column.columnType === 'SQLiteTimestamp') return new Date(value as string);
	return value;
}

/** How far a restore got: the parts before `part` are in, with `counts` rows per table. */
export type RestoreProgress = { part: number; counts: Record<string, number> };

/**
 * Where a restore keeps its progress. `save` runs inside each part's transaction, so it commits with that part's rows;
 * the object keeps it in its own storage, so a restore cut short by a reset resumes at the next part.
 */
export type ProgressStore = { load(): RestoreProgress | undefined; save(progress: RestoreProgress | undefined): void };

export function memoryProgress(): ProgressStore {
	let held: RestoreProgress | undefined;
	return { load: () => held, save: progress => void (held = progress) };
}

/**
 * Loads a backup into an empty database a part at a time, one row per statement for the Durable Object's 100
 * parameters and one transaction per part. The rows go in under the engine, so it logs nothing, and the head and
 * horizon move past any cursor a device could hold, so every device takes a fresh snapshot instead of trusting a
 * delta from the database it had. Refuses an occupied database unless `progress` says this restore filled
 * it, so it never merges into live data, and empties the target's tables again if a part fails or a table's count
 * differs from the manifest's. A table the schema no longer has is skipped, as is a column.
 */
export async function restoreBackup(
	db: Db,
	files: BackupFiles,
	now: number,
	target: BackupTarget,
	progress: ProgressStore = memoryProgress(),
): Promise<Record<string, number>> {
	const resumed = progress.load();
	if (!resumed && target.occupied(db)) {
		throw new Error('restore: the database already holds data; restore only into an empty one');
	}
	const manifestText = await files.read(MANIFEST);
	if (!manifestText) throw new Error(`restore: no ${MANIFEST}, so the backup never finished`);
	const manifest = JSON.parse(manifestText) as Manifest;
	if (manifest.format !== 2) throw new Error(`restore: unknown backup format ${manifest.format}`);
	const tables = new Map(target.tables.map(table => [getTableName(table), table]));
	const counts = resumed ? { ...resumed.counts } : Object.fromEntries([...tables.keys()].map(name => [name, 0]));
	try {
		for (let index = resumed?.part ?? 0; index < manifest.parts; index++) {
			const part = await files.read(partName(index));
			if (part === null) throw new Error(`restore: part ${partName(index)} is missing`);
			const partCounts = { ...counts };
			db.transaction(tx => {
				for (const line of part.split('\n')) {
					const [name, row] = JSON.parse(line) as [string, Record<string, unknown>];
					const table = tables.get(name);
					if (!table) continue;
					const columns = getTableColumns(table) as Record<string, Column>;
					const values = Object.fromEntries(
						Object.entries(row)
							.filter(([key]) => key in columns)
							.map(([key, value]) => [key, decode(columns[key]!, value)]),
					);
					tx.insert(table).values(values).run();
					partCounts[name] = (partCounts[name] ?? 0) + 1;
				}
				progress.save({ part: index + 1, counts: partCounts });
			});
			Object.assign(counts, partCounts);
		}
		for (const [name, count] of Object.entries(counts)) {
			const expected = manifest.rows[name] ?? 0;
			if (count !== expected) throw new Error(`restore: ${name} has ${count} rows, the manifest says ${expected}`);
		}
		if (target.engine) {
			if (manifest.rows.task_attachments === undefined) {
				rebuildTaskAttachments(db);
			}
			if (manifest.rows.task_clients === undefined) {
				rebuildTaskClients(db);
			}
			// Enforce the canonical `<grantee>:<kind>:<entityId>` key invariant required by PK probes in `space.ts` and `images.ts`.
			const mismatchedOwners = db
				.selectDistinct({ owner: access.owner })
				.from(access)
				.where(sql`${access.id} != ${access.grantee} || ':' || ${access.kind} || ':' || ${access.entityId}`)
				.all();
			if (mismatchedOwners.length) {
				db.transaction(tx => {
					for (const { owner } of mismatchedOwners) rebuildOwnerAccess(tx, owner);
				});
			}
			backfillWebhooksNextAt(db, now);
		}
	} catch (error) {
		// Preserve committed part progress when the quota breaker interrupts a restore so it can resume after midnight reset.
		if (isQuotaExceededError(error)) throw error;
		emptyTables(db, target);
		progress.save(undefined);
		throw error;
	}
	if (target.engine) db.run(sql`UPDATE _meta SET value = ${now} WHERE key IN ('head', 'horizon')`);
	return counts;
}

/** Deletes every row of the target's tables. Only for a database a restore was filling. */
export function emptyTables(db: Db, { tables }: Pick<BackupTarget, 'tables'>): void {
	db.transaction(tx => {
		for (const table of tables.toReversed()) tx.delete(table).run();
	});
}

/** `sqlite/2026-10-17/`, so a listing is oldest first and a rerun the same day replaces that day's backup. */
export const backupPrefix = (root: string, at: Date) => `${root}${at.toISOString().slice(0, 10)}/`;

/**
 * Writes today's backup, then deletes all but the newest `BACKUPS_KEPT` finished ones. Pruning by count rather than
 * age means a run of failed days never deletes the last good backups; a folder that never got its manifest is not
 * one, and goes.
 */
export async function backupDatabase(
	db: Db,
	bucket: R2Bucket,
	at: Date,
	target: BackupTarget,
): Promise<Manifest & { prefix: string }> {
	const prefix = backupPrefix(target.root, at);
	await deletePrefix(bucket, prefix);
	const manifest = await writeBackup(db, bucketFiles(bucket, prefix), at, target);
	await pruneBackups(bucket, target.root);
	return { ...manifest, prefix };
}

async function listAll(bucket: R2Bucket, options: { prefix: string; delimiter?: string }) {
	const keys: string[] = [];
	const folders: string[] = [];
	let cursor: string | undefined;
	do {
		const page = await bucket.list({ ...options, cursor });
		keys.push(...page.objects.map(object => object.key));
		folders.push(...page.delimitedPrefixes);
		cursor = page.truncated ? page.cursor : undefined;
	} while (cursor);
	return { keys, folders };
}

/** Deletes every object under `prefix`, the manifest first, so a folder half deleted never reads as a finished backup. */
export async function deletePrefix(bucket: R2Bucket, prefix: string): Promise<void> {
	await bucket.delete(`${prefix}${MANIFEST}`);
	const { keys } = await listAll(bucket, { prefix });
	for (let i = 0; i < keys.length; i += 1000) await bucket.delete(keys.slice(i, i + 1000));
}

/** Backups from before the folders were single `sqlite/<day>.json` files; they count and age out like the rest. */
async function pruneBackups(bucket: R2Bucket, root: string): Promise<void> {
	const { keys, folders } = await listAll(bucket, { prefix: root, delimiter: '/' });
	const finished: string[] = [...keys];
	for (const folder of folders) {
		if (await bucket.head(`${folder}${MANIFEST}`)) finished.push(folder);
		else await deletePrefix(bucket, folder);
	}
	const stale = finished.toSorted().slice(0, -BACKUPS_KEPT);
	for (const backup of stale) {
		if (backup.endsWith('/')) await deletePrefix(bucket, backup);
		else await bucket.delete(backup);
	}
}
