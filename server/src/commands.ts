import { ORPCError } from '@orpc/server';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Actor } from '../../shared/auth';
import { addComment, commentsOn, deleteComment, editComment } from '../../shared/comments';
import {
	comments as commentTable,
	log,
	reactions as reactionTable,
	taskClients,
	tasks as taskTable,
} from '../../shared/db/schema';
import { react, reactionGroups, reactionOf, type ReactionEmoji, type ReactionGroup } from '../../shared/reactions';
import { newId } from '../../shared/id';
import { resolveDangling, type Entities } from '../../shared/dangling';
import {
	DEFAULT_SETTINGS,
	type Comment,
	type Label,
	type Project,
	type Reaction,
	type Section,
	type Snapshot,
	type Task,
} from '../../shared/model';
import { parseQuickAdd } from '../../shared/quick-add';
import { rowWrites, type RowWrite } from '../../shared/rows';
import { authorOnly, filterTree, managesSpace, scopeOf } from './scope';
import type {
	AgentNewTask,
	AgentTask,
	AgentTaskEdit,
	LabelEdit,
	NewComment,
	NewLabel,
	NewSection,
	ProjectEdit,
	SectionEdit,
	SpaceView,
	TaskClients,
	TaskComment,
} from '../../shared/sharing';
import {
	addLabel,
	addProject,
	addSection,
	addTask,
	completeTask,
	deleteLabel,
	deleteProject,
	deleteSection,
	deleteTask,
	moveProject,
	moveSection,
	renameLabel,
	renameProject,
	renameSection,
	reopenTask,
	savePlace,
	setLabelColor,
	setProjectIcon,
	setSectionCounter,
	setPlaceRadius,
	updateCurrentPriority,
	updateTask,
	type Creation,
	type StoreData,
	sameName,
} from '../../shared/store';
import { priorityErrorMessage } from '../../shared/priorities';
import { applyPickedLabels, isSavedPlace, openTasks } from '../../shared/triggers';
import { byCreation } from '../../shared/snapshot';
import type { Client, ClientStamp } from '../../shared/values';
import { wallDate, zonedDateKey } from '../../shared/zoned-time';
import type { Access } from './space';
import { chunks } from './db/chunks';
import type { Db } from './db/sqlite';
import type { Store } from './db/store';
import { peopleById, personOf, searchPeople, unknownPerson } from './people';
import {
	accessIn,
	entity,
	loadAncestors,
	loadFamilies,
	loadTaxonomy,
	loadTree,
	seesTask,
	sightOf,
	storedZone,
} from './space';
import { serverWrite, syncContext } from './writes';

/**
 * The agent command API: the store's rules run on the server over the space's snapshot, the before and after are
 * diffed into row writes, and those go through `space.write`, the same hooks a device's sync meets, with the caller's
 * standing in the space decided here from the caller's own grants. A command lands whole or not at all.
 * `memo-tasks.ts` writes the same way for Notouroboros.
 */

export type Command = { db: Db; store: Store; owner: string; actor: Actor; client: Client; now: number };

/** The owner, or a guest the space is shared with. Anyone else is turned away before reading anything. */
export function requireAccess(db: Db, owner: string, actor: Actor): Access {
	const access = accessIn(db, owner, actor);
	if (!access) throw new ORPCError('FORBIDDEN', { message: 'Not shared with you' });
	return access;
}

function visibleOf(tree: Entities, access: Access) {
	const scope = access.role === 'owner' ? null : scopeOf(tree, access.shares);
	const { tasks, projects, sections, labels } = scope ? filterTree(tree, scope) : tree;
	const readOnly = scope ? tasks.filter(task => !scope.editable.has(task.id)).map(task => task.id) : [];
	return { tasks, projects, sections, labels, readOnly };
}

type Visible = ReturnType<typeof visibleOf>;

const NO_CLIENTS: TaskClients = { created: null, edited: null };

export type ViewFilter = {
	tasks?: 'all' | 'open' | 'none';
	project?: string;
	task?: string;
	clients?: 'true' | 'false';
};

