/**
 * `wrangler dev` with the Worker's local stand-ins: `bun scripts/wrangler-dev.ts [wrangler dev args]`. The `App`
 * object keeps its SQLite under `.wrangler/state`, so it needs no service. A cron runs with
 * `curl 'http://localhost:8787/cdn-cgi/handler/scheduled?cron=0+9+*+*+*'`; the static assets answer `/__scheduled`.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dir, '..');
const passthrough = process.argv.slice(2);

if (!existsSync(join(root, '.dev.vars'))) {
	const written = spawnSync('bun', ['scripts/dev-vars.ts'], {
		cwd: root,
		stdio: 'inherit',
	});
	if (written.status !== 0) process.exit(written.status ?? 1);
}

const result = spawnSync(
	'bunx',
	['wrangler', 'dev', '--test-scheduled', '--var', 'APP_ENV:development', '--var', 'LOCAL_AUTH:name', ...passthrough],
	{
		cwd: root,
		stdio: 'inherit',
	},
);
process.exit(result.status ?? 1);
