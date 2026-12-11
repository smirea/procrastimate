import { ORPCError } from '@orpc/server';
import { and, eq, inArray, isNotNull, isNull, or, type SQL } from 'drizzle-orm';
import {
	apiTokens,
	labels,
	people,
	projects,
	sections as sectionRows,
	shares,
	tasks,
	webhooks,
	type ShareRow,
} from '../../shared/db/schema';
import { newId } from '../../shared/id';
import { scopeOf } from './scope';
import type {
	ApiToken,
	CreatedApiToken,
	Person,
	PersonAccess,
	ShareTarget,
	ShareView,
	SharedView,
	TargetShares,
} from '../../shared/sharing';
import type { Role } from '../../shared/values';
import { syncAccess } from './access';
import type { App } from './app';
import { sha256 } from './actor';
import type { Db } from './db/sqlite';
import type { Store } from './db/store';
import { requireManager } from './commands';
import { agentPrompt } from './docs';
import { peopleById, personById, unknownPerson } from './people';
import { entity, loadLinks, loadScope } from './space';
import type { Access } from './space';
import { base64urlEncode } from './jwt';

/**
 * Shares, public links, and API tokens, all rows in the owner's space. Every share change recomputes the owner's
 * `access` rows, which is what moves a guest's PowerSync view.
 */

/** The link token is `<ownerId>.<id>`, and the share's id is the secret. */
const linkUrl = (origin: string, ownerId: string, id: string) => `${origin}/s/${ownerId}.${id}`;

function randomSecret(): string {
	return base64urlEncode(crypto.getRandomValues(new Uint8Array(24)));
}

function shareView(owner: string, origin: string, share: ShareRow, grantee: Person | null): ShareView {
	return {
		id: share.id,
		target: { kind: share.targetKind, id: share.targetId },
		grantee,
		role: share.role,
		createdAt: share.createdAt,
		url: share.grantee === null ? linkUrl(origin, owner, share.id) : null,
	};
}

async function shareViews(db: Db, owner: string, origin: string, list: readonly ShareRow[]): Promise<ShareView[]> {
	const people = await peopleById(
		db,
		list.flatMap(share => (share.grantee ? [share.grantee] : [])),
	);
	return list.map(share =>
		shareView(
			owner,
			origin,
			share,
			share.grantee === null ? null : (people.get(share.grantee) ?? unknownPerson(share.grantee)),
		),
	);
}

/** Oldest first, so the share sheet and the agent's links list them in one order on every server. */
const sharesOf = (db: Db, owner: string, where?: SQL) =>
	db
		.select()
		.from(shares)
		.where(and(eq(shares.userId, owner), where))
		.orderBy(shares.createdAt, shares.id)
		.all()
		.map(entity);

export const listShares = async (db: Db, owner: string, origin: string) =>
	shareViews(db, owner, origin, await sharesOf(db, owner));

const TARGET_TABLES = { project: projects, section: sectionRows, label: labels, task: tasks };

/** A target must be a row of the space. The whole space has no id. */
function targetExists(db: Db, owner: string, target: ShareTarget): boolean {
	if (target.kind === 'space') return true;
	const table = TARGET_TABLES[target.kind];
	const row = db
		.select({ id: table.id })
		.from(table)
		.where(and(eq(table.userId, owner), eq(table.id, target.id)))
		.get();
	return row !== undefined;
}

/**
 * Writes the share and its grantee's `access` rows in one transaction, the rows through the engine so the grantee's
 * devices pull them. A link is always read only. Sharing the same target with the same audience again keeps the row, so a
 * link's URL stays stable and a user's role is simply updated.
 */