/**
 * Each visible task's first and latest client stamps from the materialized `task_clients` table, avoiding `log` reads
 * on agent views. Whole-space reads fetch `owner` in one query; narrowed reads probe `(owner, task_id)` by primary key.
 */
function clientsOf(db: Db, owner: string, taskIds: readonly string[], wholeSpace = false): Map<string, TaskClients> {
	const result = new Map<string, TaskClients>();
	if (!taskIds.length) return result;
	const stamp = (client: Client | null, at: number): ClientStamp | null => (client ? { ...client, at } : null);
	const rows = wholeSpace
		? db.select().from(taskClients).where(eq(taskClients.owner, owner)).all()
		: chunks(taskIds, 90).flatMap(part =>
				db
					.select()
					.from(taskClients)
					.where(and(eq(taskClients.owner, owner), inArray(taskClients.taskId, part)))
					.all(),
			);
	for (const row of rows) {
		result.set(row.taskId, {
			created: stamp(row.createdClient, row.createdAt),
			edited: stamp(row.editedClient, row.editedAt),
		});
	}
	return result;
}

function reactionsOf(db: Db, owner: string, taskIds: readonly string[], wholeSpace = false): Reaction[] {
	if (!taskIds.length) return [];
	if (wholeSpace) {
		return db.select().from(reactionTable).where(eq(reactionTable.userId, owner)).all().map(entity);
	}
	return chunks(taskIds, 90).flatMap(part =>
		db
			.select()
			.from(reactionTable)
			// Unary `+` keeps SQLite on `reactions_task_id` even without `ANALYZE`.
			.where(and(sql`+${reactionTable.userId} = ${owner}`, inArray(reactionTable.taskId, part)))
			.all()
			.map(entity),
	);
}

function withClients(
	db: Db,
	owner: string,
	tasks: readonly Task[],
	options: { includeClients?: boolean; wholeSpace?: boolean } = {},
): AgentTask[] {
	if (!tasks.length) return [];
	const { includeClients = true, wholeSpace = false } = options;
	const taskIds = tasks.map(task => task.id);
	const clients = includeClients ? clientsOf(db, owner, taskIds, wholeSpace) : null;
	const reactions = reactionGroups(reactionsOf(db, owner, taskIds, wholeSpace));
	return tasks.map(task => ({
		...task,
		clients: clients?.get(task.id) ?? NO_CLIENTS,
		reactions: reactions[task.id] ?? [],
	}));
}

