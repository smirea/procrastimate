import { and, eq, inArray, ne } from 'drizzle-orm';
import type { Home, Source, Sources } from '../../shared/api/contract';
import { namePrefixed, type Person } from '../../shared/sharing';
import { user } from './db/auth-schema';
import { nodes, pointers } from './db/central-schema';
import { chunks } from './db/chunks';
import type { Db } from './db/sqlite';

/**
 * The account service's directory: where each user's data lives, and whose nodes a user's devices sync. It is all the
 * service knows of anyone's tasks. A node says when its share list changed; one on its owner's account is not
 * believed but asked back at the address on record, since anyone can call the service.
 */

/**
 * What a hosted node's routes hang off: a path on this service, which a client resolves against the address it
 * reaches the service at. The service cannot name that address itself behind a development proxy.
 */
export const hostedNodeUrl = (userId: string) => `/n/${userId}`;
/** `/n/<userId>/api/...` on the service's origin: the user, and the node's own path. */
export const HOSTED_NODE_PATH = /^\/n\/([^/]+)(\/api\/.*)$/;

type NodeRow = typeof nodes.$inferSelect;
const homeOfRow = (row: NodeRow): Home => ({ kind: row.url === null ? 'hosted' : 'own', url: row.url });
const urlOfRow = (row: NodeRow) => row.url ?? hostedNodeUrl(row.userId);

export const nodeOf = (db: Db, userId: string): NodeRow | undefined =>
	db.select().from(nodes).where(eq(nodes.userId, userId)).get();

export function homeOf(db: Db, userId: string): Home | null {
	const row = nodeOf(db, userId);
	return row ? homeOfRow(row) : null;
}

/** A home as the directory keeps it: a node's address on its owner's account, or null for one this service hosts. */
export const homeAddress = (home: Home) => (home.kind === 'own' && home.url ? home.url.replace(/\/+$/, '') : null);

/** `held` is whether this service already holds the user's space: rows from before nodes, or a node it hosted. */
export function setHome(db: Db, userId: string, home: Home, now: number, held: boolean): void {
	const url = homeAddress(home);
	const keeps = held || url === null;
	db.insert(nodes)
		.values({ userId, url, createdAt: now, held: keeps })
		.onConflictDoUpdate({ target: nodes.userId, set: { url, held: keeps } })
		.run();
}

export function forgotHosted(db: Db, userId: string): void {
	db.update(nodes).set({ held: false }).where(eq(nodes.userId, userId)).run();
}

/**
 * The caller's own node first, then the node of everyone who shares with them and has one. An owner who shares and
 * later loses their account simply drops out.
 */
export function sourcesOf(db: Db, userId: string): Sources {
	const own = nodeOf(db, userId);
	const owners = db
		.select({ owner: pointers.owner })
		.from(pointers)
		.where(eq(pointers.grantee, userId))
		.all()
		.map(row => row.owner);
	const ids = [...(own ? [userId] : []), ...owners.filter(owner => owner !== userId)];
	const rows = new Map(
		chunks(ids)
			.flatMap(part => db.select().from(nodes).where(inArray(nodes.userId, part)).all())
			.map(row => [row.userId, row]),
	);
	const names = new Map(
		chunks(ids)
			.flatMap(part => db.select({ id: user.id, name: user.name }).from(user).where(inArray(user.id, part)).all())
			.map(row => [row.id, row.name]),
	);
	const sources: Source[] = ids.flatMap(id => {
		const row = rows.get(id);
		return row && names.has(id) ? [{ id, url: urlOfRow(row), name: names.get(id)! }] : [];
	});
	return { user: userId, home: own ? homeOfRow(own) : null, leftover: !!own?.url && own.held, sources };
}

/** Replaces everyone `owner` shares with. Only humans with an account are kept: an AI account lives on the owner's node. */
export function setGrantees(db: Db, owner: string, grantees: readonly string[]): void {
	const wanted = [...new Set(grantees)].filter(id => id !== owner);
	const humans = new Set(
		chunks(wanted).flatMap(part =>
			db
				.select({ id: user.id })
				.from(user)
				.where(and(inArray(user.id, part), eq(user.kind, 'human')))
				.all()
				.map(row => row.id),
		),
	);
	db.transaction(tx => {
		tx.delete(pointers).where(eq(pointers.owner, owner)).run();
		for (const grantee of humans) tx.insert(pointers).values({ owner, grantee }).run();
	});
}

export function humanById(db: Db, id: string): Pick<Person, 'id' | 'name'> | null {
	const row = db
		.select({ id: user.id, name: user.name })
		.from(user)
		.where(and(eq(user.id, id), eq(user.kind, 'human')))
		.get();
	return row ?? null;
}

export const emailOf = (db: Db, id: string): string | null =>
	db.select({ email: user.email }).from(user).where(eq(user.id, id)).get()?.email ?? null;

/**
 * Every human but `exclude`, with their email, matching a name or email prefix of `query`, or all of them for an
 * empty one. Anyone signed in can list every user: the share sheet offers them all, and sign-up is closed, so they
 * are people Stefan let in.
 */
export function searchHumans(db: Db, query: string, exclude: string | null): Person[] {
	const q = query.trim();
	return db
		.select({ id: user.id, name: user.name, email: user.email })
		.from(user)
		.where(and(eq(user.kind, 'human'), exclude === null ? undefined : ne(user.id, exclude)))
		.orderBy(user.name)
		.all()
		.filter(row => !q || namePrefixed(row.name, q) || namePrefixed(row.email, q))
		.map(row => ({ ...row, kind: 'human' as const, ownerId: null }));
}
