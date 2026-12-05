import { isNotNull, min } from 'drizzle-orm';
import { push } from '../../shared/db/schema';
import type { Db } from './db/sqlite';
import { webhooksPending } from './webhooks';

/**
 * When a node next has work nobody asked for. A node sleeps between requests, so instead of a cron that wakes every
 * user's node every minute, each sets one alarm for the earliest of: its next push, its webhooks' next run, and its
 * daily backup. Recomputed after every request that could move any of them, and after every alarm.
 */

/** Webhooks go out, and a failed one is tried again, a minute apart, as the minute cron sent them. */
export const WEBHOOK_INTERVAL_MS = 60_000;
/** 09:00 UTC, when the shared database was dumped. */
const BACKUP_HOUR_MS = 9 * 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

/** The first 09:00 UTC after `after`. */
export function nextBackupAt(after: number): number {
	const day = Math.floor(after / DAY_MS) * DAY_MS;
	const at = day + BACKUP_HOUR_MS;
	return at > after ? at : at + DAY_MS;
}

export type BackupState = {
	/** When the last backup ran, or when the node first started. */
	at: number;
	/** The space's head it covered, so a node nobody wrote to is not dumped again. */
	head: number;
};

export function nextWake(db: Db, now: number, head: number, backup: BackupState | null): number | null {
	const times: number[] = [];
	const due = db
		.select({ at: min(push.nextAt) })
		.from(push)
		.where(isNotNull(push.nextAt))
		.get()?.at;
	if (due != null) times.push(Math.max(due, now));
	if (webhooksPending(db)) times.push(now + WEBHOOK_INTERVAL_MS);
	if (backup && backup.head !== head) times.push(Math.max(nextBackupAt(backup.at), now));
	return times.length ? Math.min(...times) : null;
}
