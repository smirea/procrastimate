import { eq, sql } from 'drizzle-orm';
import type { SqlDriver } from 'sync-engine/core';
import { taskAttachments } from '../../shared/db/schema';
import type { Db } from './db/sqlite';

type ListedAttachment = { id: string };

/**
 * Keeps `task_attachments` in lockstep with a task's `images` JSON array inside the write transaction.
 */
export function syncTaskAttachments(
	db: Db,
	owner: string,
	taskId: string,
	attachments: readonly ListedAttachment[],
): void {
	db.delete(taskAttachments).where(eq(taskAttachments.taskId, taskId)).run();
	const ids = [...new Set(attachments.map(item => item.id).filter(Boolean))];
	for (const attachmentId of ids) {
		db.insert(taskAttachments).values({ owner, attachmentId, taskId }).onConflictDoNothing().run();
	}
}

export function deleteTaskAttachments(db: Db, taskId: string): void {
	db.delete(taskAttachments).where(eq(taskAttachments.taskId, taskId)).run();
}

const BACKFILL_SQL = `
	INSERT OR IGNORE INTO task_attachments (owner, attachment_id, task_id)
	SELECT tasks.user_id, json_extract(listed.value, '$.id'), tasks.id
	FROM tasks, json_each(tasks.images) AS listed
	WHERE json_array_length(tasks.images) > 0
		AND json_extract(listed.value, '$.id') IS NOT NULL
`;

/** One-time migration backfill from legacy `tasks.images` JSON arrays. */
export function backfillTaskAttachments(driver: SqlDriver): void {
	driver.exec(BACKFILL_SQL);
}

/** Rebuilds `task_attachments` after restoring an older backup that predates the table. */
export function rebuildTaskAttachments(db: Db): void {
	db.transaction(tx => {
		tx.delete(taskAttachments).run();
		tx.run(sql.raw(BACKFILL_SQL));
	});
}
