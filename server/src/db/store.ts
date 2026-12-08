import { createSpace, type Commit, type ServerMigration, type Space, type SqlDriver } from 'sync-engine/core';
import { syncSchema } from '../../../shared/db/sync';
import { backfillTaskAttachments } from '../task-attachments';
import { backfillTaskClients } from '../task-clients';
import { backfillWebhooksNextAt } from '../webhooks';
import { syncHooks, type SyncContext } from '../writes';
import { migrateServer, serverStatements } from './migrate';
import type { Db } from './sqlite';

/**
 * The server's one database, three ways in: Drizzle for the app's queries, the engine's driver, and the engine's space
 * over the synced tables with the app's hooks. All three share one SQLite connection, so the engine's transaction
 * covers what the hooks write through Drizzle.
 */
export type Store = {
	db: Db;
	driver: SqlDriver;
	space: Space<SyncContext>;
	/** Subscribes to every commit that moved the head, with its changes, which the sync sockets send on. */
	onCommit: (listener: (commit: Commit) => void) => void;
};

export type OpenStoreOptions = {
	/** Defaults to true; `AppObject` defers `migrate()` into `blockConcurrencyWhile` so a tripped DO still constructs. */
	migrate?: boolean;
	/** Called after a committed write changed Web Push or webhook delivery timestamps. */
	onDeliveryChange?: () => void;
	/** Called when the unified server migration actually ran (schema changed or fresh database). */
	onMigrated?: () => void;
};

const SERVER_MIGRATION_REV = '3';

export function serverMigration(db: Db, onMigrated?: () => void): ServerMigration {
	return {
		descriptor: JSON.stringify([SERVER_MIGRATION_REV, serverStatements()]),
		apply(driver) {
			migrateServer(driver);
			backfillTaskAttachments(driver);
			backfillTaskClients(driver);
			backfillWebhooksNextAt(db, Date.now());
			driver.exec('DROP TABLE IF EXISTS _schema_fingerprint');
			onMigrated?.();
		},
	};
}

export function openStore(db: Db, driver: SqlDriver, options: OpenStoreOptions = {}): Store {
	const listeners: ((commit: Commit) => void)[] = [];
	let deliveryDirty = false;
	const space = createSpace(driver, syncSchema, {
		hooks: syncHooks(db, driver, () => {
			deliveryDirty = true;
		}),
		serverMigration: serverMigration(db, options.onMigrated),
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
		onCommit(listener) {
			listeners.push(listener);
		},
	};
}
