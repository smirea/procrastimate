import { createSpace, type Space, type SqlDriver } from 'sync-engine/core';
import { syncSchema } from '../../../shared/db/sync';
import { syncHooks, type SyncContext } from '../writes';
import { CENTRAL_TABLES, migrateServer, NODE_TABLES, serverStatements } from './migrate';
import type { Db } from './sqlite';

/** One SQLite database, two ways in: Drizzle for the app's queries and the engine's driver, on one connection. */
export type Database = { db: Db; driver: SqlDriver };

/**
 * A node's database: one user's space. The engine's space sits over the synced tables with the app's hooks, and
 * shares the connection, so the engine's transaction covers what the hooks write through Drizzle.
 */
export type Store = Database & { space: Space<SyncContext>; ownerId: string };

export function openStore({ db, driver }: Database, ownerId: string): Store {
	const space = createSpace(driver, syncSchema, { hooks: syncHooks(db, driver, ownerId) });
	migrateOnce(driver, nodeFingerprint(), () => {
		space.migrate();
		migrateServer(driver, NODE_TABLES);
	});
	return { db, driver, space, ownerId };
}

/** The account service's database: Better Auth's tables and the directory. It holds no task. */
export function openCentral(database: Database): Database {
	migrateOnce(database.driver, centralFingerprint(), () => migrateServer(database.driver, CENTRAL_TABLES));
	return database;
}

/**
 * A Durable Object rebuilds itself on every wake from hibernation, which in production is most requests. The
 * migrations ran dozens of statements per wake, about a fifth of a wake's CPU, so they run only when the statements
 * they would run changed: the fingerprint covers exactly those.
 */
function migrateOnce(driver: SqlDriver, wanted: string, migrate: () => void): void {
	if (appliedFingerprint(driver) === wanted) return;
	migrate();
	driver.exec('CREATE TABLE IF NOT EXISTS _schema_fingerprint (fingerprint TEXT NOT NULL)');
	driver.exec('DELETE FROM _schema_fingerprint');
	driver.exec('INSERT INTO _schema_fingerprint (fingerprint) VALUES (?)', [wanted]);
}

function memo(statements: () => unknown): () => string {
	let fingerprint: string | null = null;
	return () => {
		if (fingerprint) return fingerprint;
		const text = JSON.stringify(statements());
		let hash = 0x811c9dc5;
		for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
		fingerprint = `${(hash >>> 0).toString(16)}-${text.length}`;
		return fingerprint;
	};
}

const nodeFingerprint = memo(() => [syncSchema.ddl, serverStatements(NODE_TABLES)]);
const centralFingerprint = memo(() => serverStatements(CENTRAL_TABLES));

function appliedFingerprint(driver: SqlDriver): string | null {
	const exists = driver.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '_schema_fingerprint'");
	if (!exists.length) return null;
	return (driver.exec('SELECT fingerprint FROM _schema_fingerprint')[0]?.fingerprint as string | undefined) ?? null;
}
