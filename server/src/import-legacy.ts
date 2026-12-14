import { eq, sql } from 'drizzle-orm';
import type { SqlDriver } from 'sync-engine/core';
import { access, serverConfig } from '../../shared/db/schema';
import { rebuildOwnerAccess } from './access';
import type { Store } from './db/store';
import { rebuildTaskAttachments } from './task-attachments';
import { rebuildTaskClients } from './task-clients';
import { backfillWebhooksNextAt } from './webhooks';

/**
 * How the data from before each user had a node gets to its node. The account service's database is the one every
 * user's rows lived in; it keeps them, untouched, and a hosted node copies its owner's out of it the first time it
 * starts, a page at a time, before it answers anything. The rows go in under the engine, like a restored backup: a
 * new node is a new space, so every device takes a snapshot of it anyway. Once every user's node has started, the
 * old tables are dead weight and can be dropped.
 */

/** Where the last page ended: a `rowid` for rowid tables, or an `id` for `WITHOUT ROWID` tables. Null starts at the beginning. */
export type LegacyCursor = string | number | null;
/** A page of one user's rows in an old table, as stored, with the cursor to ask the next page after. */
export type LegacyPage = { rows: Record<string, unknown>[]; next: LegacyCursor };
/** Null when the account service has no such table: it never held anyone's data, so there is nothing to copy. */
export type LegacySource = (table: string, after: LegacyCursor) => Promise<LegacyPage | null>;

const PAGE_ROWS = 500;

/** Each node table and the old rows that are its owner's. AI accounts were users of their owner; humans are kept for their names. */
const TABLES: { table: string; from: string; where: string; columns?: string }[] = [
	...['projects', 'sections', 'labels', 'tasks', 'comments', 'reactions', 'reads', 'settings'].map(table => ({
		table,
		from: table,
		where: 'user_id = ?1',
	})),
	{ table: 'access', from: 'access', where: 'owner = ?1' },
	...['log', 'push', 'ramble_usage', 'shares', 'api_tokens', 'webhooks', 'orphans'].map(table => ({
		table,
		from: table,
		where: 'user_id = ?1',
	})),
	{
		table: 'people',
		from: 'user',
		where: "kind = 'human' OR owner_id = ?1",
		columns: 'id, name, kind, owner_id',
	},
];

/** The account service's side: one page of `user`'s rows, read from its own database. */
export function legacyPage(driver: SqlDriver, user: string, table: string, after: LegacyCursor): LegacyPage | null {
	const entry = TABLES.find(candidate => candidate.table === table);
	if (!entry) throw new Error(`No legacy table ${table}`);
	const shape = driver.exec(`PRAGMA table_list("${entry.from}")`)[0] as { wr?: number } | undefined;
	if (!shape) return null;
	// Synced tables created or rebuilt since sync-engine's WITHOUT ROWID migration have no `rowid` and page by `id`.
	const key = shape.wr ? 'id' : 'rowid';
	const rows =
		after === null
			? driver.exec(
					`SELECT ${key} AS __key, ${entry.columns ?? '*'} FROM "${entry.from}" WHERE (${entry.where}) ORDER BY ${key} LIMIT ${PAGE_ROWS}`,
					[user],
				)
			: driver.exec(
					`SELECT ${key} AS __key, ${entry.columns ?? '*'} FROM "${entry.from}" WHERE (${entry.where}) AND ${key} > ?2 ORDER BY ${key} LIMIT ${PAGE_ROWS}`,
					[user, after],
				);
	const last = rows.at(-1)?.__key as string | number | undefined;
	return {
		rows: rows.map(({ __key: _, ...row }) => row),
		next: rows.length === PAGE_ROWS && last !== undefined ? last : null,
	};
}

const tableExists = (driver: SqlDriver, name: string) =>
	driver.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", [name]).length > 0;

/** Whether the old tables hold anything a node of `user`'s would copy: their projects, tasks, or labels. */
export function hasLegacy(driver: SqlDriver, user: string): boolean {
	return ['projects', 'tasks', 'labels'].some(
		table =>
			tableExists(driver, table) &&
			driver.exec(`SELECT 1 FROM "${table}" WHERE user_id = ? LIMIT 1`, [user]).length > 0,
	);
}

/**
 * Deletes `user`'s rows from the old tables, when they ask this service to keep nothing of theirs: a hosted node
 * started for them later would otherwise fill itself from them again. The accounts stay; they are not a space's.
 */
export function forgetLegacy(driver: SqlDriver, user: string): void {
	for (const entry of TABLES) {
		if (entry.from === 'user') continue;
		if (tableExists(driver, entry.from)) driver.exec(`DELETE FROM "${entry.from}" WHERE ${entry.where}`, [user]);
	}
	if (tableExists(driver, 'task_attachments')) {
		driver.exec('DELETE FROM "task_attachments" WHERE owner = ?1', [user]);
	}
	if (tableExists(driver, 'task_clients')) {
		driver.exec('DELETE FROM "task_clients" WHERE owner = ?1', [user]);
	}
}

const IMPORT_KEY = 'legacy_import';
type Progress = { table: number; after: LegacyCursor } | 'done';

/**
 * Fills a node that never ran from the old database, resuming where a cut-short start left off: the progress
 * commits with each page. A node that already holds its own writes is never filled, since the marker is set the
 * first time this finishes, rows or none.
 */
export async function importLegacy({ db, driver }: Store, source: LegacySource, now: number): Promise<number> {
	const row = db.select().from(serverConfig).where(eq(serverConfig.key, IMPORT_KEY)).get();
	let progress = row ? (JSON.parse(row.value) as Progress) : { table: 0, after: null };
	const save = (next: Progress) => {
		progress = next;
		const value = JSON.stringify(next);
		db.insert(serverConfig)
			.values({ key: IMPORT_KEY, value })
			.onConflictDoUpdate({ target: serverConfig.key, set: { value } })
			.run();
	};
	let copied = 0;
	while (progress !== 'done') {
		const entry = TABLES[progress.table];
		if (!entry) {
			// Rebuild derived indexes and repair any pre-canonical access ids or missing webhook `next_at` from legacy rows.
			rebuildTaskAttachments(db);
			rebuildTaskClients(db);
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
			// Past any cursor a device could hold, as a restored backup does, so every device takes a snapshot.
			driver.transaction(() => {
				driver.exec("UPDATE _meta SET value = ? WHERE key IN ('head', 'horizon')", [now]);
				save('done');
			});
			break;
		}
		const at = progress;
		const page = await source(entry.table, at.after);
		if (page === null) {
			save('done');
			break;
		}
		const known = new Set(driver.exec(`PRAGMA table_info("${entry.table}")`).map(column => String(column.name)));
		driver.transaction(() => {
			for (const values of page.rows) {
				const names = Object.keys(values).filter(name => known.has(name));
				driver.exec(
					`INSERT OR REPLACE INTO "${entry.table}" (${names.map(name => `"${name}"`).join(', ')}) VALUES (${names.map(() => '?').join(', ')})`,
					names.map(name => values[name] as never),
				);
			}
			save(page.next === null ? { table: at.table + 1, after: null } : { table: at.table, after: page.next });
		});
		copied += page.rows.length;
	}
	return copied;
}
