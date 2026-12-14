import { expect, test } from 'bun:test';
import { eq, sql } from 'drizzle-orm';
import { QuotaExceededError } from 'sync-engine/core';
import { access, taskAttachments, taskClients } from '../../../shared/db/schema';
import { shareWith, signUp, taskRow, testApp, upload } from '../test-app';
import {
	CENTRAL_BACKUP,
	MANIFEST,
	memoryProgress,
	nodeBackup,
	partName,
	restoreBackup,
	writeBackup,
	type BackupFiles,
} from './backup';
import { bunStore } from './bun-store';
import { NODE_TABLES } from './migrate';
import type { Db } from './sqlite';

const memoryFiles = (files = new Map<string, string>()): BackupFiles & { files: Map<string, string> } => ({
	files,
	read: async name => files.get(name) ?? null,
	write: async (name, body) => void files.set(name, body),
});

/** A node's database before anything ran on it, as a restore finds it. */
const freshNode = (owner: string) => bunStore(':memory:', owner).db;

/** Each table's rows in an order that is the same in any database, since a restore stores them in the backup's. */
const everyRow = (db: Db) =>
	NODE_TABLES.map(table =>
		db
			.select()
			.from(table)
			.all()
			.map(row => JSON.stringify(row))
			.sort(),
	);

test('a node’s backup written in many small parts restores every row of every one of its tables as it was', async () => {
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
	const target = nodeBackup(owner.person.id);
	const source = app.dbOf(owner.person.id);
	const manifest = await writeBackup(source, backup, new Date('2026-11-28T09:00:00Z'), target, {
		pageRows: 3,
		partChars: 2000,
	});
	expect(manifest.parts).toBeGreaterThan(3);
	expect(manifest.rows.tasks).toBe(12);

	const fresh = freshNode(owner.person.id);
	const counts = await restoreBackup(fresh, backup, Date.now(), target);
	expect(counts).toEqual(manifest.rows);
	expect(everyRow(fresh)).toEqual(everyRow(source));
});

test('a restore refuses an account database that already holds a user, and a node that already holds a task', async () => {
	const fresh = await testApp();
	const here = await signUp(fresh, 'Here');
	const id = crypto.randomUUID();
	expect(
		await upload(fresh, here, [{ op: 'put', table: 'tasks', id, values: taskRow(id, here.person.id, 'Kept') }]),
	).toEqual([]);
	const empty = memoryFiles(new Map([[MANIFEST, JSON.stringify({ format: 2, at: '', parts: 0, rows: {} })]]));
	const refusal = 'restore: the database already holds data';
	await expect(restoreBackup(fresh.central.db, empty, 1, CENTRAL_BACKUP)).rejects.toThrow(refusal);
	await expect(restoreBackup(fresh.dbOf(here.person.id), empty, 1, nodeBackup(here.person.id))).rejects.toThrow(
		refusal,
	);
});

test('a restore that fails partway leaves the tables empty', async () => {
	const app = await testApp();
	const owner = await signUp(app, 'Owner');
	const backup = memoryFiles();
	const target = nodeBackup(owner.person.id);
	const manifest = await writeBackup(app.dbOf(owner.person.id), backup, new Date(), target, {
		pageRows: 2,
		partChars: 200,
	});
	backup.files.delete(partName(manifest.parts - 1));

	const fresh = freshNode(owner.person.id);
	await expect(restoreBackup(fresh, backup, 1, target)).rejects.toThrow('is missing');
	expect(everyRow(fresh).flat()).toEqual([]);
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
	const target = nodeBackup(owner.person.id);
	const source = app.dbOf(owner.person.id);
	const manifest = await writeBackup(source, backup, new Date(), target, { pageRows: 2, partChars: 500 });
	const cut = Math.floor(manifest.parts / 2);
	expect(cut).toBeGreaterThan(0);

	const fresh = freshNode(owner.person.id);
	const progress = memoryProgress();
	const stalls: BackupFiles = {
		read: name => (name === partName(cut) ? new Promise(() => {}) : backup.read(name)),
		write: backup.write,
	};
	void restoreBackup(fresh, stalls, 1, target, progress);
	while (progress.load()?.part !== cut) await Promise.resolve();

	expect(await restoreBackup(fresh, backup, 1, target, progress)).toEqual(manifest.rows);
	expect(everyRow(fresh)).toEqual(everyRow(source));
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
	const target = nodeBackup(owner.person.id);
	const source = app.dbOf(owner.person.id);
	const manifest = await writeBackup(source, backup, new Date('2026-12-06T09:00:00Z'), target, {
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

	const fresh = freshNode(owner.person.id);
	await restoreBackup(fresh, memoryFiles(mutated), Date.now(), target);
	expect(fresh.select().from(taskAttachments).all()).toEqual([
		{ owner: owner.person.id, attachmentId: imageId, taskId },
	]);
	expect(fresh.select().from(taskClients).all()).toEqual(source.select().from(taskClients).all());
	expect(fresh.select().from(access).where(eq(access.owner, owner.person.id)).all()).toEqual([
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
	const target = nodeBackup(owner.person.id);
	const source = app.dbOf(owner.person.id);
	const manifest = await writeBackup(source, backup, new Date(), target, { pageRows: 2, partChars: 500 });
	const cut = Math.floor(manifest.parts / 2);
	expect(cut).toBeGreaterThan(0);

	const fresh = freshNode(owner.person.id);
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
	await expect(restoreBackup(fresh, tripped, 1, target, progress)).rejects.toThrow(QuotaExceededError);
	expect(progress.load()?.part).toBe(cut);

	expect(await restoreBackup(fresh, backup, 1, target, progress)).toEqual(manifest.rows);
	expect(everyRow(fresh)).toEqual(everyRow(source));
});