export function createShare(
	{ db, space }: Store,
	owner: string,
	origin: string,
	target: ShareTarget,
	grantee: Person | null,
	role: Role,
	now: number,
): ShareView {
	return space.change(server => {
		const found = targetExists(db, owner, target);
		const [existing] = sharesOf(
			db,
			owner,
			and(
				eq(shares.targetKind, target.kind),
				eq(shares.targetId, target.id),
				grantee ? eq(shares.grantee, grantee.id) : isNull(shares.grantee),
			),
		);
		if (!found) throw new ORPCError('NOT_FOUND', { message: 'No such target' });
		if (!grantee && target.kind === 'section') {
			throw new ORPCError('BAD_REQUEST', { message: 'A link shares a whole project, not a section' });
		}
		const share: ShareRow = existing
			? { ...existing, role: grantee ? role : 'view' }
			: {
					id: grantee ? newId() : randomSecret(),
					targetKind: target.kind,
					targetId: target.id,
					grantee: grantee?.id ?? null,
					role: grantee ? role : 'view',
					createdAt: now,
				};
		db.insert(shares)
			.values({ userId: owner, ...share })
			.onConflictDoUpdate({ target: [shares.userId, shares.id], set: { role: share.role } })
			.run();
		if (grantee) syncAccess(db, server, owner, grantee.id);
		return shareView(owner, origin, share, grantee);
	});
}

export function deleteShare({ db, space }: Store, owner: string, id: string): void {
	space.change(server => {
		const share = db
			.delete(shares)
			.where(and(eq(shares.userId, owner), eq(shares.id, id)))
			.returning({ grantee: shares.grantee })
			.get();
		if (!share) throw new ORPCError('NOT_FOUND', { message: 'No such share' });
		if (share.grantee) syncAccess(db, server, owner, share.grantee);
	});
}

/**
 * Who reaches a target through a person share: the target itself, and for a project each of its sections, read by a
 * subquery so a project with many sections never runs past the Durable Object's bound parameters.
 */
function reachingTarget(db: Db, owner: string, target: ShareTarget): SQL {
	const itself = and(eq(shares.targetKind, target.kind), eq(shares.targetId, target.id))!;
	if (target.kind !== 'project') return itself;
	const ofProject = db
		.select({ id: sectionRows.id })
		.from(sectionRows)
		.where(and(eq(sectionRows.userId, owner), eq(sectionRows.projectId, target.id)));
	return or(itself, and(eq(shares.targetKind, 'section'), inArray(shares.targetId, ofProject)))!;
}

/** Collapses a person's shares of a target and its sections into one `PersonAccess`. */
function personAccess(target: ShareTarget, grantee: Person, list: readonly ShareRow[]): PersonAccess {
	const whole = list.find(share => share.targetKind === target.kind);
	const role = whole?.role ?? null;
	const sections: Record<string, Role> = {};
	if (role !== 'edit') {
		for (const share of list) {
			if (share.targetKind !== 'section') continue;
			if (role === 'view' && share.role !== 'edit') continue;
			if (sections[share.targetId] !== 'edit') sections[share.targetId] = share.role;
		}
	}
	return { grantee, role, sections };
}

/** Each person once, in the order they were first given access, and the target's public link. */
export async function targetShares(db: Db, owner: string, origin: string, target: ShareTarget): Promise<TargetShares> {
	const list = await sharesOf(db, owner, reachingTarget(db, owner, target));
	const byGrantee = Map.groupBy(
		list.filter(share => share.grantee !== null),
		share => share.grantee!,
	);
	const people = await peopleById(db, [...byGrantee.keys()]);
	const link = list.find(share => share.grantee === null && share.targetKind === target.kind);
	return {
		people: [...byGrantee].map(([id, granted]) => personAccess(target, people.get(id) ?? unknownPerson(id), granted)),
		link: link ? shareView(owner, origin, link, null) : null,
	};
}

/**
 * Replaces what one person reaches of a target, its sections included, with one share of the whole target, per-section
 * shares with their own roles, or none (revoking access), in one transaction with their `access` rows. The new rows
 * keep the person's first `createdAt`, so editing someone's access never moves them down the list.
 */
