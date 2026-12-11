import {
	createSpace,
	isMissingMetaTableError,
	type Commit,
	type ServerMigration,
	type Space,
	type SqlDriver,
} from 'sync-engine/core';
import { syncSchema } from '../../../shared/db/sync';
import { backfillTaskAttachments } from '../task-attachments';
import { backfillTaskClients } from '../task-clients';
import { backfillWebhooksNextAt } from '../webhooks';
import { syncHooks, type SyncContext } from '../writes';
import { CENTRAL_TABLES, migrateServer, NODE_TABLES, serverStatements } from './migrate';
import type { Db } from './sqlite';

/** One SQLite database, two ways in: Drizzle for the app's queries and the engine's driver, on one connection. */
export type Database = { db: Db; driver: SqlDriver };

/**
 * A node's database: one user's space. The engine's space sits over the synced tables with the app's hooks, and
 * shares the connection, so the engine's transaction covers what the hooks write through Drizzle.
 */
export type Store = Database & {
	space: Space<SyncContext>;
	ownerId: string;
	/** Subscribes to every commit that moved the head, with its changes, which the sync sockets send on. */
	onCommit: (listener: (commit: Commit) => void) => void;
};

export type OpenStoreOptions = {
	/** Defaults to true; `SpaceObject` defers `migrate()` into `blockConcurrencyWhile` so a tripped DO still constructs. */
	migrate?: boolean;
	/** Called after a committed write changed Web Push or webhook delivery timestamps. */
	onDeliveryChange?: () => void;
	/** Called when the unified server migration actually ran (schema changed or fresh database). */
	onMigrated?: () => void;
};

const NODE_MIGRATION_REV = '3';
const CENTRAL_MIGRATION_REV = '1';

export function nodeMigration(db: Db, onMigrated?: () => void): ServerMigration {
	return {
		descriptor: JSON.stringify([NODE_MIGRATION_REV, serverStatements(NODE_TABLES)]),
		apply(driver) {
			migrateServer(driver, NODE_TABLES);
			backfillTaskAttachments(driver);
			backfillTaskClients(driver);
			backfillWebhooksNextAt(db, Date.now());
			driver.exec('DROP TABLE IF EXISTS _schema_fingerprint');
			onMigrated?.();
		},
	};
}

export function openStore({ db, driver }: Database, ownerId: string, options: OpenStoreOptions = {}): Store {
	const listeners: ((commit: Commit) => void)[] = [];
	let deliveryDirty = false;
	const space = createSpace(driver, syncSchema, {
		hooks: syncHooks(db, driver, ownerId, () => {
			deliveryDirty = true;
		}),
		serverMigration: nodeMigration(db, options.onMigrated),
		onCommit(commit) {
			const changed = deliveryDirty;
			deliveryDirty = false;
			for (const listener of listeners) listener(commit);
			if (changed) options.onDeliveryChange?.();
		},
	});
	if (options.migrate !== false) space.migrate();
	return {
		db,
		driver,
		space,
		ownerId,
		onCommit(listener) {
			listeners.push(listener);
		},
	};
}

let cachedCentralFingerprint: string | null = null;
function centralFingerprint(): string {
	if (cachedCentralFingerprint) return cachedCentralFingerprint;
	const text = JSON.stringify([CENTRAL_MIGRATION_REV, serverStatements(CENTRAL_TABLES)]);
	let hash = 0x811c9dc5;
	for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
	cachedCentralFingerprint = `${(hash >>> 0).toString(16)}-${text.length}`;
	return cachedCentralFingerprint;
}

/**
 * Checks `_meta['central_schema']` in one primary-key lookup (no `sqlite_master` scan on wake) and runs Better Auth
 * and directory DDL only when the schema changed or the database is fresh.
 */
export function migrateCentral(driver: SqlDriver): void {
	const wanted = centralFingerprint();
	let current: string | null = null;
	try {
		const row = driver.exec("SELECT value FROM _meta WHERE key = 'central_schema'")[0];
		current = row ? String(row.value) : null;
	} catch (error) {
		if (!isMissingMetaTableError(error)) throw error;
	}
	if (current === wanted) return;
	driver.transaction(() => {
		driver.exec('CREATE TABLE IF NOT EXISTS _meta (key TEXT PRIMARY KEY, value)');
		migrateServer(driver, CENTRAL_TABLES);
		driver.exec('DROP TABLE IF EXISTS _schema_fingerprint');
		driver.exec("INSERT OR REPLACE INTO _meta (key, value) VALUES ('central_schema', ?)", [wanted]);
	});
}

/** The account service's database: Better Auth's tables and the directory. It holds no task. */
export function openCentral(database: Database, options: { migrate?: boolean } = {}): Database {
	if (options.migrate !== false) migrateCentral(database.driver);
	return database;
}
