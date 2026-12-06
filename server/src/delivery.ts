import { and, isNotNull, isNull, min } from 'drizzle-orm';
import { push, webhooks } from '../../shared/db/schema';
import type { Db } from './db/sqlite';

export type DeliveryHealth = {
	oldestDuePushAt: number | null;
	oldestDueWebhookAt: number | null;
};

/** Earliest scheduled push and webhook timestamps, read via `push_next_at` and `webhooks_next_at`. */
export function deliveryHorizon(db: Db): DeliveryHealth {
	const oldestDuePushAt =
		db
			.select({ nextAt: min(push.nextAt) })
			.from(push)
			.where(isNotNull(push.nextAt))
			.get()?.nextAt ?? null;
	const oldestDueWebhookAt =
		db
			.select({ nextAt: min(webhooks.nextAt) })
			.from(webhooks)
			.where(and(isNotNull(webhooks.nextAt), isNull(webhooks.disabledAt)))
			.get()?.nextAt ?? null;
	return { oldestDuePushAt, oldestDueWebhookAt };
}

/** Earliest pending delivery time across Web Push and webhooks, or null when nothing is queued. */
export function nextDeliveryAt(db: Db): number | null {
	const { oldestDuePushAt, oldestDueWebhookAt } = deliveryHorizon(db);
	if (oldestDuePushAt === null) return oldestDueWebhookAt;
	if (oldestDueWebhookAt === null) return oldestDuePushAt;
	return Math.min(oldestDuePushAt, oldestDueWebhookAt);
}
