import { and, eq, inArray, sql } from 'drizzle-orm';
import { access, people, shares, tasks } from '../../shared/db/schema';
import { newId } from '../../shared/id';
import { namePrefixed, type Person } from '../../shared/sharing';
import type { Db } from './db/sqlite';
import { chunks } from './db/chunks';

/**
 * The people a node names, from its own `people` table: its AI accounts, and the humans it has met. A human's name
 * comes from the account service, with the request they signed or when the owner shares with them, and is kept here
 * so activity, share lists, and comments name them without asking it again.
 */

export function unknownPerson(id: string): Person {
	return { id, name: '', kind: 'human', ownerId: null };
}

const columns = { id: people.id, name: people.name, kind: people.kind, ownerId: people.ownerId };

export async function peopleById(db: Db, ids: readonly string[]): Promise<Map<string, Person>> {
	const wanted = [...new Set(ids)];
	if (!wanted.length) return new Map();
	const rows = chunks(wanted).flatMap(part => db.select(columns).from(people).where(inArray(people.id, part)).all());
	return new Map(rows.map(row => [row.id, row]));
}

export async function personById(db: Db, id: string): Promise<Person | null> {
	return (await peopleById(db, [id])).get(id) ?? null;
}

export async function personOf(db: Db, id: string): Promise<Person> {
	return (await personById(db, id)) ?? unknownPerson(id);
}

/** Keeps a human's current name. An id an AI account holds is never taken over. */
export function rememberHuman(db: Db, { id, name }: Pick<Person, 'id' | 'name'>): void {
	db.insert(people)
		.values({ id, name, kind: 'human', ownerId: null })
		.onConflictDoUpdate({ target: people.id, set: { name }, setWhere: eq(people.kind, 'human') })
		.run();
}

export const aiAccounts = (db: Db, ownerId: string): Person[] =>
	db
		.select(columns)
		.from(people)
		.where(and(eq(people.kind, 'ai'), eq(people.ownerId, ownerId)))
		.all();

/** An account that can never sign in: it acts through the API tokens its owner makes for it. */
export function createAiAccount(db: Db, ownerId: string, name: string): Person {
	const person: Person = { id: newId(), name, kind: 'ai', ownerId };
	db.insert(people).values(person).run();
	return person;
}

export function deleteAiAccount(db: Db, id: string): void {
	db.delete(people)
		.where(and(eq(people.id, id), eq(people.kind, 'ai')))
		.run();
}

const foreignMatch = (column: typeof tasks.createdBy | typeof tasks.completedBy) =>
	sql`${column} is not null and ${column} != ${tasks.userId}`;

/**
 * Who the caller may name in this space besides the account service's humans, matching a name prefix of `query` (or
 * all of them for an empty one). For the owner or their AI accounts (`guest === null`), that is the node's AI
 * accounts, everyone the owner shared with, and the owner. For a guest (`guest !== null`), private AI accounts of the
 * owner are included only when credited (`created_by` or `completed_by`) on a task the guest has `access` to, checked
 * via the partial `tasks_foreign_creator` / `tasks_foreign_completer` indexes and the `access` primary key.
 */
export function searchPeople(
	db: Db,
	owner: string,
	query: string,
	exclude: string | null,
	guest: string | null = null,
): Person[] {
	const q = query.trim();
	const matches = (row: Person) => row.id !== exclude && (!q || namePrefixed(row.name, q));
	if (guest !== null) {
		const found = new Map<string, Person>();
		for (const row of db.select(columns).from(people).where(eq(people.id, owner)).all()) {
			if (matches(row)) found.set(row.id, row);
		}
		const prefix = `${guest}:task:`;
		const seen = (aiId: string, column: typeof tasks.createdBy | typeof tasks.completedBy) =>
			db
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
				.where(and(eq(tasks.userId, owner), eq(column, aiId), foreignMatch(column)))
				.limit(1)
				.get();
		for (const ai of aiAccounts(db, owner)) {
			if (!matches(ai) || found.has(ai.id)) continue;
			if (seen(ai.id, tasks.createdBy) || seen(ai.id, tasks.completedBy)) found.set(ai.id, ai);
		}
		return [...found.values()];
	}
	const sources: Person[][] = [
		aiAccounts(db, owner),
		db
			.select(columns)
			.from(shares)
			.innerJoin(people, eq(people.id, shares.grantee))
			.where(eq(shares.userId, owner))
			.all(),
		db.select(columns).from(people).where(eq(people.id, owner)).all(),
	];
	const found = new Map<string, Person>();
	for (const row of sources.flat()) {
		if (found.has(row.id) || !matches(row)) continue;
		found.set(row.id, row);
	}
	return [...found.values()];
}
