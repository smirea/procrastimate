import { and, desc, eq, exists, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core';
import type { Actor } from '../../shared/auth';
import { resolveDangling, type Entities, type Links } from '../../shared/dangling';
import type { Task } from '../../shared/model';
import { openTasks } from '../../shared/triggers';
import {
	access as accessTable,
	labels,
	projects,
	sections,
	settings,
	shares,
	tasks,
	type AccessRow,
} from '../../shared/db/schema';
import { managesSpace, type Scope } from './scope';
import { byCreation } from '../../shared/snapshot';
import { isTimeZone } from '../../shared/zoned-time';
import type { ShareRow } from '../../shared/db/schema';
import { chunks } from './db/chunks';
import type { Db } from './db/sqlite';

/** A row without its owner column, and without a `null` `sourceKey`, which the entity schemas leave out. */
export function entity<T extends { userId: string }>(row: T): Omit<T, 'userId'> {
	const { userId: _, ...rest } = row;
	if ('sourceKey' in rest && rest.sourceKey === null) delete (rest as { sourceKey?: unknown }).sourceKey;
	return rest;
}

/** The space's projects, sections (dropping those of deleted projects), and labels, in creation order. */
export function loadTaxonomy(db: Db, owner: string): Omit<Entities, 'tasks'> {
	const [projectRows, sectionRows, labelRows] = [
		db.select().from(projects).where(eq(projects.userId, owner)).all(),
		db.select().from(sections).where(eq(sections.userId, owner)).all(),
		db.select().from(labels).where(eq(labels.userId, owner)).all(),
	];
	const resolvedProjects = (projectRows.map(entity) as Entities['projects']).toSorted(byCreation);
	const projectIds = new Set(resolvedProjects.map(project => project.id));
	return {
		projects: resolvedProjects,
		sections: (sectionRows.map(entity) as Entities['sections'])
			.filter(section => projectIds.has(section.projectId))
			.toSorted(byCreation),
		labels: (labelRows.map(entity) as Entities['labels']).toSorted(byCreation),
	};
}

/**
 * Fetches any ancestor tasks referenced by `loaded` that are not already present, probing `tasks` by primary key so
 * filtered reads resolve dangling references and completed-parent inheritance identically to `loadTree`.
 */
export function loadAncestors(db: Db, owner: string, loaded: readonly Task[]): Task[] {
	const byId = new Map(loaded.map(task => [task.id, task]));
	const extra: Task[] = [];
	let frontier = [
		...new Set(loaded.flatMap(task => (task.parentId && !byId.has(task.parentId) ? [task.parentId] : []))),
	];
	while (frontier.length) {
		const next: string[] = [];
		for (const part of chunks(frontier, 90)) {
			// Unary `+` keeps SQLite on the `tasks` primary key even without `ANALYZE`.
			const rows = db
				.select()
				.from(tasks)
				.where(and(sql`+${tasks.userId} = ${owner}`, inArray(tasks.id, part)))
				.all()
				.map(entity) as Task[];
			for (const row of rows) {
				if (byId.has(row.id)) continue;
				byId.set(row.id, row);
				extra.push(row);
				if (row.parentId && !byId.has(row.parentId)) next.push(row.parentId);
			}
		}
		frontier = [...new Set(next)];
	}
	return extra;
}

/**
 * The tasks a store rule about `ids` reads, in creation order: each named task's family, which is its root and
 * everything under that root, and the space's newest task. A rule walks up from its task to reopen what is above it,
 * down to complete, move or delete what is under it, across its siblings to place a new subtask, and to the newest
 * task to date a new one after it. Ancestors are read by primary key and subtasks through `tasks_user_parent`, so
 * a command costs its family however many tasks the space has kept.
 */
export function loadFamilies(db: Db, owner: string, ids: readonly string[]): Task[] {
	const named = ids.length
		? (db
				.select()
				.from(tasks)
				.where(and(sql`+${tasks.userId} = ${owner}`, inArray(tasks.id, [...new Set(ids)])))
				.all()
				.map(entity) as Task[])
		: [];
	const newest = db
		.select()
		.from(tasks)
		.where(eq(tasks.userId, owner))
		.orderBy(desc(tasks.createdAt))
		.limit(1)
		.all()
		.map(entity) as Task[];
	const byId = new Map([...named, ...newest].map(task => [task.id, task]));
	for (const task of loadAncestors(db, owner, [...byId.values()])) byId.set(task.id, task);
	// Stored parents may loop, which `resolveDangling` detaches after the load. A loop has no root, so the walk up
	// ends at the first task it meets twice, and the walk down from there reaches the whole loop, each task once.
	const rootOf = (task: Task): string => {
		const climbed = new Set([task.id]);
		let root = task;
		for (
			let parent = byId.get(root.parentId ?? '');
			parent && !climbed.has(parent.id);
			parent = byId.get(root.parentId ?? '')
		) {
			climbed.add(parent.id);
			root = parent;
		}
		return root.id;
	};
	let frontier = [...new Set(named.map(rootOf))];
	const walked = new Set(frontier);
	while (frontier.length) {
		const next: string[] = [];
		for (const part of chunks(frontier, 90)) {
			const children = db
				.select()
				.from(tasks)
				.where(and(eq(tasks.userId, owner), inArray(tasks.parentId, part)))
				.all()
				.map(entity) as Task[];
			for (const child of children) {
				byId.set(child.id, child);
				if (walked.has(child.id)) continue;
				walked.add(child.id);
				next.push(child.id);
			}
		}
		frontier = next;
	}
	return [...byId.values()].toSorted(byCreation);
}

/**
 * The space's open tasks (excluding subtasks whose ancestor is completed), read via `tasks_user_open` without scanning
 * completed tasks.
 */
export function loadOpenTasks(db: Db, owner: string): Task[] {
	const rows = db
		.select()
		.from(tasks)
		.where(and(eq(tasks.userId, owner), isNull(tasks.completedAt)))
		.all()
		.map(entity) as Task[];
	if (!rows.length) return [];
	const ancestors = loadAncestors(db, owner, rows);
	// In creation order, as clients hold them: a scan's own order is the table's, which differs between a table keyed
	// by rowid and one keyed by id, and a notification lists its tasks in the order they arrive here.
	return openTasks([...rows, ...ancestors].toSorted(byCreation));
}

/**
 * The space's tasks, projects, sections, and labels with dangling references resolved the way clients read them, in
 * creation order.
 */
export function loadTree(db: Db, owner: string): Entities {
	const [taskRows, projectRows, sectionRows, labelRows] = [
		db.select().from(tasks).where(eq(tasks.userId, owner)).all(),
		db.select().from(projects).where(eq(projects.userId, owner)).all(),
		db.select().from(sections).where(eq(sections.userId, owner)).all(),
		db.select().from(labels).where(eq(labels.userId, owner)).all(),
	];
	return resolveDangling({
		tasks: (taskRows.map(entity) as Entities['tasks']).toSorted(byCreation),
		projects: (projectRows.map(entity) as Entities['projects']).toSorted(byCreation),
		sections: (sectionRows.map(entity) as Entities['sections']).toSorted(byCreation),
		labels: (labelRows.map(entity) as Entities['labels']).toSorted(byCreation),
	});
}

/**
 * The rows a scope names, resolved like `loadTree`. The space is read whole and filtered here: a Durable Object
 * binds at most 100 parameters per statement, and a scope can name more ids than that.
 */
export function loadScope(db: Db, owner: string, scope: Scope): Entities {
	const tree = loadTree(db, owner);
	return resolveDangling({
		tasks: tree.tasks.filter(task => scope.tasks.has(task.id)),
		projects: tree.projects.filter(project => scope.projects.has(project.id)),
		sections: tree.sections.filter(section => scope.sections.has(section.id)),
		labels: tree.labels.filter(label => scope.labels.has(label.id)),
	});
}

/** The links between the space's rows, which is all `scopeOf` reads, resolved like `loadTree`: a few columns each. */
export function loadLinks(db: Db, owner: string): Links {
	const [taskRows, projectRows, sectionRows, labelRows] = [
		db
			.select({
				id: tasks.id,
				parentId: tasks.parentId,
				projectId: tasks.projectId,
				sectionId: tasks.sectionId,
				labelIds: tasks.labelIds,
			})
			.from(tasks)
			.where(eq(tasks.userId, owner))
			.all(),
		db.select({ id: projects.id }).from(projects).where(eq(projects.userId, owner)).all(),
		db
			.select({ id: sections.id, projectId: sections.projectId })
			.from(sections)
			.where(eq(sections.userId, owner))
			.all(),
		db.select({ id: labels.id }).from(labels).where(eq(labels.userId, owner)).all(),
	];
	return resolveDangling({ tasks: taskRows, projects: projectRows, sections: sectionRows, labels: labelRows });
}

/** The owner's time zone, or UTC while none is set or the setting names no zone, since any device can write it. */
export function storedZone(db: Db, owner: string): string {
	const row = db.select({ timeZone: settings.timeZone }).from(settings).where(eq(settings.userId, owner)).get();
	return row?.timeZone && isTimeZone(row.timeZone) ? row.timeZone : 'UTC';
}

/**
 * The owner, or a guest with the space's shares to them, which is the one query a guest costs. Anyone else is turned
 * away. An AI account has no space of its own; owning one would hand each token an empty writable partition.
 */
export function accessIn(db: Db, owner: string, actor: Actor): Access | null {
	if (actor.id === owner) return actor.kind === 'human' ? { role: 'owner' } : null;
	const granted = db
		.select()
		.from(shares)
		.where(and(eq(shares.userId, owner), eq(shares.grantee, actor.id)))
		.all();
	return granted.length ? { role: 'guest', shares: granted.map(entity) } : null;
}

export type Access = { role: 'owner' } | { role: 'guest'; shares: ShareRow[] };

/** What a caller sees: everything (the owner, or a manager of the whole space), or what its `access` rows name. */
export type Sight = { kind: 'all' } | { kind: 'rows'; grantee: string };

export function sightOf(actor: Actor, access: Access): Sight {
	if (access.role === 'owner' || managesSpace(access.shares)) return { kind: 'all' };
	return { kind: 'rows', grantee: actor.id };
}

/** A condition on an id column of `owner`'s space, of rows of `kind`, that holds for the rows `sight` sees. */
export function seenBy(
	db: Db,
	sight: Sight,
	owner: string,
	id: SQLiteColumn,
	kind: AccessRow['kind'] = 'task',
): SQL | undefined {
	switch (sight.kind) {
		case 'all':
			return undefined;
		case 'rows': {
			// Probe the canonical `<grantee>:<kind>:<entityId>` primary key while keeping all column predicates.
			const prefix = `${sight.grantee}:${kind}:`;
			return exists(
				db
					.select({ one: sql`1` })
					.from(accessTable)
					.where(
						and(
							eq(accessTable.id, sql`${prefix} || ${id}`),
							eq(accessTable.grantee, sight.grantee),
							eq(accessTable.owner, owner),
							eq(accessTable.kind, kind),
							eq(accessTable.entityId, id),
						),
					),
			);
		}
	}
}

/** Whether the caller sees task `id`: one select. */
export function seesTask(db: Db, owner: string, sight: Sight, id: string): boolean {
	const row = db
		.select({ id: tasks.id })
		.from(tasks)
		.where(and(eq(tasks.userId, owner), eq(tasks.id, id), seenBy(db, sight, owner, tasks.id)))
		.get();
	return row !== undefined;
}
