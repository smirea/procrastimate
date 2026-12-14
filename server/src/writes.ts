import { and, eq } from 'drizzle-orm';
import type { SQLiteTable } from 'drizzle-orm/sqlite-core';
import type {
	PulledRow,
	ServerWrite,
	ServerWriter,
	SpaceHooks,
	SqlDriver,
	Values,
	View,
	Write,
} from 'sync-engine/core';
import type { Actor } from '../../shared/auth';
import { access, comments, ENTITY_TABLES, log, reactions, settings } from '../../shared/db/schema';
import { syncSchema } from '../../shared/db/sync';
import { fromWire, toWire } from '../../shared/db/wire';
import { newId } from '../../shared/id';
import type { Kind } from '../../shared/model';
import { KIND_OF, TABLE_OF, type SyncedTable } from '../../shared/kinds';
import { reactionIdOf } from '../../shared/reactions';
import { rowIdOf, sameValue, type RowWrite } from '../../shared/rows';
import { authorOnly, guestRefusal, type GuestRows, type StoredRow } from './scope';
import type { Fields } from '../../shared/snapshot';
import type { Client } from '../../shared/values';
import { recomputeAccess, touchesAccess } from './access';
import type { Db } from './db/sqlite';
import { purgeIfEmptied } from './purge';
import { replan, touchesPush } from './push';
import { deleteTaskAttachments, syncTaskAttachments } from './task-attachments';
import { deleteTaskClient, recordTaskClient } from './task-clients';
import { markWebhooksDue } from './webhooks';

/**
 * The server's rules for every row write, as sync-engine hooks. A device's sync and the agent API's commands reach the
 * same hooks, inside the engine's transaction, so a write and everything derived from it commit together. The Durable
 * Object runs one request at a time and its SQL is synchronous, so nothing here locks.
 *
 * `admit` decides each write: the space it lands in, whether the actor may write there (a guest's write is checked
 * against their `access` rows with `guestRefusal`), and the stamps the server owns (`createdBy`, `completedBy`,
 * `authorId`), whatever the client sent. `landed` logs the writes that counted with their actor and app, then
 * recomputes what derives from them: the push plan, the `access` rows, and the purge of an emptied space.
 */

export type SyncContext = {
	actor: Actor;
	client: Client;
	now: number;
	/** The engine client the writes came from, which names each write's op id; the agent API's have none. */
	clientId: string | null;
	/** Spaces whose owner's rights the actor holds: an AI account that manages them through the agent API. */
	manages: ReadonlySet<string>;
	/** Task ids whose creator the command reassigns, which only the agent API's owner or manager may ask for. */
	creators: ReadonlyMap<string, string>;
	/** What `admit` learned about each write it let through, by `table:id:seq`, for `landed`. */
	landing: Map<string, Landing>;
	/** The actor's `access` rows per space it wrote to as a guest, grown by the tasks a batch adds. */
	guestRows: Map<string, GuestRowsList>;
};

type GuestRowsList = Pick<typeof access.$inferSelect, 'kind' | 'entityId' | 'role'>[];
type Landing = { owner: string; kind: Kind; fields: Fields; before?: Fields };

export function syncContext(
	actor: Actor,
	client: Client,
	options: {
		now?: number;
		clientId?: string | null;
		manages?: Iterable<string>;
		creators?: ReadonlyMap<string, string>;
	} = {},
): SyncContext {
	return {
		actor,
		client,
		now: options.now ?? Date.now(),
		clientId: options.clientId ?? null,
		manages: new Set(options.manages ?? []),
		creators: options.creators ?? new Map(),
		landing: new Map(),
		guestRows: new Map(),
	};
}

/** The context of a reader that writes nothing, as a sync socket's is: `view` asks only who reads. */
export const readerContext = (reader: string): SyncContext =>
	syncContext(
		{ id: reader, name: '', kind: 'human', ownerId: null },
		{ kind: 'api', version: null, device: null, os: null, timeZone: null },
	);

const OTHER_NODE = 'Belongs on another node';
const NOT_SHARED = 'Not shared with you';

/** One write of a request: a device's carries its sequence, and the server's own write one per row. */
const key = (write: Pick<Write, 'table' | 'id' | 'seq'>) => `${write.table}:${write.id}:${write.seq}`;
const tableOf = (kind: Kind) => ENTITY_TABLES[kind] as SQLiteTable;

type StoredEntity = Fields & { userId: string };

function stored(db: Db, kind: Kind, id: string): StoredEntity | undefined {
	const table = ENTITY_TABLES[kind];
	return db.select().from(table).where(eq(table.id, id)).get() as StoredEntity | undefined;
}