export async function view({ db, owner, actor }: Command, filter: ViewFilter = {}): Promise<SpaceView> {
	const access = requireAccess(db, owner, actor);
	const includeClients = filter.clients !== 'false';
	const mode = filter.tasks ?? 'all';
	const fullSpace = access.role === 'owner' || managesSpace(access.shares);
	if (fullSpace) {
		if (mode === 'none') return { ...loadTaxonomy(db, owner), tasks: [], readOnly: [] };
		if (filter.task !== undefined) {
			const taxonomy = loadTaxonomy(db, owner);
			const row = db
				.select()
				.from(taskTable)
				.where(and(sql`+${taskTable.userId} = ${owner}`, eq(taskTable.id, filter.task)))
				.get();
			if (!row) return { ...taxonomy, tasks: [], readOnly: [] };
			const target = entity(row) as Task;
			const ancestors = loadAncestors(db, owner, [target]);
			const resolved = resolveDangling({ ...taxonomy, tasks: [...ancestors, target].toSorted(byCreation) });
			const candidate = resolved.tasks.find(item => item.id === filter.task);
			const open = mode === 'open' ? new Set(openTasks(resolved.tasks).map(item => item.id)) : null;
			const matched =
				candidate &&
				(!open || open.has(candidate.id)) &&
				(filter.project === undefined || candidate.projectId === filter.project)
					? [candidate]
					: [];
			return {
				...taxonomy,
				tasks: withClients(db, owner, matched, { includeClients, wholeSpace: false }),
				readOnly: [],
			};
		}
		if (mode === 'open') {
			const taxonomy = loadTaxonomy(db, owner);
			// Load every open task first so `resolveDangling` inherits a subtask's root project even if stored `project_id` drifted.
			const rows = db
				.select()
				.from(taskTable)
				.where(and(eq(taskTable.userId, owner), isNull(taskTable.completedAt)))
				.all()
				.map(entity) as Task[];
			if (!rows.length) return { ...taxonomy, tasks: [], readOnly: [] };
			const ancestors = loadAncestors(db, owner, rows);
			const resolved = resolveDangling({ ...taxonomy, tasks: [...rows, ...ancestors].toSorted(byCreation) });
			const open = openTasks(resolved.tasks);
			const matched = filter.project === undefined ? open : open.filter(item => item.projectId === filter.project);
			return {
				...taxonomy,
				tasks: withClients(db, owner, matched, { includeClients, wholeSpace: false }),
				readOnly: [],
			};
		}
		const tree = loadTree(db, owner);
		const matched =
			filter.project === undefined ? tree.tasks : tree.tasks.filter(item => item.projectId === filter.project);
		const wholeSpace = filter.project === undefined;
		return {
			projects: tree.projects,
			sections: tree.sections,
			labels: tree.labels,
			tasks: withClients(db, owner, matched, { includeClients, wholeSpace }),
			readOnly: [],
		};
	}

	const visible = visibleOf(loadTree(db, owner), access);
	let matched: Task[];
	if (mode === 'none') {
		matched = [];
	} else {
		matched = mode === 'open' ? openTasks(visible.tasks) : visible.tasks;
		if (filter.project !== undefined) matched = matched.filter(item => item.projectId === filter.project);
		if (filter.task !== undefined) matched = matched.filter(item => item.id === filter.task);
	}
	const kept = new Set(matched.map(item => item.id));
	return {
		...visible,
		tasks: withClients(db, owner, matched, { includeClients, wholeSpace: false }),
		readOnly: visible.readOnly.filter(id => kept.has(id)),
	};
}

/**
 * The one comment a comment command names, the one task whose reactions a reaction command changes, or the tasks a
 * task command names: its rule reads only their families.
 */
type Reads = { comment?: string; reactionsOn?: string; tasks?: readonly string[] };

/**
 * The rows a store rule reads: the tree, what `reads` names, and the time zone. No agent command changes read
 * markers or settings, so neither is loaded and the diff writes neither. A command that names its tasks, from a
 * caller who sees the whole space, loads their families in place of every task: the owner and a manager, as in
 * `view`. Any other guest's scope is worked out over the tree, so the tree is loaded.
 */
function loadSnapshot(db: Db, owner: string, access: Access, { comment, reactionsOn, tasks }: Reads) {
	const tree =
		tasks && (access.role === 'owner' || managesSpace(access.shares))
			? resolveDangling({ ...loadTaxonomy(db, owner), tasks: loadFamilies(db, owner, tasks) })
			: loadTree(db, owner);
	const commentRows = comment
		? db
				.select()
				.from(commentTable)
				.where(and(eq(commentTable.userId, owner), eq(commentTable.id, comment)))
				.all()
		: [];
	const zone = storedZone(db, owner);
	const snapshot: Snapshot = {
		...tree,
		comments: commentRows.map(entity),
		reactions: reactionsOn === undefined ? [] : reactionsOf(db, owner, [reactionsOn]),
		reads: [],
		settings: DEFAULT_SETTINGS,
	};
	return { snapshot, zone };
}

/** The tasks a task command names: the task itself, and the parent a new one goes under. */
const taskReads = (...ids: (string | null | undefined)[]): Reads => ({ tasks: ids.filter(id => id != null) });

function writeRows(
	command: Command,
	access: Access,
	writes: readonly RowWrite[],
	creators?: ReadonlyMap<string, string>,
): void {
	if (!writes.length) return;
	const { store, owner, actor, client, now } = command;
	const manages = access.role === 'guest' && managesSpace(access.shares) ? [owner] : [];
	const context = syncContext(actor, client, { now, manages, creators });
	const { rejected } = store.space.write(
		writes.map(write => serverWrite(write, owner)),
		context,
		{ atomic: true },
	);
	if (rejected.length) throw new ORPCError('FORBIDDEN', { message: rejected[0]!.reason });
}