export function grantAccess(
	{ db, space }: Store,
	owner: string,
	target: ShareTarget,
	grantee: Person,
	role: Role | null,
	sections: Readonly<Record<string, Role>>,
	now: number,
): PersonAccess {
	return space.change(server => {
		if (!targetExists(db, owner, target)) throw new ORPCError('NOT_FOUND', { message: 'No such target' });
		const entries = Object.entries(sections);
		if (role !== null && entries.length) {
			throw new ORPCError('BAD_REQUEST', { message: 'Share either the whole target or specific sections' });
		}
		if (entries.length) {
			if (target.kind !== 'project') throw new ORPCError('BAD_REQUEST', { message: 'Only a project has sections' });
			const own = new Set(
				db
					.select({ id: sectionRows.id })
					.from(sectionRows)
					.where(and(eq(sectionRows.userId, owner), eq(sectionRows.projectId, target.id)))
					.all()
					.map(section => section.id),
			);
			if (!entries.every(([id]) => own.has(id))) {
				throw new ORPCError('BAD_REQUEST', { message: 'A section is not one of this project' });
			}
		}
		const replaced = db
			.delete(shares)
			.where(and(eq(shares.userId, owner), eq(shares.grantee, grantee.id), reachingTarget(db, owner, target)))
			.returning({ createdAt: shares.createdAt })
			.all();
		const createdAt = Math.min(now, ...replaced.map(share => share.createdAt));
		const rows: ShareRow[] =
			role !== null
				? [{ id: newId(), targetKind: target.kind, targetId: target.id, grantee: grantee.id, role, createdAt }]
				: entries.map(([targetId, sectionRole]) => ({
						id: newId(),
						targetKind: 'section',
						targetId,
						grantee: grantee.id,
						role: sectionRole,
						createdAt,
					}));
		// One row per statement: a Durable Object binds at most 100 parameters.
		for (const row of rows)
			db.insert(shares)
				.values({ userId: owner, ...row })
				.run();
		if (replaced.length || rows.length) syncAccess(db, server, owner, grantee.id);
		return personAccess(target, grantee, rows);
	});
}

export function revokeAccess({ db, space }: Store, owner: string, target: ShareTarget, grantee: string): void {
	space.change(server => {
		if (!targetExists(db, owner, target)) throw new ORPCError('NOT_FOUND', { message: 'No such target' });
		const deleted = db
			.delete(shares)
			.where(and(eq(shares.userId, owner), eq(shares.grantee, grantee), reachingTarget(db, owner, target)))
			.returning({ id: shares.id })
			.all();
		if (deleted.length) syncAccess(db, server, owner, grantee);
	});
}

/** Everyone `owner` shares anything with, which the account service keeps as who syncs this node. */
export const granteesOf = (db: Db, owner: string): string[] =>
	db
		.selectDistinct({ grantee: shares.grantee })
		.from(shares)
		.where(and(eq(shares.userId, owner), isNotNull(shares.grantee)))
		.all()
		.map(row => row.grantee!);

/** A guest gives up everything the space shares with them: their shares go, and their `access` rows with them. */
export function leaveShares({ db, space }: Store, owner: string, grantee: string): void {
	space.change(server => {
		const deleted = db
			.delete(shares)
			.where(and(eq(shares.userId, owner), eq(shares.grantee, grantee)))
			.returning({ id: shares.id })
			.all();
		if (deleted.length) syncAccess(db, server, owner, grantee);
	});
}

/** Public links through the agent API, so a guest cannot publish what it was shared. */

export async function listLinks(db: Db, owner: string, access: Access, origin: string) {
	requireManager(access);
	return shareViews(db, owner, origin, await sharesOf(db, owner, isNull(shares.grantee)));
}

export function createLink(
	store: Store,
	owner: string,
	access: Access,
	origin: string,
	target: ShareTarget,
	now: number,
) {
	requireManager(access);
	return createShare(store, owner, origin, target, null, 'view', now);
}

/** A link moves no one's `access` rows, so its delete takes no lock. */
export async function deleteLink(db: Db, owner: string, access: Access, id: string) {
	requireManager(access);
	const deleted = await db
		.delete(shares)
		.where(and(eq(shares.userId, owner), eq(shares.id, id), isNull(shares.grantee)))
		.returning({ id: shares.id });
	if (!deleted.length) throw new ORPCError('NOT_FOUND', { message: 'No such link' });
}

