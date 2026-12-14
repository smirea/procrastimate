import { defineSchema } from 'sync-engine/core';
import { COLUMN_VALUES } from './json.ts';
import { access, comments, labels, projects, reactions, reads, sections, settings, tasks } from './schema.ts';

/**
 * The synced tables as sync-engine sees them, in snapshot order, with the Zod shape of each JSON or narrowed column
 * as its validator. The server, the web worker, and the generated `SyncSchema.swift` all take their DDL from it.
 *
 * Each row names the node it syncs with: the owner of its space, whose node is the one copy every device agrees
 * with. A device syncs its own node and the node of everyone who shared with it, into one database.
 */
export const syncSchema = defineSchema({
	tables: { projects, sections, labels, tasks, comments, reactions, reads, settings, access },
	values: {
		tasks: COLUMN_VALUES.tasks,
		projects: COLUMN_VALUES.projects,
		sections: COLUMN_VALUES.sections,
		labels: COLUMN_VALUES.labels,
		reactions: COLUMN_VALUES.reactions,
		settings: COLUMN_VALUES.settings,
		access: COLUMN_VALUES.access,
	},
	sources: {
		projects: 'userId',
		sections: 'userId',
		labels: 'userId',
		tasks: 'userId',
		comments: 'userId',
		reactions: 'userId',
		reads: 'userId',
		settings: 'userId',
		access: 'owner',
	},
});

/** Every synced table's columns, which a node says of itself so the app can tell a node that is behind it. */
export const syncColumns: Record<string, string[]> = Object.fromEntries(
	syncSchema.tables.map(table => [table.name, table.columns.map(column => column.name)]),
);

/**
 * A node is behind the app when the app syncs a table or a column the node does not have: its owner must update it,
 * or what the app writes there is refused. A node ahead of the app is the app's to catch up with, not the node's.
 */
export const nodeBehind = (node: Record<string, string[]>, app: Record<string, string[]> = syncColumns): boolean =>
	Object.entries(app).some(([table, columns]) => {
		const has = node[table];
		return !has || columns.some(column => !has.includes(column));
	});