/** A guest's write outside their share is refused. `creators` names the tasks whose creator the command reassigns. */
async function run(
	command: Command,
	change: (data: StoreData, visible: Visible, zone: string, access: Access) => StoreData,
	reads: Reads = {},
	creators?: ReadonlyMap<string, string>,
): Promise<Snapshot> {
	const { db, owner, actor } = command;
	const access = requireAccess(db, owner, actor);
	const { snapshot, zone } = loadSnapshot(db, owner, access, reads);
	const visible = visibleOf(snapshot, access);
	const { settings: _, ...data } = snapshot;
	const after = { ...snapshot, ...change(data, visible, zone, access) };
	writeRows(command, access, rowWrites(snapshot, after), creators);
	return after;
}

function visibleTask(visible: Visible, id: string): Task {
	const task = visible.tasks.find(task => task.id === id);
	if (!task) throw new ORPCError('NOT_FOUND', { message: 'No such task' });
	return task;
}

/** The row as stored, since the statement stamped `createdBy` and `completedBy`, which the rule in memory did not. */
function taskAfter({ db, owner }: Command, id: string): AgentTask {
	const row = db
		.select()
		.from(taskTable)
		.where(and(eq(taskTable.userId, owner), eq(taskTable.id, id)))
		.get();
	if (!row) throw new ORPCError('NOT_FOUND', { message: 'No such task' });
	return withClients(db, owner, [entity(row) as Task])[0]!;
}

function wasDeleted({ db, owner }: Command, id: string): boolean {
	return !!db
		.select({ seq: log.seq })
		.from(log)
		.where(and(eq(log.userId, owner), eq(log.kind, 'task'), eq(log.id, id), eq(log.op, 'delete')))
		.get();
}

/** `text` is read like the app's quick add, against the space's projects and labels; explicit fields win over it. */
export async function createTask(command: Command, input: AgentNewTask): Promise<AgentTask> {
	const id = input.id ?? newId();
	// A retry whose first answer was lost can arrive after the task was deleted; the log still names it.
	if (input.id && wasDeleted(command, id)) throw new ORPCError('GONE', { message: 'That task was deleted' });
	await run(
		command,
		(data, visible, zone) => {
			if (input.id && data.tasks.some(task => task.id === id)) {
				visibleTask(visible, id);
				return data;
			}
			const read = (text: string) =>
				parseQuickAdd(text, {
					now: wallDate(command.now, zone),
					projects: visible.projects,
					sections: visible.sections,
					labels: visible.labels,
					projectId: input.projectId ?? null,
				});
			const parsed = input.text ? read(input.text) : null;
			const title = (input.title ?? parsed?.title ?? '').trim();
			if (!title) throw new ORPCError('BAD_REQUEST', { message: 'A task needs a title' });
			// An explicit title is never parsed, so a phrase in it was kept on purpose and editing it later must not apply it.
			const titleMode =
				input.titleMode ?? (input.title !== undefined && read(title).tokens.length ? 'literal' : 'parse');
			if (input.parentId) visibleTask(visible, input.parentId);
			const creation: Creation = { id, now: command.now };
			const placed = applyPickedLabels(visible.labels, input.labelIds ?? parsed?.labelIds ?? [], null);
			const added = addTask(
				data,
				{
					title,
					titleMode,
					projectId: input.projectId ?? parsed?.projectId ?? null,
					sectionId: input.sectionId ?? parsed?.sectionId ?? null,
					labelIds: placed.labelIds,
					due: parsed?.due ?? null,
					recurrence: parsed?.recurrence ?? null,
					priority: input.priority ?? parsed?.priority ?? null,
					reminders: parsed?.reminders ?? [],
					location: placed.location ?? parsed?.location ?? null,
				},
				input.parentId ?? null,
				creation,
			);
			const patch = {
				...(input.notes && { notes: input.notes }),
				...(input.attachments?.length && { attachments: input.attachments }),
			};
			return Object.keys(patch).length ? updateTask(added.data, id, patch) : added.data;
		},
		taskReads(input.id, input.parentId),
	);
	return taskAfter(command, id);
}

