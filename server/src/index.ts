import { mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { config, withLocalStandIns } from './config';
import { restoreBackup } from './db/backup';
import { folderFiles } from './db/backup-folder';
import { bunStore } from './db/bun-store';
import { serveDev } from './dev-server';
import { localBucket } from './local-bucket';
import env from './env';

/**
 * The Bun entry, which never reports to Sentry: only deploys do. Values env-manager leaves empty get the local
 * stand-ins. The database is a git-ignored SQLite file in `.data/`, one per checkout, so worktrees never share one,
 * with the attachments bucket in a folder beside it;
 * `PROCRASTIMATE_DATABASE` names another file, or `:memory:`, and `PROCRASTIMATE_RESTORE` a backup folder to load into
 * it while it holds no user (`scripts/backup.ts download` fetches one).
 */

const { API_PORT, ...settings } = env;
const bindings = await withLocalStandIns(settings);
const parsed = config({ ...bindings, LOCAL_AUTH: process.argv.includes('--sso') ? 'sso' : 'name' });
const root = join(import.meta.dir, '../..');
const file = process.env.PROCRASTIMATE_DATABASE ?? join(root, '.data', `${basename(root)}.sqlite`);
if (file !== ':memory:') mkdirSync(join(file, '..'), { recursive: true });
const store = bunStore(file);
// A backup, loaded into a database that holds no user yet; `restoreBackup` refuses any other.
const restore = process.env.PROCRASTIMATE_RESTORE;
if (restore) {
	const counts = await restoreBackup(store.db, folderFiles(restore), Date.now());
	console.log('Restored', restore, JSON.stringify(counts));
}
const bucket = localBucket(file === ':memory:' ? null : `${file}.bucket`);
const server = await serveDev(API_PORT, parsed, store, bucket);

console.log('Server running at:', server.url.href);
console.log('Database:', file, `(head ${store.space.head()})`);
console.log(
	'Ramble transcribes with:',
	parsed.ramble?.kind === 'cassette'
		? 'cassettes'
		: [parsed.ramble && 'ElevenLabs', parsed.gemini && 'Gemini Live'].filter(Boolean).join(', ') || 'nothing (off)',
);
