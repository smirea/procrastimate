import { and, eq, inArray, sql } from 'drizzle-orm';
import { access, shares, tasks } from '../../shared/db/schema';
import { namePrefixed, type Person } from '../../shared/sharing';
import { user } from './db/auth-schema';
import type { Db } from './db/sqlite';
import { chunks } from './db/chunks';

/** People are Better Auth's users. Activity, share lists, and comments name them from the `user` table. */

export function unknownPerson(id: string): Person {
	return { id, name: '', kind: 'human', ownerId: null };
}

const asPerson = (row: { id: string; name: string; kind: 'human' | 'ai'; ownerId: string | null }): Person => row;

export async function peopleById(db: Db, ids: readonly string[]): Promise<Map<string, Person>> {
	const wanted = [...new Set(ids)];
	if (!wanted.length) return new Map();
	const rows = chunks(wanted).flatMap(part =>
		db
			.select({ id: user.id, name: user.name, kind: user.kind, ownerId: user.ownerId })
			.from(user)
			.where(inArray(user.id, part))
			.all(),
	);
	return new Map(rows.map(row => [row.id, asPerson(row)]));
}

export async function personById(db: Db, id: string): Promise<Person | null> {
	return (await peopleById(db, [id])).get(id) ?? null;
}

export async function personOf(db: Db, id: string): Promise<Person> {
	return (await personById(db, id)) ?? unknownPerson(id);
}

type PersonRow = { id: string; name: string; kind: 'human' | 'ai'; ownerId: string | null; email: string };

/** A human with the email the share sheet shows. An AI account's email is a placeholder nobody reads, so it has none. */
const withEmail = ({ email, ...row }: PersonRow): Person => (row.kind === 'human' ? { ...row, email } : asPerson(row));

/**
 * Every human but `exclude`, with their email, and the AI accounts `me` knows: its own, those it shared with, and those
 * that made or finished a task `me` sees (its own, or one its `access` rows name), so a guest names a co-guest's bot.
 * Each matches a name or email prefix of `query`, and an empty one lists them all. Anyone can list every user: the
 * share sheet offers them all, and sign-up is closed, so they are people Stefan let in.
 *
 * Reads `user` once up front so the common case (no foreign AI accounts matching `query`) returns without touching
 * `shares`, `tasks`, or `access`. When foreign AI accounts exist, membership is checked via `shares_grantee` and the
 * partial `tasks_foreign_creator` / `tasks_foreign_completer` indexes (an AI account never owns a space, so its id
 * always satisfies `created_by != user_id` and `completed_by != user_id`).
 */
export function searchPeople(db: Db, me: string, query: string, exclude: string | null = me): Person[] {
	const q = query.trim();
	const person = { id: user.id, name: user.name, kind: user.kind, ownerId: user.ownerId, email: user.email };
	const matches = (row: PersonRow) =>
		row.id !== exclude && (!q || namePrefixed(row.name, q) || (row.kind === 'human' && namePrefixed(row.email, q)));
	const allUsers = db.select(person).from(user).orderBy(user.name).all();
	const found = new Map<string, Person>();
	const foreignAi: PersonRow[] = [];
	for (const row of allUsers) {
		if (!matches(row)) continue;
		if (row.kind === 'human' || row.ownerId === me) {
			found.set(row.id, withEmail(row));
		} else {
			foreignAi.push(row);
		}
	}
	if (!foreignAi.length) return [...found.values()];

	const remaining = new Map(foreignAi.map(row => [row.id, row]));
	const include = (id: string) => {
		const row = remaining.get(id);
		if (!row) return;
		found.set(id, withEmail(row));
		remaining.delete(id);
	};

	for (const part of chunks([...remaining.keys()], 90)) {
		const granted = db
			.select({ grantee: shares.grantee })
			.from(shares)
			// Unary `+` keeps SQLite on `shares_grantee` instead of scanning all of `me`'s link shares.
			.where(and(sql`+${shares.userId} = ${me}`, inArray(shares.grantee, part)))
			.all();
		for (const row of granted) if (row.grantee) include(row.grantee);
	}
	if (!remaining.size) return [...found.values()];

	const foreignMatch = (column: typeof tasks.createdBy | typeof tasks.completedBy) =>
		sql`${column} is not null and ${column} != ${tasks.userId}`;

	for (const aiId of remaining.keys()) {
		const created = db
			.select({ id: tasks.id })
			.from(tasks)
			.where(and(eq(tasks.userId, me), eq(tasks.createdBy, aiId), foreignMatch(tasks.createdBy)))
			.limit(1)
			.get();
		if (created) {
			include(aiId);
			continue;
		}
		const completed = db
			.select({ id: tasks.id })
			.from(tasks)
			.where(and(eq(tasks.userId, me), eq(tasks.completedBy, aiId), foreignMatch(tasks.completedBy)))
			.limit(1)
			.get();
		if (completed) include(aiId);
	}
	if (!remaining.size) return [...found.values()];

	const sharedOwners = [
		...new Set(
			db
				.select({ owner: shares.userId })
				.from(shares)
				.where(eq(shares.grantee, me))
				.all()
				.map(row => row.owner),
		),
	];
	if (!sharedOwners.length) return [...found.values()];

	const prefix = `${me}:task:`;
	for (const owner of sharedOwners) {
		for (const aiId of remaining.keys()) {
			const seen = (column: typeof tasks.createdBy | typeof tasks.completedBy) =>
				db
					.select({ id: tasks.id })
					.from(tasks)
					.innerJoin(
						access,
						and(
							eq(access.id, sql`${prefix} || ${tasks.id}`),
							eq(access.grantee, me),
							eq(access.kind, 'task'),
							eq(access.entityId, tasks.id),
						),
					)
					.where(and(eq(tasks.userId, owner), eq(column, aiId), foreignMatch(column)))
					.limit(1)
					.get();
			if (seen(tasks.createdBy) || seen(tasks.completedBy)) include(aiId);
		}
		if (!remaining.size) break;
	}
	return [...found.values()];
}