/**
 * A saved place in `labelIds` becomes the task's place, as in the apps. Ids without one leave its place alone. A
 * subtask follows its root's project, so a project on one is refused rather than written and then ignored.
 * `createdBy` credits the task to someone the space knows; only its owner and a manager may, since a guest
 * reassigning credit would put words in another person's mouth.
 */
export async function editTask(command: Command, id: string, edit: AgentTaskEdit): Promise<AgentTask> {
	const { createdBy, ...patch } = edit;
	const creators = createdBy === undefined ? undefined : new Map([[id, creatorFor(command, createdBy)]]);
	await run(
		command,
		(data, visible) => {
			const task = visibleTask(visible, id);
			if (task.parentId && patch.projectId !== undefined) {
				throw new ORPCError('BAD_REQUEST', { message: 'A subtask follows its parent’s project' });
			}
			if ((patch.due || patch.recurrence) && (patch.event ?? task.event)) {
				throw new ORPCError('BAD_REQUEST', { message: 'An event stands in for the date and the repeat' });
			}
			const ids = patch.labelIds ?? [];
			const placed = visible.labels.some(l => isSavedPlace(l) && ids.includes(l.id))
				? applyPickedLabels(visible.labels, ids, patch.location ?? task.location)
				: {};
			const updated = updateTask(data, id, { ...patch, ...placed });
			if (createdBy === undefined || task.createdBy === createdBy) return updated;
			return { ...updated, tasks: updated.tasks.map(t => (t.id === id ? { ...t, createdBy } : t)) };
		},
		taskReads(id),
		creators,
	);
	return taskAfter(command, id);
}

/** Verifies the caller may edit `id` in the space and returns its current row. */
export function editableTask({ db, owner, actor }: Command, id: string): Task {
	const access = requireAccess(db, owner, actor);
	const { snapshot } = loadSnapshot(db, owner, access, taskReads(id));
	const visible = visibleOf(snapshot, access);
	const task = visibleTask(visible, id);
	if (visible.readOnly.includes(id)) throw new ORPCError('FORBIDDEN', { message: 'Task is read only' });
	return task;
}

/** Renames the task only while its title is still `from`, so a name someone typed in the meantime stays. */
export async function renameUntouched(command: Command, id: string, from: string, to: string): Promise<void> {
	await run(
		command,
		(data, visible) =>
			visible.tasks.find(task => task.id === id)?.title === from ? updateTask(data, id, { title: to }) : data,
		taskReads(id),
	);
}

function creatorFor({ db, owner, actor }: Command, createdBy: string): string {
	const access = requireAccess(db, owner, actor);
	if (access.role !== 'owner' && !managesSpace(access.shares)) {
		throw new ORPCError('FORBIDDEN', { message: 'Only the owner can change who created a task' });
	}
	if (createdBy !== owner && !searchPeople(db, owner, '', null).some(person => person.id === createdBy)) {
		throw new ORPCError('BAD_REQUEST', { message: 'No such person' });
	}
	return createdBy;
}

export async function finishTask(command: Command, id: string): Promise<AgentTask> {
	await run(
		command,
		(data, visible, zone) => {
			visibleTask(visible, id);
			return completeTask(data, id, zonedDateKey(command.now, zone), command.now, zone)?.data ?? data;
		},
		taskReads(id),
	);
	return taskAfter(command, id);
}

export async function reopen(command: Command, id: string): Promise<AgentTask> {
	await run(
		command,
		(data, visible) => {
			visibleTask(visible, id);
			return reopenTask(data, id).data;
		},
		taskReads(id),
	);
	return taskAfter(command, id);
}

export async function removeTask(command: Command, id: string): Promise<void> {
	await run(
		command,
		(data, visible) => {
			visibleTask(visible, id);
			return deleteTask(data, id).data;
		},
		taskReads(id),
	);
}

