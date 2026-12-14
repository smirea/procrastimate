/**
 * Moving the account service's backups between R2 and disk, with Wrangler (a node's live under `nodes/<user>/`):
 *   bun scripts/backup.ts download <YYYY-MM-DD> <dir>   production's backup of that day to a folder, read-only
 *   bun scripts/backup.ts convert <dump.json> <dir>     a single-file dump from before backups were folders
 *   bun scripts/backup.ts stage <dir> [wrangler args]   a folder to `restore/pending/`, where an empty `Central` object
 *                                                       loads it on start; local Wrangler state unless `--remote`
 * The Bun server loads a folder through `PROCRASTIMATE_RESTORE`.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backupPrefix, backupWriter, CENTRAL_BACKUP, MANIFEST, partName, type Manifest } from '../server/src/db/backup';
import { folderFiles } from '../server/src/db/backup-folder';

const BUCKET = 'procrastimate-backups';
const RESTORE_PREFIX = CENTRAL_BACKUP.restore;
const root = join(import.meta.dir, '..');

function wrangler(args: string[]): boolean {
	const run = spawnSync('bunx', ['wrangler', ...args], { cwd: root, stdio: ['ignore', 'ignore', 'pipe'] });
	if (run.status === 0) return true;
	const said = run.stderr.toString();
	if (/does not exist|not found/i.test(said)) return false;
	throw new Error(`wrangler ${args.slice(0, 3).join(' ')} failed:\n${said}`);
}

const get = (key: string, file: string) =>
	wrangler(['r2', 'object', 'get', `${BUCKET}/${key}`, '--remote', '--file', file]);

/** A dump from before backups were folders: every table's rows in one JSON document. */
async function convert(dump: string, dir: string): Promise<Manifest> {
	const { at, tables } = (await Bun.file(dump).json()) as {
		at: string;
		tables: Record<string, Record<string, unknown>[]>;
	};
	const writer = backupWriter(folderFiles(dir), Object.keys(tables));
	for (const [table, rows] of Object.entries(tables)) for (const row of rows) await writer.add(table, row);
	return writer.finish(at);
}

async function download(day: string, dir: string): Promise<Manifest> {
	const prefix = backupPrefix(CENTRAL_BACKUP.root, new Date(`${day}T00:00:00Z`));
	if (get(`${prefix}${MANIFEST}`, join(dir, MANIFEST))) {
		const manifest = (await Bun.file(join(dir, MANIFEST)).json()) as Manifest;
		for (let index = 0; index < manifest.parts; index++) {
			if (!get(`${prefix}${partName(index)}`, join(dir, partName(index))))
				throw new Error(`${prefix} lacks part ${index}`);
		}
		return manifest;
	}
	const scratch = mkdtempSync(join(tmpdir(), 'procrastimate-backup-'));
	try {
		const legacy = join(scratch, 'dump.json');
		if (!get(prefix.replace(/\/$/, '.json'), legacy)) throw new Error(`No backup for ${day}`);
		return await convert(legacy, dir);
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
}

/** The parts go first and the manifest last, so the object never sees a backup with parts still missing. */
function stage(dir: string, args: string[]): string[] {
	const names = readdirSync(dir)
		.filter(name => name.endsWith('.ndjson'))
		.sort();
	const where = args.includes('--remote') ? args : ['--local', ...args];
	for (const name of [...names, MANIFEST]) {
		wrangler(['r2', 'object', 'put', `${BUCKET}/${RESTORE_PREFIX}${name}`, '--file', join(dir, name), ...where]);
	}
	return names;
}

const [command, first, second, ...rest] = process.argv.slice(2);
const usage = 'Usage: backup.ts download <YYYY-MM-DD> <dir> | convert <dump.json> <dir> | stage <dir> [wrangler args]';
if (command === 'download' && first && second) console.log(JSON.stringify(await download(first, second)));
else if (command === 'convert' && first && second) console.log(JSON.stringify(await convert(first, second)));
else if (command === 'stage' && first) {
	const parts = stage(
		first,
		[second, ...rest].filter((arg): arg is string => Boolean(arg)),
	);
	console.log(`Staged ${parts.length} parts and the manifest at ${BUCKET}/${RESTORE_PREFIX}`);
} else throw new Error(usage);
