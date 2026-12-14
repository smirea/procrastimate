import { mkdirSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import { config, withLocalStandIns } from './config';
import { CENTRAL_BACKUP, restoreBackup } from './db/backup';
import { folderFiles } from './db/backup-folder';
import { bunDatabase, bunStore } from './db/bun-store';
import { openCentral } from './db/store';
import { serveDev } from './dev-server';
import { localBucket } from './local-bucket';
import env from './env';

/**
 * The Bun entry, which never reports to Sentry: only deploys do. Values env-manager leaves empty get the local
 * stand-ins. The account service's database is a git-ignored SQLite file in `.data/`, one per checkout, so worktrees
 * never share one, with a folder of node databases beside it, one file per user, and the attachments bucket in
 * another. `PROCRASTIMATE_DATABASE` names another file, or `:memory:`, and `PROCRASTIMATE_RESTORE` a backup folder of
 * the account service to load into it while it holds no user (`scripts/backup.ts download` fetches one).
 */

const { API_PORT, ...settings } = env;
const bindings = await withLocalStandIns(settings);
const parsed = config(bindings);
const root = join(import.meta.dir, '../..');
const file = process.env.PROCRASTIMATE_DATABASE ?? join(root, '.data', `${basename(root)}.sqlite`);
const memory = file === ':memory:';
if (!memory) mkdirSync(`${file}.nodes`, { recursive: true });
const central = openCentral(bunDatabase(file));
// A backup, loaded into a database that holds no user yet; `restoreBackup` refuses any other.
const restore = process.env.PROCRASTIMATE_RESTORE;
if (restore) {
	const counts = await restoreBackup(central.db, folderFiles(restore), Date.now(), CENTRAL_BACKUP);
	console.log('Restored', restore, JSON.stringify(counts));
}
const bucket = localBucket(memory ? null : `${file}.bucket`);
// A user id is Better Auth's, letters and digits; anything else never names a file.
const nodeFile = (owner: string) =>
	memory ? ':memory:' : join(`${file}.nodes`, `${owner.replace(/[^\w-]/g, '_')}.sqlite`);
const { server } = await serveDev(
	API_PORT,
	parsed,
	{
		central,
		openNode: owner => bunStore(nodeFile(owner), owner),
		forgetNode: owner => {
			if (!memory) for (const suffix of ['', '-wal', '-shm']) rmSync(`${nodeFile(owner)}${suffix}`, { force: true });
		},
	},
	bucket,
);

console.log('Server running at:', server.url.href);
console.log('Database:', file);
console.log(
	'Ramble transcribes with:',
	parsed.ramble?.kind === 'cassette'
		? 'cassettes'
		: [parsed.ramble && 'ElevenLabs', parsed.gemini && 'Gemini Live'].filter(Boolean).join(', ') || 'nothing (off)',
);
