import { Database } from 'bun:sqlite';
import { and, eq, inArray, isNotNull, isNull, lte, min, notExists, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import { bunSqlite } from 'sync-engine/bun-sqlite';
import { access, log, push, reactions, taskAttachments, tasks, webhooks } from '../shared/db/schema';
import type { Db } from '../server/src/db/sqlite';
import { openStore } from '../server/src/db/store';
import { seenBy } from '../server/src/space';

type Check = {
	name: string;
	sql: string;
	params: unknown[];
	require: RegExp[];
	forbid?: RegExp[];
};

function explain(sqlite: Database, query: string, params: unknown[]): string[] {
	const rows = sqlite.query(`EXPLAIN QUERY PLAN ${query}`).all(...(params as never[])) as { detail: string }[];
	return rows.map(row => row.detail);
}

function seedAndCheck(label: string, setup: (sqlite: Database) => { db: Db }) {
	const sqlite = new Database(':memory:');
	const { db } = setup(sqlite);
	const owner = 'user-owner';
	const guest = 'user-guest';
	const taskId = 'task-1';
	const attachmentId = 'att-1';

	// Seed realistic rows so SQLite's planner uses indexes rather than tiny-table shortcuts.
	sqlite.exec('BEGIN');
	for (let i = 0; i < 60; i++) {
		const id = i === 0 ? taskId : `task-${i + 1}`;
		sqlite
			.query('INSERT INTO tasks (id, user_id, title, images, created_at) VALUES (?, ?, ?, ?, ?)')
			.run(id, owner, `Task ${i}`, i === 0 ? JSON.stringify([{ id: attachmentId, width: 10, height: 10 }]) : '[]', i);
		sqlite
			.query('INSERT INTO log (user_id, kind, id, op, fields, actor, at) VALUES (?, ?, ?, ?, ?, ?, ?)')
			.run(owner, 'task', id, 'put', '{}', owner, i);
		sqlite
			.query('INSERT INTO log (user_id, kind, id, op, fields, actor, at) VALUES (?, ?, ?, ?, ?, ?, ?)')
			.run(owner, 'task', id, 'patch', '{}', owner, i + 100);
		sqlite
			.query('INSERT INTO access (id, grantee, owner, kind, entity_id, role) VALUES (?, ?, ?, ?, ?, ?)')
			.run(`${guest}:task:${id}`, guest, owner, 'task', id, i === 0 ? 'edit' : 'view');
		sqlite
			.query('INSERT INTO task_attachments (owner, attachment_id, task_id) VALUES (?, ?, ?)')
			.run(owner, i === 0 ? attachmentId : `att-${i + 1}`, id);
		sqlite
			.query('INSERT INTO reactions (id, user_id, task_id, emoji, author_id, created_at) VALUES (?, ?, ?, ?, ?, ?)')
			.run(`${id}:${owner}`, owner, id, '👍', owner, i);
		sqlite
			.query(
				'INSERT INTO push (user_id, device_id, subscription, notifications, delivered_through, subscribed_at, next_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
			)
			.run(owner, `dev-${i}`, '{}', '[]', 0, 0, i === 0 ? 1000 : i < 5 ? 50_000 + i : null);
		sqlite
			.query(
				'INSERT INTO webhooks (user_id, id, url, secret, created_by, created_at, cursor, next_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
			)
			.run(owner, `wh-${i}`, `https://hooks.example/${i}`, 'sec', owner, 0, 0, i === 0 ? 1000 : null);
	}
	sqlite.exec('COMMIT');
	sqlite.exec('ANALYZE');

	const sight = { kind: 'rows' as const, grantee: guest };
	const getAttachment = db
		.select({ taskId: taskAttachments.taskId })
		.from(taskAttachments)
		.where(
			and(
				eq(taskAttachments.owner, owner),
				eq(taskAttachments.attachmentId, attachmentId),
				seenBy(db, sight, owner, taskAttachments.taskId),
			),
		)
		.limit(1)
		.toSQL();

	const prefix = `${guest}:task:`;
	const edits = db
		.select({ one: sql`1` })
		.from(access)
		.where(
			and(
				eq(access.id, sql`${prefix} || ${taskAttachments.taskId}`),
				eq(access.grantee, guest),
				eq(access.owner, owner),
				eq(access.kind, 'task'),
				eq(access.entityId, taskAttachments.taskId),
				eq(access.role, 'edit'),
			),
		);
	const putAttachment = db
		.select({ taskId: taskAttachments.taskId })
		.from(taskAttachments)
		.where(and(eq(taskAttachments.owner, owner), eq(taskAttachments.attachmentId, attachmentId), notExists(edits)))
		.limit(1)
		.toSQL();

	const seesTaskQuery = db
		.select({ id: tasks.id })
		.from(tasks)
		.where(and(eq(tasks.userId, owner), eq(tasks.id, taskId), seenBy(db, sight, owner, tasks.id)))
		.toSQL();

	const first = alias(log, 'first_row');
	const latest = alias(log, 'latest_row');
	const ends = db
		.select({
			id: tasks.id,
			first: sql<number | null>`(
				SELECT l.seq FROM log l
				WHERE l.user_id = ${owner} AND l.kind = 'task' AND l.id = "tasks"."id"
				ORDER BY l.seq ASC LIMIT 1
			)`.as('first'),
			last: sql<number | null>`(
				SELECT l.seq FROM log l
				WHERE l.user_id = ${owner} AND l.kind = 'task' AND l.id = "tasks"."id"
				ORDER BY l.seq DESC LIMIT 1
			)`.as('last'),
		})
		.from(tasks)
		.where(and(eq(tasks.userId, owner), inArray(tasks.id, [taskId, 'task-2'])))
		.as('ends');
	const clientsQuery = db
		.select({
			id: ends.id,
			created: { client: first.client, at: first.at },
			edited: { client: latest.client, at: latest.at },
		})
		.from(ends)
		.innerJoin(first, eq(first.seq, ends.first))
		.innerJoin(latest, eq(latest.seq, ends.last))
		.toSQL();

	const reactionsQuery = db
		.select()
		.from(reactions)
		.where(and(eq(reactions.userId, owner), inArray(reactions.taskId, [taskId, 'task-2'])))
		.toSQL();

	const duePushQuery = db.selectDistinct({ owner: push.userId }).from(push).where(lte(push.nextAt, 2000)).toSQL();
	const minPushQuery = db
		.select({ nextAt: min(push.nextAt) })
		.from(push)
		.where(isNotNull(push.nextAt))
		.toSQL();
	const dueWebhooksQuery = db
		.select({ userId: webhooks.userId, id: webhooks.id })
		.from(webhooks)
		.where(and(isNull(webhooks.disabledAt), lte(webhooks.nextAt, 2000)))
		.toSQL();
	const minWebhooksQuery = db
		.select({ nextAt: min(webhooks.nextAt) })
		.from(webhooks)
		.where(and(isNotNull(webhooks.nextAt), isNull(webhooks.disabledAt)))
		.toSQL();
	const sweepQuery = db
		.selectDistinct({ owner: taskAttachments.owner, attachmentId: taskAttachments.attachmentId })
		.from(taskAttachments)
		.toSQL();

	const checks: Check[] = [
		{
			name: 'authorizeImages GET uses task_attachments PK + access PK',
			sql: getAttachment.sql,
			params: getAttachment.params,
			require: [
				/SEARCH task_attachments USING COVERING INDEX/,
				/SEARCH access (?:EXISTS )?USING INDEX sqlite_autoindex_access_1/,
			],
			forbid: [/SCAN tasks/, /json_each/, /SEARCH access USING INDEX access_/],
		},
		{
			name: 'authorizeImages PUT uses task_attachments PK + access PK',
			sql: putAttachment.sql,
			params: putAttachment.params,
			require: [
				/SEARCH task_attachments USING COVERING INDEX/,
				/SEARCH access (?:EXISTS )?USING INDEX sqlite_autoindex_access_1/,
			],
			forbid: [/SCAN tasks/, /json_each/, /SEARCH access USING INDEX access_/],
		},
		{
			name: 'seesTask uses tasks PK + access PK',
			sql: seesTaskQuery.sql,
			params: seesTaskQuery.params,
			require: [
				/SEARCH tasks USING INDEX sqlite_autoindex_tasks_1/,
				/SEARCH access (?:EXISTS )?USING INDEX sqlite_autoindex_access_1/,
			],
			forbid: [/SCAN tasks/, /SCAN access/],
		},
		{
			name: 'clientsOf uses log_user_task covering seeks + log PK',
			sql: clientsQuery.sql,
			params: clientsQuery.params,
			require: [
				/SEARCH tasks USING INDEX sqlite_autoindex_tasks_1/,
				/SEARCH l USING COVERING INDEX log_user_task/,
				/SEARCH first_row USING INTEGER PRIMARY KEY/,
				/SEARCH latest_row USING INTEGER PRIMARY KEY/,
			],
			forbid: [/SCAN log/, /USE TEMP B-TREE FOR GROUP BY/],
		},
		{
			name: 'reactionsOf uses reactions_task_id index',
			sql: reactionsQuery.sql,
			params: reactionsQuery.params,
			require: [/SEARCH reactions USING INDEX reactions_task_id/],
			forbid: [/SCAN reactions/],
		},
		{
			name: 'deliverDue uses push_next_at index',
			sql: duePushQuery.sql,
			params: duePushQuery.params,
			require: [/SEARCH push USING INDEX push_next_at/],
			forbid: [/SCAN push/],
		},
		{
			name: 'deliveryHorizon push min(next_at) uses push_next_at covering index',
			sql: minPushQuery.sql,
			params: minPushQuery.params,
			require: [/SEARCH push USING COVERING INDEX push_next_at/],
			forbid: [/SCAN push/],
		},
		{
			name: 'deliverWebhooks uses webhooks_next_at partial index',
			sql: dueWebhooksQuery.sql,
			params: dueWebhooksQuery.params,
			require: [/SEARCH webhooks USING INDEX webhooks_next_at/],
			forbid: [/SCAN webhooks/],
		},
		{
			name: 'deliveryHorizon webhooks min(next_at) uses webhooks_next_at partial index',
			sql: minWebhooksQuery.sql,
			params: minWebhooksQuery.params,
			require: [/SEARCH webhooks USING (?:COVERING )?INDEX webhooks_next_at/],
			forbid: [/SCAN webhooks/],
		},
		{
			name: 'sweepImages scans only task_attachments covering PK index',
			sql: sweepQuery.sql,
			params: sweepQuery.params,
			require: [/SCAN task_attachments USING COVERING INDEX/],
			forbid: [/SCAN tasks/, /json_array_length/],
		},
	];

	let failures = 0;
	for (const check of checks) {
		const plan = explain(sqlite, check.sql, check.params);
		const joined = plan.join('\n');
		const missing = check.require.filter(pattern => !pattern.test(joined));
		const forbidden = (check.forbid ?? []).filter(pattern => pattern.test(joined));
		if (missing.length || forbidden.length) {
			failures++;
			console.error(`FAIL [${label}] ${check.name}`);
			console.error(`  Plan:\n    ${plan.join('\n    ')}`);
			if (missing.length) console.error(`  Missing: ${missing.map(String).join(', ')}`);
			if (forbidden.length) console.error(`  Forbidden: ${forbidden.map(String).join(', ')}`);
		}
	}
	sqlite.close();
	if (failures) process.exit(1);
	console.log(`db:check [${label}]: ${checks.length} queries verified`);
}

seedAndCheck('fresh', sqlite => {
	const db = drizzle(sqlite) as unknown as Db;
	openStore(db, bunSqlite(sqlite));
	return { db };
});

seedAndCheck('upgraded-from-legacy', sqlite => {
	// Simulate a pre-migration database with legacy `_schema_fingerprint` and `webhooks` without `next_at`.
	sqlite.exec(`
		CREATE TABLE _schema_fingerprint (fingerprint TEXT NOT NULL);
		INSERT INTO _schema_fingerprint (fingerprint) VALUES ('legacy-fp');
		CREATE TABLE webhooks (
			user_id TEXT NOT NULL,
			id TEXT NOT NULL,
			url TEXT NOT NULL,
			secret TEXT NOT NULL,
			project_ids TEXT NOT NULL DEFAULT '[]',
			section_ids TEXT NOT NULL DEFAULT '[]',
			created_by TEXT NOT NULL,
			created_at INTEGER NOT NULL,
			cursor INTEGER NOT NULL,
			retry_through INTEGER,
			delivered_at INTEGER,
			failing_since INTEGER,
			last_error TEXT,
			disabled_at INTEGER,
			PRIMARY KEY (user_id, id)
		);
	`);
	const db = drizzle(sqlite) as unknown as Db;
	openStore(db, bunSqlite(sqlite));
	const leftover = sqlite.query("SELECT 1 FROM sqlite_master WHERE name = '_schema_fingerprint'").all();
	if (leftover.length) {
		console.error('FAIL [upgraded-from-legacy] _schema_fingerprint was not dropped');
		process.exit(1);
	}
	return { db };
});
