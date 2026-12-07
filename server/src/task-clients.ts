import { and, asc, eq, sql } from 'drizzle-orm';
import type { SqlDriver } from 'sync-engine/core';
import { log, taskClients } from '../../shared/db/schema';
import type { Client } from '../../shared/values';
import type { Db } from './db/sqlite';

/**
 * Keeps `task_clients` in lockstep with live task writes inside the write transaction, matching the first and latest
 * `log` rows (including when a deleted task is restored via undo) without touching `log` on reads.
 */
export function recordTaskClient(
	db: Db,
	owner: string,
	taskId: string,
	client: Client,
	at: number,
	isCreate: boolean,
): void {
	if (!isCreate) {
		const updated = db
			.update(taskClients)
			.set({ editedClient: client, editedAt: at })
			.where(and(eq(taskClients.owner, owner), eq(taskClients.taskId, taskId)))
			.returning({ taskId: taskClients.taskId })
			.get();
		if (updated) return;
	}
	const first = db
		.select({ client: log.client, at: log.at })
		.from(log)
		.where(and(eq(log.userId, owner), eq(log.kind, 'task'), eq(log.id, taskId)))
		.orderBy(asc(log.seq))
		.limit(1)
		.get();
	const createdClient = first ? first.client : client;
	const createdAt = first ? first.at : at;
	db.insert(taskClients)
		.values({ owner, taskId, createdClient, createdAt, editedClient: client, editedAt: at })
		.onConflictDoUpdate({
			target: [taskClients.owner, taskClients.taskId],
			set: { editedClient: client, editedAt: at },
		})
		.run();
}

export function deleteTaskClient(db: Db, owner: string, taskId: string): void {
	db.delete(taskClients)
		.where(and(eq(taskClients.owner, owner), eq(taskClients.taskId, taskId)))
		.run();
}

const BACKFILL_SQL = `
	INSERT OR IGNORE INTO task_clients (owner, task_id, created_client, created_at, edited_client, edited_at)
	SELECT
		ends.user_id,
		ends.id,
		first_row.client,
		first_row.at,
		latest_row.client,
		latest_row.at
	FROM (
		SELECT
			tasks.user_id,
			tasks.id,
			(SELECT l.seq FROM log l WHERE l.user_id = tasks.user_id AND l.kind = 'task' AND l.id = tasks.id ORDER BY l.seq ASC LIMIT 1) AS first_seq,
			(SELECT l.seq FROM log l WHERE l.user_id = tasks.user_id AND l.kind = 'task' AND l.id = tasks.id ORDER BY l.seq DESC LIMIT 1) AS last_seq
		FROM tasks
	) ends
	INNER JOIN log first_row ON first_row.seq = ends.first_seq
	INNER JOIN log latest_row ON latest_row.seq = ends.last_seq
`;

/** One-time migration backfill from `log` for live tasks. */
export function backfillTaskClients(driver: SqlDriver): void {
	driver.exec(BACKFILL_SQL);
}

/** Rebuilds `task_clients` after restoring an older backup that predates the table. */
export function rebuildTaskClients(db: Db): void {
	db.transaction(tx => {
		tx.delete(taskClients).run();
		tx.run(sql.raw(BACKFILL_SQL));
	});
}
