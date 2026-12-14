import { index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';

/**
 * The account service's own tables, beside Better Auth's: where each user's data lives, and who shares with whom,
 * which is all it knows of anyone's tasks (`docs/decisions/multi-tenant.md`).
 */

/**
 * Where a user's data lives, chosen once at sign-up and changed from Settings. No row means the user has not chosen
 * yet. A null `url` is a node this service hosts; otherwise the user's own Worker, checked before it is stored.
 * `held` says this service holds a copy of the space, which outlives a move to the user's own node until they ask
 * for it to go.
 */
export const nodes = sqliteTable('nodes', {
	userId: text('user_id').primaryKey(),
	url: text('url'),
	createdAt: integer('created_at').notNull(),
	held: integer('held', { mode: 'boolean' }).notNull().default(false),
});

/**
 * `owner` shares something with `grantee`, so the grantee's devices sync the owner's node. What is shared stays on
 * the owner's node, in its `shares` and `access` rows; the node says when they change, and this list follows.
 */
export const pointers = sqliteTable(
	'pointers',
	{
		owner: text('owner').notNull(),
		grantee: text('grantee').notNull(),
	},
	table => [
		primaryKey({ columns: [table.owner, table.grantee] }),
		index('pointers_grantee').on(table.grantee, table.owner),
	],
);

export const centralSchema = { nodes, pointers };
