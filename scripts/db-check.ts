import { Database } from 'bun:sqlite';
import { and, desc, eq, inArray, isNotNull, isNull, lte, min, notExists, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import { bunSqlite } from 'sync-engine/bun-sqlite';
import { access, push, reactions, shares, taskAttachments, taskClients, tasks, webhooks } from '../shared/db/schema';
import type { Db } from '../server/src/db/sqlite';
import { openStore } from '../server/src/db/store';
import { storedSession } from '../server/src/live';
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

/**
 * Verifies SQLite query plans on both un-analyzed databases (matching production Cloudflare Durable Objects, which
 * never run `ANALYZE`) and analyzed databases, using production-scale row counts and full chunk sizes (90 IDs).
 */
function seedAndCheck(label: string, setup: (sqlite: Database) => { db: Db }) {
	const sqlite = new Database(':memory:');
	const { db } = setup(sqlite);
	const owner = 'user-owner';
	const otherOwner = 'user-other';
	const guest = 'user-guest';
	const foreignAi = 'user-foreign-ai';
	const taskId = 'task-1';
	const attachmentId = 'att-1';

	sqlite.exec('BEGIN');
	for (let i = 0; i < 700; i++) {
		const rowOwner = i < 500 ? owner : otherOwner;
		const id = i === 0 ? taskId : `task-${i + 1}`;
		const open = i < 80;
		const foreign = i === 0;
		sqlite
			.query(
				'INSERT INTO tasks (id, user_id, project_id, title, images, created_at, completed_at, created_by, completed_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
			)
			.run(
				id,
				rowOwner,
				`project-${(i % 5) + 1}`,
				`Task ${i}`,
				i === 0 ? JSON.stringify([{ id: attachmentId, width: 10, height: 10 }]) : '[]',
				i,
				open ? null : i + 1000,
				foreign ? foreignAi : rowOwner,
				open ? null : foreign ? foreignAi : rowOwner,
			);
		sqlite
			.query('INSERT INTO log (user_id, kind, id, op, fields, actor, at) VALUES (?, ?, ?, ?, ?, ?, ?)')
			.run(rowOwner, 'task', id, 'put', '{}', rowOwner, i);
		sqlite
			.query('INSERT INTO log (user_id, kind, id, op, fields, actor, at) VALUES (?, ?, ?, ?, ?, ?, ?)')
			.run(rowOwner, 'task', id, 'patch', '{}', rowOwner, i + 100);
		sqlite
			.query(
				'INSERT INTO task_clients (owner, task_id, created_client, created_at, edited_client, edited_at) VALUES (?, ?, ?, ?, ?, ?)',
			)
			.run(rowOwner, id, null, i, null, i + 100);
		sqlite
			.query('INSERT INTO access (id, grantee, owner, kind, entity_id, role) VALUES (?, ?, ?, ?, ?, ?)')
			.run(`${guest}:task:${id}`, guest, rowOwner, 'task', id, i === 0 ? 'edit' : 'view');
		sqlite
			.query('INSERT INTO task_attachments (owner, attachment_id, task_id) VALUES (?, ?, ?)')
			.run(rowOwner, i === 0 ? attachmentId : `att-${i + 1}`, id);
		if (i < 300) {
			const grantee = i === 0 ? guest : i < 40 ? `grantee-${i}` : null;
			sqlite
				.query(
					'INSERT INTO shares (user_id, id, target_kind, target_id, grantee, role, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
				)
				.run(rowOwner, `share-${i}`, 'task', id, grantee, 'view', i);
		}
		sqlite
			.query('INSERT INTO reactions (id, user_id, task_id, emoji, author_id, created_at) VALUES (?, ?, ?, ?, ?, ?)')
			.run(`${id}:${rowOwner}`, rowOwner, id, '👍', rowOwner, i);
		if (i < 60) {
			sqlite
				.query(
					'INSERT INTO push (user_id, device_id, subscription, notifications, delivered_through, subscribed_at, next_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
				)
				.run(rowOwner, `dev-${i}`, '{}', '[]', 0, 0, i === 0 ? 1000 : i < 5 ? 50_000 + i : null);
			sqlite
				.query(
					'INSERT INTO webhooks (user_id, id, url, secret, created_by, created_at, cursor, next_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
				)
				.run(rowOwner, `wh-${i}`, `https://hooks.example/${i}`, 'sec', rowOwner, 0, 0, i === 0 ? 1000 : null);
		}
	}
	sqlite.exec('COMMIT');

	const chunk90 = Array.from({ length: 90 }, (_, i) => (i === 0 ? taskId : `task-${i + 1}`));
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

	const clientsChunkQuery = db
		.select()
		.from(taskClients)
		.where(and(eq(taskClients.owner, owner), inArray(taskClients.taskId, chunk90)))
		.toSQL();

	const clientsWholeQuery = db.select().from(taskClients).where(eq(taskClients.owner, owner)).toSQL();

	const reactionsChunkQuery = db
		.select()
		.from(reactions)
		.where(and(sql`+${reactions.userId} = ${owner}`, inArray(reactions.taskId, chunk90)))
		.toSQL();

	const openTasksQuery = db
		.select()
		.from(tasks)
		.where(and(eq(tasks.userId, owner), isNull(tasks.completedAt)))
		.toSQL();

	const ancestorsChunkQuery = db
		.select()
		.from(tasks)
		.where(and(sql`+${tasks.userId} = ${owner}`, inArray(tasks.id, chunk90)))
		.toSQL();

	const familyChildrenQuery = db
		.select()
		.from(tasks)
		.where(and(eq(tasks.userId, owner), inArray(tasks.parentId, chunk90)))
		.toSQL();

	const newestTaskQuery = db
		.select()
		.from(tasks)
		.where(eq(tasks.userId, owner))
		.orderBy(desc(tasks.createdAt))
		.limit(1)
		.toSQL();

	const peopleSharesQuery = db
		.select({ grantee: shares.grantee })
		.from(shares)
		.where(and(sql`+${shares.userId} = ${owner}`, inArray(shares.grantee, [foreignAi, guest])))
		.toSQL();

	const peopleForeignCreatorQuery = db
		.select({ id: tasks.id })
		.from(tasks)
		.where(
			and(
				eq(tasks.userId, owner),
				eq(tasks.createdBy, foreignAi),
				sql`${tasks.createdBy} is not null and ${tasks.createdBy} != ${tasks.userId}`,
			),
		)
		.limit(1)
		.toSQL();

	const peopleForeignCompleterQuery = db
		.select({ id: tasks.id })
		.from(tasks)
		.where(
			and(
				eq(tasks.userId, owner),
				eq(tasks.completedBy, foreignAi),
				sql`${tasks.completedBy} is not null and ${tasks.completedBy} != ${tasks.userId}`,
			),
		)
		.limit(1)
		.toSQL();

	const peopleSharedForeignCreatorQuery = db
		.select({ id: tasks.id })
		.from(tasks)
		.innerJoin(
			access,
			and(
				eq(access.id, sql`${prefix} || ${tasks.id}`),
				eq(access.grantee, guest),
				eq(access.kind, 'task'),
				eq(access.entityId, tasks.id),
			),
		)
		.where(
			and(
				eq(tasks.userId, owner),
				eq(tasks.createdBy, foreignAi),
				sql`${tasks.createdBy} is not null and ${tasks.createdBy} != ${tasks.userId}`,
			),
		)
		.limit(1)
		.toSQL();

	const storedSessionQuery = storedSession(db, 'session', 2000).toSQL();
	const duePushQuery = db.select({ owner: push.userId }).from(push).where(lte(push.nextAt, 2000)).toSQL();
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
				/SEARCH access (?:EXISTS )?USING (?:INDEX sqlite_autoindex_access_1|PRIMARY KEY)/,
			],
			forbid: [/SCAN tasks/, /json_each/, /SEARCH access USING INDEX access_/],
		},
		{
			name: 'authorizeImages PUT uses task_attachments PK + access PK',
			sql: putAttachment.sql,
			params: putAttachment.params,
			require: [
				/SEARCH task_attachments USING COVERING INDEX/,
				/SEARCH access (?:EXISTS )?USING (?:INDEX sqlite_autoindex_access_1|PRIMARY KEY)/,
			],
			forbid: [/SCAN tasks/, /json_each/, /SEARCH access USING INDEX access_/],
		},
		{
			name: 'seesTask uses tasks PK + access PK',
			sql: seesTaskQuery.sql,
			params: seesTaskQuery.params,
			require: [
				/SEARCH tasks USING (?:INDEX sqlite_autoindex_tasks_1|PRIMARY KEY)/,
				/SEARCH access (?:EXISTS )?USING (?:INDEX sqlite_autoindex_access_1|PRIMARY KEY)/,
			],
			forbid: [/SCAN tasks/, /SCAN access/],
		},
		{
			name: 'clientsOf chunk (90 IDs) uses task_clients PK without scanning log or tasks',
			sql: clientsChunkQuery.sql,
			params: clientsChunkQuery.params,
			require: [/SEARCH task_clients USING INDEX sqlite_autoindex_task_clients_1 \(owner=\? AND task_id=\?\)/],
			forbid: [/SCAN /, /tasks/, /log/],
		},
		{
			name: 'clientsOf whole-space uses task_clients PK prefix',
			sql: clientsWholeQuery.sql,
			params: clientsWholeQuery.params,
			require: [/SEARCH task_clients USING INDEX sqlite_autoindex_task_clients_1 \(owner=\?\)/],
			forbid: [/SCAN task_clients/],
		},
		{
			name: 'reactionsOf chunk (90 IDs) uses reactions_task_id index',
			sql: reactionsChunkQuery.sql,
			params: reactionsChunkQuery.params,
			require: [/SEARCH reactions USING INDEX reactions_task_id/],
			forbid: [/SCAN reactions/, /reactions_user_id/],
		},
		{
			name: 'loadOpenTasks uses tasks_user_open partial index',
			sql: openTasksQuery.sql,
			params: openTasksQuery.params,
			require: [/SEARCH tasks USING INDEX tasks_user_open \(user_id=\? AND completed_at=\?\)/],
			forbid: [/SCAN tasks/, /tasks_user_created/, /tasks_source_key/],
		},
		{
			name: 'loadAncestors chunk (90 IDs) uses tasks PK',
			sql: ancestorsChunkQuery.sql,
			params: ancestorsChunkQuery.params,
			require: [/SEARCH tasks USING (?:INDEX sqlite_autoindex_tasks_1|PRIMARY KEY) \(id=\?\)/],
			forbid: [/SCAN tasks/, /tasks_user_created/, /tasks_source_key/],
		},
		{
			name: 'loadFamilies subtasks chunk (90 IDs) uses tasks_user_parent partial index',
			sql: familyChildrenQuery.sql,
			params: familyChildrenQuery.params,
			require: [/SEARCH tasks USING INDEX tasks_user_parent \(user_id=\? AND parent_id=\?\)/],
			forbid: [/SCAN tasks/, /tasks_user_created/, /tasks_source_key/],
		},
		{
			name: 'loadFamilies newest task is one probe of tasks_user_created',
			sql: newestTaskQuery.sql,
			params: newestTaskQuery.params,
			require: [/SEARCH tasks USING INDEX tasks_user_created \(user_id=\?\)/],
			forbid: [/SCAN tasks/, /TEMP B-TREE/],
		},
		{
			name: 'searchPeople shares lookup uses shares_grantee index',
			sql: peopleSharesQuery.sql,
			params: peopleSharesQuery.params,
			require: [/SEARCH shares USING INDEX shares_grantee/],
			forbid: [/SCAN shares/, /sqlite_autoindex_shares_1/],
		},
		{
			name: 'searchPeople foreign creator uses tasks_foreign_creator partial index',
			sql: peopleForeignCreatorQuery.sql,
			params: peopleForeignCreatorQuery.params,
			require: [/SEARCH tasks USING (?:COVERING )?INDEX tasks_foreign_creator/],
			forbid: [/SCAN tasks/, /tasks_source_key/, /tasks_user_created/],
		},
		{
			name: 'searchPeople foreign completer uses tasks_foreign_completer partial index',
			sql: peopleForeignCompleterQuery.sql,
			params: peopleForeignCompleterQuery.params,
			require: [/SEARCH tasks USING (?:COVERING )?INDEX tasks_foreign_completer/],
			forbid: [/SCAN tasks/, /tasks_source_key/, /tasks_user_created/],
		},
		{
			name: 'searchPeople shared foreign creator uses tasks_foreign_creator + access PK',
			sql: peopleSharedForeignCreatorQuery.sql,
			params: peopleSharedForeignCreatorQuery.params,
			require: [
				/SEARCH tasks USING (?:COVERING )?INDEX tasks_foreign_creator/,
				/SEARCH access USING (?:INDEX sqlite_autoindex_access_1|PRIMARY KEY)/,
			],
			forbid: [/SCAN tasks/, /SCAN access/, /access_grantee/],
		},
		{
			name: 'a sync socket’s session, read once per session per commit, is one key lookup',
			sql: storedSessionQuery.sql,
			params: storedSessionQuery.params,
			require: [/SEARCH session USING (?:INDEX sqlite_autoindex_session_1|PRIMARY KEY) \(id=\?\)/],
			forbid: [/SCAN session/, /session_userId_idx/],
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

	const runChecks = (phase: string) => {
		let failures = 0;
		for (const check of checks) {
			const plan = explain(sqlite, check.sql, check.params);
			const joined = plan.join('\n');
			const missing = check.require.filter(pattern => !pattern.test(joined));
			const forbidden = (check.forbid ?? []).filter(pattern => pattern.test(joined));
			if (missing.length || forbidden.length) {
				failures++;
				console.error(`FAIL [${label}/${phase}] ${check.name}`);
				console.error(`  Plan:\n    ${plan.join('\n    ')}`);
				if (missing.length) console.error(`  Missing: ${missing.map(String).join(', ')}`);
				if (forbidden.length) console.error(`  Forbidden: ${forbidden.map(String).join(', ')}`);
			}
		}
		if (failures) {
			sqlite.close();
			process.exit(1);
		}
	};

	runChecks('no-analyze');
	sqlite.exec('ANALYZE');
	runChecks('analyzed');
	sqlite.close();
	console.log(`db:check [${label}]: ${checks.length} queries verified (no-analyze + analyzed)`);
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