function guestRows(db: Db, ctx: SyncContext, owner: string): GuestRowsList {
	let rows = ctx.guestRows.get(owner);
	if (!rows) {
		rows = db
			.select({ kind: access.kind, entityId: access.entityId, role: access.role })
			.from(access)
			.where(and(eq(access.grantee, ctx.actor.id), eq(access.owner, owner)))
			.all();
		ctx.guestRows.set(owner, rows);
	}
	return rows;
}

const without = (fields: Fields, ...names: string[]) =>
	Object.fromEntries(Object.entries(fields).filter(([name]) => !names.includes(name)));

/**
 * `completedBy` follows `completedAt`, a recurring roll included through `lastCompletedAt`: the actor when either
 * moves, null when `completedAt` clears, and otherwise what the row holds.
 */
function completedBy(actor: string, fields: Fields, before: StoredEntity | undefined): string | null {
	const prior = before ?? { completedAt: null, lastCompletedAt: null, completedBy: null };
	if ('completedAt' in fields && fields.completedAt !== prior.completedAt) {
		return fields.completedAt === null ? null : actor;
	}
	if ('lastCompletedAt' in fields && fields.lastCompletedAt !== prior.lastCompletedAt) return actor;
	return (prior.completedBy as string | null) ?? null;
}

/** The per-user kinds: always the actor's own, and their row ids name the actor. */
function admitOwn(
	db: Db,
	ctx: SyncContext,
	kind: 'read' | 'settings',
	write: Write,
	fields: Fields,
): Fields | string | null {
	const actor = ctx.actor.id;
	if (kind === 'settings') {
		if (write.id !== rowIdOf('settings', '', actor)) return 'Settings belong to their user';
		if (write.op === 'delete') return 'Settings cannot be deleted';
		// The server made the row at sign-up; a client's put only fills it in when it is missing.
		if (write.op === 'put' && db.select({ id: settings.id }).from(settings).where(eq(settings.id, write.id)).get()) {
			return null;
		}
	} else if (!write.id.startsWith(`${actor}:`)) {
		return 'Read markers belong to their reader';
	}
	return write.op === 'put' ? { ...fields, userId: actor } : without(fields, 'userId');
}

function admitEntity(
	db: Db,
	node: string,
	ctx: SyncContext,
	kind: Kind,
	write: Write,
	fields: Fields,
): Fields | string | null {
	const actor = ctx.actor.id;
	const before = stored(db, kind, write.id);
	// Already gone: the device's tombstone comes back with the response, and nothing derives from a row that is not here.
	if (write.op === 'delete' && !before) return null;
	const owner = before?.userId ?? (write.op === 'put' ? String(fields.userId) : node);
	let next = write.op === 'put' ? fields : without(fields, 'userId');

	if (owner !== actor && !ctx.manages.has(owner)) {
		const rows = guestRows(db, ctx, owner);
		if (!rows.length) return NOT_SHARED;
		// A guest's undo of a deleted import restores the task without its key, and a re-put keeps the stored one.
		if (kind === 'task')
			next = { ...without(next, 'sourceKey'), ...(write.op === 'put' ? { sourceKey: before?.sourceKey ?? null } : {}) };
		const domain: RowWrite = { op: write.op, kind, id: write.id, values: without(next, 'userId') };
		const sectionId = kind === 'task' && typeof next.sectionId === 'string' ? next.sectionId : null;
		const sectionProject = sectionId ? stored(db, 'section', sectionId)?.projectId : undefined;
		const reason = guestRefusal(
			rows as GuestRows,
			domain,
			actor,
			before as StoredRow | undefined,
			sectionProject as string | undefined,
		);
		if (reason) return reason;
		if (kind === 'task' && write.op === 'put' && !before) rows.push({ kind: 'task', entityId: write.id, role: 'edit' });
	}

	if (kind === 'comment') {
		if (before && before.authorId !== actor) return authorOnly(write.op);
		if (write.op === 'put') {
			next = { ...next, authorId: actor, ...(before ? { taskId: before.taskId, createdAt: before.createdAt } : {}) };
		} else {
			next = without(next, 'authorId', 'taskId', 'createdAt');
		}
	}
	if (kind === 'reaction') {
		if (before && before.authorId !== actor) return authorOnly(write.op, 'reaction');
		const taskId = String(before?.taskId ?? next.taskId);
		// The id names the task and the author, so a person holds one reaction per task.
		if (write.id !== reactionIdOf(taskId, actor)) return 'A reaction’s id names its task and author';
		next = write.op === 'put' ? { ...next, authorId: actor, taskId } : without(next, 'authorId', 'taskId');
	}
	if (kind === 'task') {
		if (write.op === 'put') {
			const completed = next.completedAt != null || next.lastCompletedAt != null;
			next = {
				...next,
				createdBy: before ? (before.createdBy as string | null) : actor,
				completedBy: before ? completedBy(actor, next, before) : completed ? actor : null,
			};
		} else if (write.op === 'patch') {
			next = without(next, 'createdBy', 'completedBy');
			const creator = ctx.creators.get(write.id);
			if (creator) next.createdBy = creator;
			if ('completedAt' in next || 'lastCompletedAt' in next) next.completedBy = completedBy(actor, next, before);
		}
	}
	ctx.landing.set(key(write), {
		owner,
		kind,
		fields: without(next, 'userId', 'id'),
		before: before ? without(before, 'userId', 'id') : undefined,
	});
	return next;
}