export async function listComments({ db, owner, actor }: Command, taskId: string): Promise<TaskComment[]> {
	const access = requireAccess(db, owner, actor);
	const sight = sightOf(actor, access);
	const seen = seesTask(db, owner, sight, taskId);
	const rows = db
		.select()
		.from(commentTable)
		.where(and(eq(commentTable.userId, owner), eq(commentTable.taskId, taskId)))
		.all();
	if (!seen) throw new ORPCError('NOT_FOUND', { message: 'No such task' });
	const comments = commentsOn(rows.map(entity), taskId);
	const authors = await peopleById(
		db,
		comments.flatMap(comment => (comment.authorId ? [comment.authorId] : [])),
	);
	return comments.map(comment => ({
		...comment,
		author: authors.get(comment.authorId ?? '') ?? unknownPerson(comment.authorId ?? ''),
	}));
}

const emptySnapshot = (overrides: Partial<Snapshot> = {}): Snapshot => ({
	tasks: [],
	projects: [],
	sections: [],
	labels: [],
	comments: [],
	reactions: [],
	reads: [],
	settings: DEFAULT_SETTINGS,
	...overrides,
});

/** Loads the single comment and verifies the caller sees its task and authored it without loading the whole space. */
function loadOwnComment({ db, owner, actor }: Command, access: Access, id: string, op: 'patch' | 'delete'): Comment {
	const row = db
		.select()
		.from(commentTable)
		.where(and(eq(commentTable.userId, owner), eq(commentTable.id, id)))
		.get();
	if (!row || !seesTask(db, owner, sightOf(actor, access), row.taskId)) {
		throw new ORPCError('NOT_FOUND', { message: 'No such comment' });
	}
	if (row.authorId !== actor.id) throw new ORPCError('FORBIDDEN', { message: authorOnly(op) });
	return entity(row);
}

export async function createComment(command: Command, input: NewComment): Promise<TaskComment> {
	const access = requireAccess(command.db, command.owner, command.actor);
	if (!seesTask(command.db, command.owner, sightOf(command.actor, access), input.taskId)) {
		throw new ORPCError('NOT_FOUND', { message: 'No such task' });
	}
	const id = newId();
	const before = emptySnapshot();
	const { settings: _, ...data } = before;
	const added = addComment(data, input.taskId, input.body, command.actor.id, { id, now: command.now });
	if (!added.comment) throw new ORPCError('BAD_REQUEST', { message: 'A comment needs a body' });
	const after: Snapshot = { ...before, ...added.data };
	writeRows(command, access, rowWrites(before, after));
	return { ...added.comment, author: await personOf(command.db, command.actor.id) };
}

export async function updateComment(command: Command, id: string, body: string): Promise<TaskComment> {
	if (!body.trim()) throw new ORPCError('BAD_REQUEST', { message: 'A comment needs a body' });
	const access = requireAccess(command.db, command.owner, command.actor);
	const current = loadOwnComment(command, access, id, 'patch');
	const before = emptySnapshot({ comments: [current] });
	const { settings: _, ...data } = before;
	const after: Snapshot = { ...before, ...editComment(data, id, body, command.actor.id, command.now) };
	writeRows(command, access, rowWrites(before, after));
	const updated = after.comments.find(comment => comment.id === id);
	if (!updated) throw new ORPCError('NOT_FOUND', { message: 'No such comment' });
	return { ...updated, author: await personOf(command.db, updated.authorId ?? '') };
}

export async function removeComment(command: Command, id: string): Promise<void> {
	const access = requireAccess(command.db, command.owner, command.actor);
	const current = loadOwnComment(command, access, id, 'delete');
	const before = emptySnapshot({ comments: [current] });
	const { settings: _, ...data } = before;
	const after: Snapshot = { ...before, ...deleteComment(data, id, command.actor.id) };
	writeRows(command, access, rowWrites(before, after));
}

/**
 * Sets the caller's one reaction to a task, or takes it back with null. Unlike the apps' `react`, sending the emoji
 * the caller already has keeps it, so an agent's retry never toggles it off.
 */
