import { expect, test } from 'bun:test';
import { eq, sql } from 'drizzle-orm';
import { QuotaExceededError } from 'sync-engine/core';
import { access, taskAttachments, taskClients } from '../../../shared/db/schema';
import { shareWith, signUp, taskRow, testApp, upload } from '../test-app';
import { MANIFEST, memoryProgress, partName, restoreBackup, writeBackup, type BackupFiles } from './backup';
import { SERVER_TABLES } from './migrate';
import type { Db } from './sqlite';

const memoryFiles = (files = new Map<string, string>()): BackupFiles & { files: Map<string, string> } => ({
	files,
	read: async name => files.get(name) ?? null,
	write: async (name, body) => void files.set(name, body),
});

/** Each table's rows in an order that is the same in any database, since a restore stores them in the backup's. */
const everyRow = (db: Db) =>
	SERVER_TABLES.map(table =>
		db
			.select()
			.from(table)
			.all()
			.map(row => JSON.stringify(row))
			.sort(),
	);

test('a backup written in many small parts restores every row of every server table as it was', async () => {
	const app = await testApp();
	const owner = await signUp(app, 'Owner');
	const image = { id: crypto.randomUUID(), width: 640, height: 480 };
	const writes = Array.from({ length: 12 }, (_, index) => {
		const id = crypto.randomUUID();
		const values = taskRow(id, owner.person.id, `Task ${index} “quoted”\nwith a newline`, {
			attachments: JSON.stringify(index === 0 ? [image] : []),
			due: index % 2 ? JSON.stringify({ date: '2026-11-28', time: '18:30' }) : null,
		});
		return { op: 'put', table: 'tasks', id, values };
	});
	expect(await upload(app, owner, writes)).toEqual([]);

	const backup = memoryFiles();
	const manifest = await writeBackup(app.db, backup, new Date('2026-11-28T09:00:00Z'), {
		pageRows: 3,
		partChars: 2000,
	});
	expect(manifest.parts).toBeGreaterThan(3);
	expect(manifest.rows.tasks).toBe(12);

	const fresh = await testApp();
	const counts = await restoreBackup(fresh.db, backup, Date.now());
	expect(counts).toEqual(manifest.rows);
	expect(everyRow(fresh.db)).toEqual(everyRow(app.db));
});

test('a restore refuses a database that already holds a user', async () => {
	const fresh = await testApp();
	await signUp(fresh, 'Here');
	const empty = memoryFiles(new Map([[MANIFEST, JSON.stringify({ format: 2, at: '', parts: 0, rows: {} })]]));
	await expect(restoreBackup(fresh.db, empty, 1)).rejects.toThrow('restore: the database already holds users');
});

test('a restore that fails partway leaves the server tables empty', async () => {
	const app = await testApp();
	await signUp(app, 'Owner');
	const backup = memoryFiles();
	const manifest = await writeBackup(app.db, backup, new Date(), { pageRows: 2, partChars: 200 });
	backup.files.delete(partName(manifest.parts - 1));

	const fresh = await testApp();
	await expect(restoreBackup(fresh.db, backup, 1)).rejects.toThrow('is missing');
	expect(everyRow(fresh.db).flat()).toEqual([]);
});

test('a restore cut short resumes at the part after the last one it committed and ends with every row once', async () => {
	const app = await testApp();
	const owner = await signUp(app, 'Owner');
	const writes = Array.from({ length: 6 }, (_, index) => {
		const id = crypto.randomUUID();
		return { op: 'put', table: 'tasks', id, values: taskRow(id, owner.person.id, `Task ${index}`) };
	});
	expect(await upload(app, owner, writes)).toEqual([]);
	const backup = memoryFiles();
	const manifest = await writeBackup(app.db, backup, new Date(), { pageRows: 2, partChars: 500 });
	const cut = Math.floor(manifest.parts / 2);
	expect(cut).toBeGreaterThan(0);

	const fresh = await testApp();
	const progress = memoryProgress();
	const stalls: BackupFiles = {
		read: name => (name === partName(cut) ? new Promise(() => {}) : backup.read(name)),
		write: backup.write,
	};
	void restoreBackup(fresh.db, stalls, 1, progress);
	while (progress.load()?.part !== cut) await Promise.resolve();

	expect(await restoreBackup(fresh.db, backup, 1, progress)).toEqual(manifest.rows);
	expect(everyRow(fresh.db)).toEqual(everyRow(app.db));
});