/**
 * A node holds one space, its owner's. A row of anyone else's space, a guest's own read marker or settings among
 * them, belongs on that person's node, which their device syncs it with.
 */
function admit(db: Db, node: string, write: Write, ctx: SyncContext): Write | string | null {
	const kind = KIND_OF[write.table as SyncedTable] as Kind | undefined;
	if (!kind) return `Only the server writes ${write.table}`;
	if ((kind === 'read' || kind === 'settings') && ctx.actor.id !== node) return OTHER_NODE;
	if (write.op === 'put' && write.values.user_id !== undefined && write.values.user_id !== node) return OTHER_NODE;
	const table = tableOf(kind);
	const fields = write.op === 'delete' ? {} : fromWire(table, write.values);
	const next =
		kind === 'read' || kind === 'settings'
			? admitOwn(db, ctx, kind, write, fields)
			: admitEntity(db, node, ctx, kind, write, fields);
	if (next === null || typeof next === 'string') return next;
	if (kind === 'read' || kind === 'settings') {
		const prior = kind === 'settings' && write.op === 'patch' ? stored(db, 'settings', write.id) : undefined;
		ctx.landing.set(key(write), {
			owner: ctx.actor.id,
			kind,
			fields: without(next, 'userId', 'id'),
			before: prior ? without(prior, 'userId', 'id') : undefined,
		});
	}
	if (write.op === 'delete') return write;
	return { ...write, values: toWire(table, without(next, 'id')) };
}

function opId(ctx: SyncContext, write: Write): string {
	return ctx.clientId && write.seq ? `${ctx.clientId}:${write.seq}` : newId();
}

function touchesWebhook(write: Write, landing: Landing, actorKind: Actor['kind']): boolean {
	if (actorKind !== 'human' || write.op === 'delete') return false;
	if (landing.kind === 'comment') return write.op === 'put';
	if (landing.kind !== 'task') return false;
	if (write.op === 'put') return !landing.before;
	return 'projectId' in landing.fields || 'sectionId' in landing.fields;
}

function landed(
	db: Db,
	writes: readonly Write[],
	ctx: SyncContext,
	server: ServerWriter,
	onDeliveryDirty?: () => void,
): void {
	const entries = writes.flatMap(write => {
		const landing = ctx.landing.get(key(write));
		return landing ? [{ write, landing }] : [];
	});
	if (!entries.length) return;
	// One row per statement: a Durable Object binds at most 100 parameters, and a log row takes ten.
	for (const { write, landing } of entries) {
		const inserted = db
			.insert(log)
			.values({
				userId: landing.owner,
				opId: opId(ctx, write),
				kind: landing.kind,
				id: write.id,
				op: write.op,
				fields: write.op === 'delete' ? {} : landing.fields,
				actor: ctx.actor.id,
				client: ctx.client,
				at: ctx.now,
			})
			.onConflictDoNothing()
			.returning({ seq: log.seq })
			.get();
		if (landing.kind === 'task') {
			if (write.op === 'delete') {
				deleteTaskAttachments(db, write.id);
				deleteTaskClient(db, landing.owner, write.id);
			} else {
				if (inserted) {
					recordTaskClient(db, landing.owner, write.id, ctx.client, ctx.now, write.op === 'put' && !landing.before);
				}
				if (write.op === 'put') {
					const next = (landing.fields.attachments as readonly { id: string }[] | undefined) ?? [];
					if (!landing.before) {
						if (next.length) syncTaskAttachments(db, landing.owner, write.id, next);
					} else if (!sameValue(landing.before.attachments, next)) {
						syncTaskAttachments(db, landing.owner, write.id, next);
					}
				} else if (
					'attachments' in landing.fields &&
					!sameValue(landing.before?.attachments, landing.fields.attachments)
				) {
					const next = (landing.fields.attachments as readonly { id: string }[] | undefined) ?? [];
					syncTaskAttachments(db, landing.owner, write.id, next);
				}
			}
		}
	}
	let deliveryChanged = false;
	for (const [owner, group] of Map.groupBy(entries, entry => entry.landing.owner)) {
		const items = group.map(({ write, landing }) => ({
			write,
			landing,
			domain: {
				op: write.op,
				kind: landing.kind,
				id: write.id,
				values: landing.fields,
			} satisfies RowWrite,
		}));
		if (items.some(({ domain, landing }) => touchesPush(domain, landing.before))) {
			if (replan(db, owner, ctx.now)) deliveryChanged = true;
		}
		if (items.some(({ write, landing }) => touchesWebhook(write, landing, ctx.actor.kind))) {
			if (markWebhooksDue(db, owner, ctx.now)) deliveryChanged = true;
		}
		if (items.some(({ domain, landing }) => touchesAccess(domain, landing.before))) recomputeAccess(db, owner, server);
		if (owner === ctx.actor.id && items.some(({ domain }) => domain.op === 'delete')) purgeIfEmptied(db, owner, server);
	}
	if (deliveryChanged) onDeliveryDirty?.();
}

