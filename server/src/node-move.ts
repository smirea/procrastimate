import { ensureSettings } from './app';
import { emptyTables, nodeBackup, restoreBackup, writeBackup, type BackupFiles } from './db/backup';
import type { Store } from './db/store';

/**
 * Moving a space between nodes, when its owner changes where their data lives. It is a backup taken on the old node
 * and restored on the new one, over the internet instead of through a bucket: the new node asks the old one for it
 * with a token the account service signed for the owner, so the two never need to know each other. The whole space
 * crosses in one answer, which bounds a move to what an object holds in memory; a task list is a few megabytes.
 * Attachment bytes are not rows and do not move with it.
 */

/** A backup's files by name: the manifest and its parts. */
export type NodeExport = { files: Record<string, string> };

function memoryFiles(files: Record<string, string> = {}): BackupFiles & NodeExport {
	return {
		files,
		read: async name => files[name] ?? null,
		write: async (name, body) => void (files[name] = body),
	};
}

export async function exportNode({ db, ownerId }: Store): Promise<NodeExport> {
	const backup = memoryFiles();
	await writeBackup(db, backup, new Date(), nodeBackup(ownerId));
	return { files: backup.files };
}

/**
 * Replaces everything this node holds with `exported`. A node is only ever told to by its owner, through the account
 * service, while the service still lists the old node, so nothing a device wrote here is lost: no device syncs it yet.
 */
export async function importNode(store: Store, exported: NodeExport, now: number): Promise<Record<string, number>> {
	const target = nodeBackup(store.ownerId);
	emptyTables(store.db, target);
	const rows = await restoreBackup(store.db, memoryFiles(exported.files), now, target);
	ensureSettings(store);
	return rows;
}

/** The old node's export, asked for as the owner. */
export async function fetchExport(from: string, token: string, fetcher: typeof fetch = fetch): Promise<NodeExport> {
	const url = URL.parse(from);
	const local = url?.hostname === 'localhost' || url?.hostname === '127.0.0.1';
	if (!url || (url.protocol !== 'https:' && !local)) throw new Error('A node’s address is https');
	const response = await fetcher(`${from.replace(/\/+$/, '')}/api/node/export`, {
		headers: { authorization: `Bearer ${token}` },
		signal: AbortSignal.timeout(60_000),
	});
	if (!response.ok) throw new Error(`The old node answered ${response.status}`);
	return (await response.json()) as NodeExport;
}
