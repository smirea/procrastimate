import { index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';
import { DICTATION_CHOICES, RAMBLE_MODES } from '../dictation.ts';
import { DEFAULT_QUICK_ADD_BUTTONS } from '../quick-add-buttons.ts';
import { ACCESS_KINDS, KINDS, type Kind } from '../kinds.ts';
import { LABEL_COLORS } from '../label-colors.ts';
import { PROJECT_ICONS } from '../project-icons.ts';
import {
	ACTOR_KINDS,
	DEFAULT_PRIORITY,
	ROLES,
	SECTION_COUNTERS,
	SERVER_ACTOR,
	SHARE_TARGET_KINDS,
	TITLE_MODES,
} from '../values.ts';
import type { ColumnValue } from './json.ts';

/**
 * A node's SQLite database, which holds one user's space. Every synced row keeps `user_id`, the owner of the space it
 * lives in, which is also the server a device syncs it with (`shared/db/sync.ts`). sync-engine syncs the synced tables
 * (`SYNCED_TABLES`) to the devices that may see them; the rest never leave the node. Column defaults are the domain's, which new entities and the generated Swift initializers start
 * from. Indexes are the server's: clients create the synced tables from the engine's DDL, which has none.
 */

const millis = (name: string) => integer(name);
const json = (name: string) => text(name, { mode: 'json' });
/** SQLite refuses `table.column` inside an index expression. */
const bare = (name: string) => sql.identifier(name);

export const tasks = sqliteTable(
	'tasks',
	{
		id: text('id').primaryKey(),
		userId: text('user_id').notNull(),
		/** The task this one is a subtask of. A subtask shares its root task's project. */
		parentId: text('parent_id'),
		order: real('position').notNull().default(0),
		title: text('title').notNull(),
		titleMode: text('title_mode', { enum: TITLE_MODES })
			.$type<ColumnValue<'tasks', 'titleMode'>>()
			.notNull()
			.default('parse'),
		notes: text('notes').notNull().default(''),
		projectId: text('project_id'),
		/** A section of the task's project. Subtasks never have one. */
		sectionId: text('section_id'),
		labelIds: json('label_ids').$type<ColumnValue<'tasks', 'labelIds'>>().notNull().default([]),
		due: json('due').$type<ColumnValue<'tasks', 'due'>>(),
		recurrence: json('recurrence').$type<ColumnValue<'tasks', 'recurrence'>>(),
		priority: integer('priority').$type<ColumnValue<'tasks', 'priority'>>().notNull().default(DEFAULT_PRIORITY),
		reminders: json('reminders').$type<ColumnValue<'tasks', 'reminders'>>().notNull().default([]),
		/** Set only on iOS. A task with a location gets no notification at its due time; the place is its nudge. */
		location: json('location').$type<ColumnValue<'tasks', 'location'>>(),
		/** Set only on iOS. A task with an event has no due date or repeat; the event's times stand in for both. */
		event: json('event').$type<ColumnValue<'tasks', 'event'>>(),
		/**
		 * Attached images and files, as one last-writer-wins list like `labelIds`. The bytes are in the bucket, never here.
		 * The column keeps the name it had when it held only images.
		 */
		attachments: json('images').$type<ColumnValue<'tasks', 'attachments'>>().notNull().default([]),
		/** GitHub issues and pull requests shown with the task's metadata. Only which ones: their state is read live. */
		github: json('github').$type<ColumnValue<'tasks', 'github'>>().notNull().default([]),
		createdAt: millis('created_at').notNull(),
		completedAt: millis('completed_at'),
		/** Who created the task and who completed it last. The server stamps both and overwrites what a client sends. */
		createdBy: text('created_by'),
		completedBy: text('completed_by'),
		/** Every completion sets it, a recurring roll included, so a roll reads differently from a postpone. */
		lastCompletedAt: millis('last_completed_at'),
		/** Where an imported task came from, such as `todoist:task:…`, so importing the same backup again skips it. */
		sourceKey: text('source_key'),
	},
	table => [
		// Leads with the owner for every space read, and ends with the creation time so the newest is one probe.
		index('tasks_user_created').on(table.userId, table.createdAt),
		// Covers open-task queries for filtered views and push replanning without scanning completed tasks.
		// Including `completed_at` makes SQLite prefer this index over `(user_id, ...)` indexes even without `ANALYZE`.
		index('tasks_user_open')
			.on(table.userId, table.completedAt)
			.where(sql`${bare('completed_at')} is null`),
		// The subtasks of a task, for `loadFamilies`: a command about one task reads its family, not the space.
		index('tasks_user_parent')
			.on(table.userId, table.parentId)
			.where(sql`${bare('parent_id')} is not null`),
		// Partial indexes for foreign authorship lookups in `searchPeople` without scanning the owner's own tasks.
		index('tasks_foreign_creator')
			.on(table.userId, table.createdBy)
			.where(sql`${bare('created_by')} is not null and ${bare('created_by')} != ${bare('user_id')}`),
		index('tasks_foreign_completer')
			.on(table.userId, table.completedBy)
			.where(sql`${bare('completed_by')} is not null and ${bare('completed_by')} != ${bare('user_id')}`),
		// A memo's tasks are a `LIKE 'voicememo:<memoId>:%'` range scan.
		index('tasks_source_key').on(table.userId, table.sourceKey),
	],
);

export const projects = sqliteTable(
	'projects',
	{
		id: text('id').primaryKey(),
		userId: text('user_id').notNull(),
		name: text('name').notNull(),
		/** Fractional, like sections. Ties sort by `createdAt`. */
		order: real('position').notNull().default(0),
		/** Null shows the plain `#`. */
		icon: text('icon', { enum: PROJECT_ICONS }).$type<ColumnValue<'projects', 'icon'>>(),
		createdAt: millis('created_at').notNull(),
		sourceKey: text('source_key'),
	},
	table => [index('projects_user_id').on(table.userId)],
);

/** A heading inside one project that groups its top-level tasks, in `order` (fractional, like subtasks). */
export const sections = sqliteTable(
	'sections',
	{
		id: text('id').primaryKey(),
		userId: text('user_id').notNull(),
		projectId: text('project_id').notNull(),
		name: text('name').notNull(),
		order: real('position').notNull().default(0),
		counter: text('counter', { enum: SECTION_COUNTERS })
			.$type<ColumnValue<'sections', 'counter'>>()
			.notNull()
			.default('quiet'),
		createdAt: millis('created_at').notNull(),
		sourceKey: text('source_key'),
	},
	table => [index('sections_user_id').on(table.userId)],
);

export const labels = sqliteTable(
	'labels',
	{
		id: text('id').primaryKey(),
		userId: text('user_id').notNull(),
		name: text('name').notNull(),
		color: text('color', { enum: LABEL_COLORS }).$type<ColumnValue<'labels', 'color'>>().notNull().default('gray'),
		/** Set when the label is a saved place, such as `Home`. Its tasks are the open tasks at the place. */
		place: json('place').$type<ColumnValue<'labels', 'place'>>(),
		/** Set when the label is a time-boxed current priority, such as `Learn AI` for 50 days. */
		priority: json('priority').$type<ColumnValue<'labels', 'priority'>>(),
		createdAt: millis('created_at').notNull(),
	},
	table => [index('labels_user_id').on(table.userId)],
);

/**
 * A comment on a task, in the task's space. The server stamps `authorId` and refuses an edit or a delete from anyone
 * but the author. A comment outlives its deleted task, so undoing the delete brings it back.
 */
export const comments = sqliteTable(
	'comments',
	{
		id: text('id').primaryKey(),
		userId: text('user_id').notNull(),
		taskId: text('task_id').notNull(),
		body: text('body').notNull(),
		authorId: text('author_id'),
		createdAt: millis('created_at').notNull(),
		editedAt: millis('edited_at'),
	},
	table => [index('comments_user_id').on(table.userId), index('comments_task_id').on(table.taskId)],
);

/**
 * A person's one reaction to a task, in the task's space. The row id is `<task>:<author>`, so two devices that react
 * offline write the same row. The server stamps `authorId` and refuses a change from anyone but the author.
 */
export const reactions = sqliteTable(
	'reactions',
	{
		id: text('id').primaryKey(),
		userId: text('user_id').notNull(),
		taskId: text('task_id').notNull(),
		emoji: text('emoji').$type<ColumnValue<'reactions', 'emoji'>>().notNull(),
		authorId: text('author_id').notNull(),
		createdAt: millis('created_at').notNull(),
	},
	table => [index('reactions_user_id').on(table.userId), index('reactions_task_id').on(table.taskId)],
);

/**
 * When this user last read a task's comments. It lives in the reader's own space, also for a task in a space shared
 * with them, so each user keeps their own read state and only the reader syncs it. Every user shares the one
 * database, so the row's id is `<reader>:<task>`; the domain keys a read by the task (`rowIdOf` in `shared/rows.ts`).
 */
export const reads = sqliteTable(
	'reads',
	{
		id: text('id').primaryKey(),
		userId: text('user_id').notNull(),
		readAt: millis('read_at').notNull(),
	},
	table => [index('reads_user_id').on(table.userId)],
);

/** The one settings record per user. Its row id is the user's id, and the domain's `SETTINGS_ID`. It cannot be deleted. */
export const settings = sqliteTable(
	'settings',
	{
		id: text('id').primaryKey(),
		userId: text('user_id').notNull(),
		/** IANA name. The server needs it to compute notification times. */
		timeZone: text('time_zone'),
		/** `native` or `elevenlabs`. Offline sessions still use native. */
		dictation: text('dictation', { enum: DICTATION_CHOICES })
			.$type<ColumnValue<'settings', 'dictation'>>()
			.notNull()
			.default('native'),
		/** How Ramble reads speech: `smart` (Gemini) or `commands` (spoken cues only). Toggled in the Ramble drawer. */
		rambleMode: text('ramble_mode', { enum: RAMBLE_MODES })
			.$type<ColumnValue<'settings', 'rambleMode'>>()
			.notNull()
			.default('smart'),
		/** The quick add buttons pinned to the chip row, in row order. The `+` menu lists the rest. */
		quickAddButtons: json('quick_add_buttons')
			.$type<ColumnValue<'settings', 'quickAddButtons'>>()
			.notNull()
			.default(DEFAULT_QUICK_ADD_BUTTONS),
	},
	table => [index('settings_user_id').on(table.userId)],
);

/**
 * What a guest may see in another user's space, one row per entity, recomputed by the server from the owner's
 * shares with `scopeOf`. A guest's pulls carry exactly the rows these name, and `role` says which they may edit.
 */
export const access = sqliteTable(
	'access',
	{
		/** `<grantee>:<kind>:<entityId>`. */
		id: text('id').primaryKey(),
		grantee: text('grantee').notNull(),
		owner: text('owner').notNull(),
		kind: text('kind', { enum: ACCESS_KINDS }).notNull(),
		entityId: text('entity_id').notNull(),
		role: text('role', { enum: ROLES }).$type<ColumnValue<'access', 'role'>>().notNull(),
	},
	table => [index('access_grantee').on(table.grantee), index('access_owner').on(table.owner)],
);

export const ENTITY_TABLES = {
	project: projects,
	section: sections,
	label: labels,
	task: tasks,
	comment: comments,
	reaction: reactions,
	read: reads,
	settings,
} as const satisfies Record<Kind, unknown>;

/** The tables sync-engine syncs, in every client's local database, in `KINDS` order. */
export const SYNCED_TABLES = { ...ENTITY_TABLES, access } as const;

/**
 * Every write the server applied, for activity and for the apps behind a task: the fields it set, who sent it, the
 * app it came from, and when. `op_id` is the client's id for the write, unique per space, so a retried batch inserts
 * no second row. Clients never read it.
 */
export const log = sqliteTable(
	'log',
	{
		seq: integer('seq').primaryKey({ autoIncrement: true }),
		userId: text('user_id').notNull(),
		opId: text('op_id'),
		kind: text('kind', { enum: KINDS }).notNull(),
		id: text('id').notNull(),
		op: text('op', { enum: ['put', 'patch', 'delete'] }).notNull(),
		fields: json('fields').$type<ColumnValue<'log', 'fields'>>().notNull(),
		actor: text('actor').notNull().default(SERVER_ACTOR),
		/** Null for rows from before the server recorded apps. */
		client: json('client').$type<ColumnValue<'log', 'client'>>(),
		at: millis('at').notNull(),
	},
	table => [
		// In write order, so a task's first and latest rows are each one probe and its activity needs no sort. Ids are
		// unique across spaces, so it also finds which space last held a row that is gone.
		index('log_entity').on(table.kind, table.id, table.seq),
		uniqueIndex('log_op').on(table.userId, table.opId),
		// A webhook reads its space's rows after its cursor.
		index('log_user_seq').on(table.userId, table.seq),
		// Covers each task's first and latest rows for the agent API's view, which otherwise walked every space's task log.
		index('log_user_task').on(table.userId, table.kind, table.id, table.seq),
		// Every source key a task held, deleted tasks' included, so a memo's re-sent task is found without a scan.
		index('log_source_key')
			.on(table.userId, sql`(${bare('fields')} ->> '$.sourceKey')`)
			.where(sql`${bare('kind')} = 'task' and ${bare('fields')} ->> '$.sourceKey' is not null`),
		// A task's comments, for its activity.
		index('log_comment_task')
			.on(table.userId, sql`(${bare('fields')} ->> '$.taskId')`)
			.where(sql`${bare('kind')} = 'comment' and ${bare('op')} = 'put'`),
	],
);

/**
 * An install's Web Push subscription and what the cron still owes it. `deliveredThrough` is when the cron last
 * delivered to it, or when it subscribed. `nextAt` is the earliest pending notification, which the cron selects on.
 * `subscribedAt` is when its endpoint was first registered, which tells a fresh FCM token's early 410 from expiry.
 */
export const push = sqliteTable(
	'push',
	{
		userId: text('user_id').notNull(),
		deviceId: text('device_id').notNull(),
		subscription: json('subscription').$type<ColumnValue<'push', 'subscription'>>().notNull(),
		notifications: json('notifications').$type<ColumnValue<'push', 'notifications'>>().notNull(),
		deliveredThrough: millis('delivered_through').notNull(),
		subscribedAt: millis('subscribed_at').notNull(),
		nextAt: millis('next_at'),
	},
	table => [primaryKey({ columns: [table.userId, table.deviceId] }), index('push_next_at').on(table.nextAt)],
);

/** Ramble audio seconds one user streamed on `day`, a date key in the account's time zone. */
export const rambleUsage = sqliteTable(
	'ramble_usage',
	{
		userId: text('user_id').notNull(),
		day: text('day').notNull(),
		seconds: real('seconds').notNull(),
	},
	table => [primaryKey({ columns: [table.userId, table.day] })],
);

/**
 * Access the owner grants to their space, or to one project, label, or task in it. A null `grantee` is a public link,
 * always `view`, whose `id` is the secret in its token. Revoking deletes the row. `targetId` is empty for `space`.
 */
export const shares = sqliteTable(
	'shares',
	{
		userId: text('user_id').notNull(),
		id: text('id').notNull(),
		targetKind: text('target_kind', { enum: SHARE_TARGET_KINDS })
			.$type<ColumnValue<'shares', 'targetKind'>>()
			.notNull(),
		targetId: text('target_id').notNull(),
		grantee: text('grantee'),
		role: text('role', { enum: ROLES }).$type<ColumnValue<'shares', 'role'>>().notNull(),
		createdAt: millis('created_at').notNull(),
	},
	table => [primaryKey({ columns: [table.userId, table.id] }), index('shares_grantee').on(table.grantee)],
);

/**
 * An API token, kept by its owner. It acts as the owner's AI account `aiUserId`, or as the owner when `aiUserId` is the
 * owner's own id (a personal token). Only the secret's SHA-256 is stored.
 */
export const apiTokens = sqliteTable(
	'api_tokens',
	{
		userId: text('user_id').notNull(),
		id: text('id').notNull(),
		aiUserId: text('ai_user_id').notNull(),
		name: text('name').notNull(),
		tokenHash: text('token_hash').notNull().unique(),
		createdAt: millis('created_at').notNull(),
	},
	table => [primaryKey({ columns: [table.userId, table.id] })],
);

/**
 * A URL the minute cron POSTs to when a human adds a task or a comment in the space, such as a T3 Code webhook task
 * that wakes an agent. `cursor` is the last `log.seq` the hook has been told about: the log is the outbox, so a failed
 * POST leaves the cursor and the next run sends the same events again. Empty `projectIds` watches the whole space,
 * non-empty `sectionIds` narrows it to tasks whose root sits in one of those sections (whose projects `projectIds`
 * holds), and non-empty `excludeSectionIds` skips tasks whose root sits in one of those sections while keeping
 * unsectioned tasks and other sections.
 * `secret` signs each body, so it is stored as is. `retryThrough` freezes the end of a failed delivery's range, so its
 * retries carry the same events and `id`. `failingSince` is when the current run of failures began, and a hook failing
 * for a day, or answered 404 or 410, gets `disabledAt` and is skipped until it is registered again.
 */
export const webhooks = sqliteTable(
	'webhooks',
	{
		userId: text('user_id').notNull(),
		id: text('id').notNull(),
		url: text('url').notNull(),
		secret: text('secret').notNull(),
		projectIds: json('project_ids').$type<ColumnValue<'webhooks', 'projectIds'>>().notNull().default([]),
		sectionIds: json('section_ids').$type<ColumnValue<'webhooks', 'sectionIds'>>().notNull().default([]),
		excludeSectionIds: json('exclude_section_ids')
			.$type<ColumnValue<'webhooks', 'excludeSectionIds'>>()
			.notNull()
			.default([]),
		createdBy: text('created_by').notNull(),
		createdAt: millis('created_at').notNull(),
		cursor: integer('cursor').notNull(),
		retryThrough: integer('retry_through'),
		deliveredAt: millis('delivered_at'),
		failingSince: millis('failing_since'),
		lastError: text('last_error'),
		disabledAt: millis('disabled_at'),
		nextAt: millis('next_at'),
	},
	table => [
		primaryKey({ columns: [table.userId, table.id] }),
		uniqueIndex('webhooks_url').on(table.userId, table.url),
		index('webhooks_next_at')
			.on(table.nextAt)
			.where(sql`${bare('next_at')} is not null and ${bare('disabled_at')} is null`),
	],
);

/**
 * Materialized first/latest client stamps for live tasks, maintained transactionally with task writes so agent views
 * never scan or seek `log`. Never synced.
 */
export const taskClients = sqliteTable(
	'task_clients',
	{
		owner: text('owner').notNull(),
		taskId: text('task_id').notNull(),
		createdClient: json('created_client').$type<ColumnValue<'taskClients', 'createdClient'>>(),
		createdAt: millis('created_at').notNull(),
		editedClient: json('edited_client').$type<ColumnValue<'taskClients', 'editedClient'>>(),
		editedAt: millis('edited_at').notNull(),
	},
	table => [primaryKey({ columns: [table.owner, table.taskId] })],
);

/**
 * Inverted index of attachment ids listed by live tasks, maintained transactionally with task writes so guest
 * attachment authorization and orphan sweeps never scan `tasks.images` JSON. Never synced.
 */
export const taskAttachments = sqliteTable(
	'task_attachments',
	{
		owner: text('owner').notNull(),
		attachmentId: text('attachment_id').notNull(),
		taskId: text('task_id').notNull(),
	},
	table => [
		primaryKey({ columns: [table.owner, table.attachmentId, table.taskId] }),
		index('task_attachments_task').on(table.taskId),
	],
);

/**
 * Attachments whose bytes sit in the bucket while no task lists their id, never synced. `orphanedAt` is when a sweep
 * first saw that; a later sweep deletes the bytes after a grace period, and the row with them.
 */
export const orphans = sqliteTable(
	'orphans',
	{
		userId: text('user_id').notNull(),
		id: text('id').notNull(),
		orphanedAt: millis('orphaned_at').notNull(),
	},
	table => [primaryKey({ columns: [table.userId, table.id] })],
);

/**
 * Everyone a node names: the owner's AI accounts, which live here alone, and the humans it has met, whose name it
 * keeps from the account service: the owner, each person shared with, and whoever signed a request. Never synced.
 */
export const people = sqliteTable('people', {
	id: text('id').primaryKey(),
	name: text('name').notNull(),
	kind: text('kind', { enum: ACTOR_KINDS }).notNull().default('human'),
	/** An AI account's owner, the node's. Null for a human. */
	ownerId: text('owner_id'),
});

/** Server-wide settings toggled in the database without a redeploy, never synced. */
export const serverConfig = sqliteTable('server_config', {
	key: text('key').primaryKey(),
	value: text('value').notNull(),
});

type Row<T extends { $inferSelect: object }> = Omit<T['$inferSelect'], 'userId'>;

export type LogRow = Row<typeof log>;
export type RambleUsage = Row<typeof rambleUsage>;
export type ShareRow = Row<typeof shares>;
export type AccessRow = typeof access.$inferSelect;