/**
 * What a reader pulls: their own rows, their `access` rows, and what those name in other spaces, comments and
 * reactions through their task. A delta that adds an `access` row of theirs brings the row it opens, with a task's
 * comments and reactions, and one
 * that removes it tombstones them.
 */
function view(db: Db, driver: SqlDriver, ctx: SyncContext): View {
	const me = ctx.actor.id;
	const granted = new Set(
		db
			.select({ kind: access.kind, entityId: access.entityId, owner: access.owner })
			.from(access)
			.where(eq(access.grantee, me))
			.all()
			.map(row => `${row.owner}:${row.kind}:${row.entityId}`),
	);
	const sees = (table: string, values: Values): boolean => {
		if (table === 'access') return values.grantee === me;
		const owner = values.user_id;
		if (owner === me) return true;
		if (table === 'reads' || table === 'settings') return false;
		if (table === 'comments' || table === 'reactions') return granted.has(`${owner}:task:${values.task_id}`);
		const kind = KIND_OF[table as SyncedTable];
		return granted.has(`${owner}:${kind}:${values.id}`);
	};
	const current = (table: string, id: string): PulledRow | null => {
		const values = wireRow(driver, table, id);
		return values ? { table, id, deleted: 0, values } : null;
	};
	return {
		sees,
		// An `access` row's id starts with its grantee, so a reader never hears that someone else's was removed.
		forgets: (table, id) => table !== 'access' || id.startsWith(`${me}:`),
		expand(rows) {
			const added: PulledRow[] = [];
			for (const row of rows) {
				if (row.table !== 'access' || !row.id.startsWith(`${me}:`)) continue;
				const [, kind, entityId] = row.id.split(':') as [string, Kind, string];
				const table = TABLE_OF[kind];
				const opened = row.deleted ? null : current(table, entityId);
				added.push(opened ?? { table, id: entityId, deleted: 1 });
				if (kind !== 'task') continue;
				for (const [name, table] of [
					['comments', comments],
					['reactions', reactions],
				] as const) {
					for (const { id } of db.select({ id: table.id }).from(table).where(eq(table.taskId, entityId)).all()) {
						const found = row.deleted ? null : current(name, id);
						added.push(found ?? { table: name, id, deleted: 1 });
					}
				}
			}
			return added;
		},
	};
}

/** A synced row as the engine sends it: every column of the engine's schema, as stored, read through its driver. */
function wireRow(driver: SqlDriver, table: string, id: string): Values | null {
	const names = syncSchema.tables.find(t => t.name === table)!.columns.map(c => c.name);
	const row = driver.exec(`SELECT ${names.join(', ')} FROM ${table} WHERE id = ?`, [id])[0];
	return row ? (Object.fromEntries(names.map(name => [name, row[name] ?? null])) as Values) : null;
}

export function syncHooks(
	db: Db,
	driver: SqlDriver,
	node: string,
	onDeliveryDirty?: () => void,
): SpaceHooks<SyncContext> {
	return {
		admit: (write, ctx) => admit(db, node, write, ctx),
		landed: (writes, ctx, server) => landed(db, writes, ctx, server, onDeliveryDirty),
		view: ctx => view(db, driver, ctx),
	};
}

/** A domain row write as the server's own engine write, for the agent API. */
export function serverWrite(write: RowWrite, owner: string): ServerWrite {
	const table = TABLE_OF[write.kind];
	const id = rowIdOf(write.kind, write.id, owner);
	if (write.op === 'delete') return { table, id, op: 'delete' };
	const fields = write.op === 'put' ? { ...write.values, userId: owner } : (write.values ?? {});
	return { table, id, op: write.op, values: toWire(tableOf(write.kind), fields) };
}
