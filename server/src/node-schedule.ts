import type { Db } from './db/sqlite';
import { nextDeliveryAt } from './delivery';

/**
 * When a node next has work nobody asked for. A node sleeps between requests, so instead of a cron that wakes every
 * user's node every minute, each sets one exact alarm for the earliest of: its next due push, its next due webhook
 * (`delivery.ts`), and its daily backup. Reconciled only when delivery timestamps, sync head, or restore state change.
 */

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
	const delivery = nextDeliveryAt(db);
	if (delivery !== null) times.push(Math.max(delivery, now));
	if (backup && backup.head !== head) times.push(Math.max(nextBackupAt(backup.at), now));
	return times.length ? Math.min(...times) : null;
}