test('a restore rebuilds missing projections and repairs non-canonical access ids', async () => {
	const app = await testApp();
	const owner = await signUp(app, 'Owner');
	const guest = await signUp(app, 'Guest');
	const taskId = crypto.randomUUID();
	const imageId = crypto.randomUUID();
	expect(
		await upload(app, owner, [
			{
				op: 'put',
				table: 'tasks',
				id: taskId,
				values: taskRow(taskId, owner.person.id, 'Shared pic', {
					attachments: JSON.stringify([{ id: imageId, width: 10, height: 10 }]),
				}),
			},
		]),
	).toEqual([]);
	await shareWith(app, owner, { kind: 'task', id: taskId }, guest.person.id, 'edit');

	const backup = memoryFiles();
	const manifest = await writeBackup(app.db, backup, new Date('2026-12-06T09:00:00Z'), {
		pageRows: 100,
		partChars: 1_000_000,
	});
	// Simulate an older backup with no `task_attachments` or `task_clients` rows and a corrupted `access.id`.
	const mutated = new Map<string, string>();
	for (const [name, body] of backup.files) {
		if (name === MANIFEST) {
			const { task_attachments: _, task_clients: __, ...rows } = manifest.rows;
			mutated.set(name, JSON.stringify({ ...manifest, rows }));
			continue;
		}
		const lines = body
			.split('\n')
			.map(line => JSON.parse(line) as [string, Record<string, unknown>])
			.filter(([table]) => table !== 'task_attachments' && table !== 'task_clients')
			.map(([table, row]) =>
				table === 'access'
					? JSON.stringify([table, { ...row, id: `corrupt:${row.entityId}` }])
					: JSON.stringify([table, row]),
			);
		mutated.set(name, lines.join('\n'));
	}

	const fresh = await testApp();
	await restoreBackup(fresh.db, memoryFiles(mutated), Date.now());
	expect(fresh.db.select().from(taskAttachments).all()).toEqual([
		{ owner: owner.person.id, attachmentId: imageId, taskId },
	]);
	expect(fresh.db.select().from(taskClients).all()).toEqual(app.db.select().from(taskClients).all());
	expect(fresh.db.select().from(access).where(eq(access.owner, owner.person.id)).all()).toEqual([
		{
			id: `${guest.person.id}:task:${taskId}`,
			grantee: guest.person.id,
			owner: owner.person.id,
			kind: 'task',
			entityId: taskId,
			role: 'edit',
		},
	]);
});

test('a restore interrupted by QuotaExceededError keeps its committed checkpoint and resumes cleanly', async () => {
	const app = await testApp();
	const owner = await signUp(app, 'Owner');
	const writes = Array.from({ length: 6 }, (_, index) => {
		const id = crypto.randomUUID();
		return { op: 'put', table: 'tasks', id, values: taskRow(id, owner.person.id, `Task ${index}`) };
	});
	expect(await upload(app, owner, writes)).toEqual([]);
	const backup = memoryFiles();
	const manifest = await writeBackup(app.db, backup, new Date(), { pageRows: 2, partChars: 500 });
	const cut = Math.floor(manifest.parts / 2);
	expect(cut).toBeGreaterThan(0);

	const fresh = await testApp();
	const progress = memoryProgress();
	const tripped: BackupFiles = {
		read: async name => {
			if (name === partName(cut)) {
				throw new QuotaExceededError({
					project: 'procrastimate',
					day: '2026-12-06',
					dimension: 'rows_written',
					count: 20_001,
					limit: 20_000,
					retryAfterSeconds: 3600,
				});
			}
			return backup.read(name);
		},
		write: backup.write,
	};
	await expect(restoreBackup(fresh.db, tripped, 1, progress)).rejects.toThrow(QuotaExceededError);
	expect(progress.load()?.part).toBe(cut);

	expect(await restoreBackup(fresh.db, backup, 1, progress)).toEqual(manifest.rows);
	expect(everyRow(fresh.db)).toEqual(everyRow(app.db));
});
