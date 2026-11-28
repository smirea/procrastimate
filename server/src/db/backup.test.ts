import { expect, test } from 'bun:test';
import { sql } from 'drizzle-orm';
import { signUp, taskRow, testApp, upload } from '../test-app';
import { MANIFEST, memoryProgress, partName, restoreBackup, writeBackup, type BackupFiles } from './backup';
import { SERVER_TABLES } from './migrate';
import type { Db } from './sqlite';

const memoryFiles = (files = new Map<string, string>()): BackupFiles & { files: Map<string, string> } => ({
	files,
	read: async name => files.get(name) ?? null,
	write: async (name, body) => void files.set(name, body),
});

const everyRow = (db: Db) =>
	SERVER_TABLES.map(table =>
		db
			.select()
			.from(table)
			.orderBy(sql`rowid`)
			.all(),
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