/**
 * Read by anyone holding the link: the share is checked before anything else of the space is read, then only the rows
 * the link reaches are loaded. Who made or finished a task, its import key, its attachments, and every place stay with
 * the owner: a link shows what the task is, not where the owner goes.
 */
export async function sharedView(app: App, ownerId: string, id: string): Promise<SharedView> {
	const [share] = await sharesOf(app.db, ownerId, and(eq(shares.id, id), isNull(shares.grantee)));
	if (!share) throw new ORPCError('NOT_FOUND', { message: 'No such link' });
	const [owner, links] = await Promise.all([personById(app.db, ownerId), loadLinks(app.db, ownerId)]);
	if (!owner) throw new ORPCError('NOT_FOUND', { message: 'No such link' });
	const { tasks, projects, sections, labels } = await loadScope(app.db, ownerId, scopeOf(links, [share]));
	return {
		target: { kind: share.targetKind, id: share.targetId },
		owner,
		tasks: tasks.map(task => ({
			...task,
			createdBy: null,
			completedBy: null,
			lastCompletedAt: null,
			sourceKey: undefined,
			attachments: [],
			github: [],
			location: null,
		})),
		projects,
		sections,
		labels: labels.map(label => ({ ...label, place: null })),
	};
}

const tokenView = ({ id, aiUserId, name, createdAt }: ApiToken): ApiToken => ({
	id,
	aiUserId,
	name,
	createdAt,
});

export async function listTokens(db: Db, owner: string): Promise<ApiToken[]> {
	return (await db.select().from(apiTokens).where(eq(apiTokens.userId, owner))).map(tokenView);
}

/** Only an AI this space was shared to by its owner, which `ai.create` arranges, can get a token. One select. */
async function ownAi(db: Db, owner: string, aiUserId: string) {
	const [ai] = await db
		.select({ id: people.id })
		.from(people)
		.innerJoin(shares, and(eq(shares.userId, owner), eq(shares.grantee, people.id)))
		.where(and(eq(people.id, aiUserId), eq(people.kind, 'ai'), eq(people.ownerId, owner)))
		.limit(1);
	if (!ai) throw new ORPCError('NOT_FOUND', { message: 'No such AI account' });
}

export async function createToken(
	db: Db,
	owner: string,
	origin: string,
	aiUserId: string,
	name: string,
	now: number,
): Promise<CreatedApiToken> {
	if (aiUserId !== owner) await ownAi(db, owner, aiUserId);
	const secret = randomSecret();
	const id = newId();
	await db.insert(apiTokens).values({
		userId: owner,
		id,
		aiUserId,
		name,
		tokenHash: await sha256(secret),
		createdAt: now,
	});
	const token = `pm.${owner}.${secret}`;
	return { id, token, prompt: agentPrompt(origin, token) };
}

export async function deleteToken(db: Db, owner: string, id: string): Promise<void> {
	const deleted = await db
		.delete(apiTokens)
		.where(and(eq(apiTokens.userId, owner), eq(apiTokens.id, id)))
		.returning({ id: apiTokens.id });
	if (!deleted.length) throw new ORPCError('NOT_FOUND', { message: 'No such token' });
}

/** An AI account was deleted: its tokens, shares, and `access` rows go. */
export function revokeAi({ db, space }: Store, owner: string, aiUserId: string): void {
	space.change(server => {
		db.delete(apiTokens)
			.where(and(eq(apiTokens.userId, owner), eq(apiTokens.aiUserId, aiUserId)))
			.run();
		db.delete(shares)
			.where(and(eq(shares.userId, owner), eq(shares.grantee, aiUserId)))
			.run();
		db.delete(webhooks)
			.where(and(eq(webhooks.userId, owner), eq(webhooks.createdBy, aiUserId)))
			.run();
		syncAccess(db, server, owner, aiUserId);
	});
}