export async function setReaction(
	command: Command,
	taskId: string,
	emoji: ReactionEmoji | null,
): Promise<ReactionGroup[]> {
	const access = requireAccess(command.db, command.owner, command.actor);
	if (!seesTask(command.db, command.owner, sightOf(command.actor, access), taskId)) {
		throw new ORPCError('NOT_FOUND', { message: 'No such task' });
	}
	const me = command.actor.id;
	const existing = reactionsOf(command.db, command.owner, [taskId]);
	const current = reactionOf(existing, taskId, me)?.emoji ?? null;
	if (current === emoji) return reactionGroups(existing)[taskId] ?? [];
	const before = emptySnapshot({ reactions: existing });
	const { settings: _, ...data } = before;
	const after: Snapshot = { ...before, ...react(data, taskId, emoji ?? current!, me, command.now) };
	writeRows(command, access, rowWrites(before, after));
	return reactionGroups(after.reactions)[taskId] ?? [];
}

/**
 * Projects, sections, labels, and links are the owner's and a manager's. Checked before any lookup, because a name
 * clash read against the whole space would tell a guest what it cannot see.
 */
export function requireManager(access: Access) {
	if (access.role !== 'owner' && !managesSpace(access.shares)) {
		throw new ORPCError('FORBIDDEN', { message: 'Only the owner or a manager of the space can do this' });
	}
}

/**
 * Names are unique ignoring case, in the space for projects and labels and in the project for sections, because
 * quick add resolves `#name`, `/name`, and `@name` to one: a taken name returns the existing one on create, so an
 * agent's retry never duplicates it, and is refused on rename. A name is trimmed and may not be blank.
 */

function named(name: string, what: string): string {
	const trimmed = name.trim();
	if (!trimmed) throw new ORPCError('BAD_REQUEST', { message: `A ${what} needs a name` });
	return trimmed;
}

function visibleIn<T extends { id: string }>(list: readonly T[], id: string, what: string): T {
	const found = list.find(item => item.id === id);
	if (!found) throw new ORPCError('NOT_FOUND', { message: `No such ${what}` });
	return found;
}

export async function createProject(command: Command, name: string): Promise<Project> {
	const title = named(name, 'project');
	let id = newId();
	const snapshot = await run(command, (data, _visible, _zone, access) => {
		requireManager(access);
		const added = addProject(data, title, { id, now: command.now });
		id = added.project.id;
		return added.data;
	});
	return visibleIn(snapshot.projects, id, 'project');
}

export async function editProject(command: Command, id: string, edit: ProjectEdit): Promise<Project> {
	const title = edit.name === undefined ? undefined : named(edit.name, 'project');
	const snapshot = await run(command, (data, visible, _zone, access) => {
		requireManager(access);
		visibleIn(visible.projects, id, 'project');
		let next = data;
		if (title !== undefined) {
			next = renameProject(next, id, title);
			if (next === data && visibleIn(data.projects, id, 'project').name !== title)
				throw new ORPCError('BAD_REQUEST', { message: 'Another project has that name' });
		}
		if (edit.icon !== undefined) next = setProjectIcon(next, id, edit.icon);
		return edit.index === undefined ? next : moveProject(next, id, edit.index);
	});
	return visibleIn(snapshot.projects, id, 'project');
}

export async function removeProject(command: Command, id: string): Promise<void> {
	await run(command, (data, visible, _zone, access) => {
		requireManager(access);
		visibleIn(visible.projects, id, 'project');
		return deleteProject(data, id);
	});
}

export async function createSection(command: Command, input: NewSection): Promise<Section> {
	const name = named(input.name, 'section');
	let id = newId();
	const snapshot = await run(command, (data, visible, _zone, access) => {
		requireManager(access);
		visibleIn(visible.projects, input.projectId, 'project');
		const added = addSection(data, input.projectId, name, { id, now: command.now });
		id = added.section.id;
		return added.data;
	});
	return visibleIn(snapshot.sections, id, 'section');
}

export async function editSection(command: Command, id: string, edit: SectionEdit): Promise<Section> {
	const name = edit.name === undefined ? undefined : named(edit.name, 'section');
	const snapshot = await run(command, (data, visible, _zone, access) => {
		requireManager(access);
		visibleIn(visible.sections, id, 'section');
		let next = data;
		if (name !== undefined) {
			next = renameSection(next, id, name);
			if (next === data)
				throw new ORPCError('BAD_REQUEST', { message: 'Another section in the project has that name' });
		}
		if (edit.counter !== undefined) next = setSectionCounter(next, id, edit.counter);
		return edit.index === undefined ? next : moveSection(next, id, edit.index);
	});
	return visibleIn(snapshot.sections, id, 'section');
}

