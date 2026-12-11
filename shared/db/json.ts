import { z } from 'zod';
import { githubRefSchema } from '../github.ts';
import { dictationChoiceSchema, rambleModeSchema } from '../dictation.ts';
import { labelColorSchema } from '../label-colors.ts';
import { projectIconSchema } from '../project-icons.ts';
import { quickAddButtonSchema } from '../quick-add-buttons.ts';
import { scheduledNotificationSchema } from '../notifications.ts';
import { pushSubscriptionSchema } from '../push.ts';
import { reactionEmojiSchema } from '../reactions.ts';
import {
	attachmentSchema,
	clientSchema,
	currentPrioritySchema,
	dueSchema,
	prioritySchema,
	recurrenceSchema,
	reminderSchema,
	roleSchema,
	savedPlaceSchema,
	sectionCounterSchema,
	shareTargetKindSchema,
	taskEventSchema,
	taskLocationSchema,
	titleModeSchema,
} from '../values.ts';

/**
 * What a column holds when its SQL type says less than the value: a JSON column's shape, or an integer column
 * that only takes some values. `db/schema.ts` types those columns from here, and `scripts/generate` writes the
 * row schemas in `db/generated/zod.ts` with them, so each shape is stated once.
 */

export const COLUMN_VALUES = {
	tasks: {
		labelIds: z.array(z.string()),
		due: dueSchema,
		recurrence: recurrenceSchema,
		priority: prioritySchema,
		reminders: z.array(reminderSchema),
		location: taskLocationSchema,
		event: taskEventSchema,
		attachments: z.array(attachmentSchema),
		titleMode: titleModeSchema,
		github: z.array(githubRefSchema),
	},
	projects: { icon: projectIconSchema },
	sections: { counter: sectionCounterSchema },
	labels: { color: labelColorSchema, place: savedPlaceSchema, priority: currentPrioritySchema },
	reactions: { emoji: reactionEmojiSchema },
	settings: {
		dictation: dictationChoiceSchema,
		rambleMode: rambleModeSchema,
		quickAddButtons: z.array(quickAddButtonSchema),
	},
	access: { role: roleSchema },
	log: { fields: z.record(z.string(), z.unknown()), client: clientSchema },
	push: { subscription: pushSubscriptionSchema, notifications: z.array(scheduledNotificationSchema) },
	shares: { targetKind: shareTargetKindSchema, role: roleSchema },
	taskClients: { createdClient: clientSchema, editedClient: clientSchema },
	webhooks: {
		projectIds: z.array(z.string()),
		sectionIds: z.array(z.string()),
		excludeSectionIds: z.array(z.string()),
	},
} as const;

type Values = typeof COLUMN_VALUES;
export type ColumnValue<T extends keyof Values, C extends keyof Values[T]> = Values[T][C] extends z.ZodType
	? z.infer<Values[T][C]>
	: never;