export async function removeSection(command: Command, id: string): Promise<void> {
	await run(command, (data, visible, _zone, access) => {
		requireManager(access);
		visibleIn(visible.sections, id, 'section');
		return deleteSection(data, id);
	});
}

export async function createLabel(command: Command, input: NewLabel): Promise<Label> {
	const name = named(input.name, 'label');
	if (input.place && input.priority) {
		throw new ORPCError('BAD_REQUEST', { message: 'A label cannot be both a saved place and a current priority' });
	}
	let id = newId();
	const snapshot = await run(command, (data, _visible, zone, access) => {
		requireManager(access);
		const today = zonedDateKey(command.now, zone);
		const existing = data.labels.find(label => sameName(label.name, name));
		if (existing && input.place && !existing.place)
			throw new ORPCError('BAD_REQUEST', { message: 'A label that is not a place has that name' });
		if (input.priority) {
			if (existing?.place) throw new ORPCError('BAD_REQUEST', { message: priorityErrorMessage('is-place') });
			const base = existing ? data : addLabel(data, name, { id, now: command.now }).data;
			id = existing ? existing.id : id;
			const updated = updateCurrentPriority(base, id, { name, priority: input.priority }, today);
			if (updated.error) throw new ORPCError('BAD_REQUEST', { message: priorityErrorMessage(updated.error) });
			return input.color ? setLabelColor(updated.data, id, input.color) : updated.data;
		}
		if (existing) id = existing.id;
		const next = existing
			? data
			: input.place
				? savePlace(data, name, input.place, { id, now: command.now }).data
				: addLabel(data, name, { id, now: command.now }).data;
		return input.color ? setLabelColor(next, id, input.color) : next;
	});
	return visibleIn(snapshot.labels, id, 'label');
}

export async function editLabel(command: Command, id: string, edit: LabelEdit): Promise<Label> {
	const name = edit.name === undefined ? undefined : named(edit.name, 'label');
	const snapshot = await run(command, (data, visible, zone, access) => {
		requireManager(access);
		const label = visibleIn(visible.labels, id, 'label');
		const today = zonedDateKey(command.now, zone);
		if (edit.radius !== undefined && !label.place)
			throw new ORPCError('BAD_REQUEST', { message: 'Only a saved place has a radius' });
		let next = data;
		if (edit.priority === null) {
			next = { ...next, labels: next.labels.map(l => (l.id === id ? { ...l, priority: null } : l)) };
		} else if (edit.priority !== undefined) {
			const updated = updateCurrentPriority(next, id, { name, priority: edit.priority }, today);
			if (updated.error) throw new ORPCError('BAD_REQUEST', { message: priorityErrorMessage(updated.error) });
			next = updated.data;
		}
		if (name !== undefined && (edit.priority === undefined || edit.priority === null)) {
			const current = next.labels.find(l => l.id === id);
			if (current?.priority) {
				const updated = updateCurrentPriority(next, id, { name }, today);
				if (updated.error) throw new ORPCError('BAD_REQUEST', { message: priorityErrorMessage(updated.error) });
				next = updated.data;
			} else {
				const renamed = renameLabel(next, id, name);
				if (renamed === next) throw new ORPCError('BAD_REQUEST', { message: 'Another label has that name' });
				next = renamed;
			}
		}
		if (edit.radius !== undefined) next = setPlaceRadius(next, id, edit.radius);
		return edit.color ? setLabelColor(next, id, edit.color) : next;
	});
	return visibleIn(snapshot.labels, id, 'label');
}

export async function removeLabel(command: Command, id: string): Promise<void> {
	await run(command, (data, visible, _zone, access) => {
		requireManager(access);
		visibleIn(visible.labels, id, 'label');
		return deleteLabel(data, id);
	});
}
