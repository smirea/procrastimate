#!/usr/bin/env bun
/**
 * Deploys a node, one user's space, to the Cloudflare account wrangler is logged into, on the free plan:
 *
 *   bun run deploy:node --owner <user id> --issuer https://procrastimate.stf.lol [--files]
 *
 * The first run keeps its answers in `.node.json`, so an update is `git pull && bun install && bun run deploy:node`.
 * `--files` adds an R2 bucket for attachments and the node's daily backup; R2 is free at this size but asks the
 * account for a payment method, so a node runs without one and says it stores no attachments. The app's own prompts
 * (`shared/node-prompts.ts`) run this. See `docs/decisions/multi-tenant.md`.
 *
 * For work on the node itself: `--dry-run` builds it and deploys nothing, and `--dev <port>` serves it on this machine
 * with `wrangler dev`, where `--files` is a local bucket. Neither keeps its answers.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

type Kept = { owner: string; issuer: string; files: boolean };

const root = join(import.meta.dir, '..');
const KEPT = join(root, '.node.json');
const BUCKET = 'procrastimate-node';

const { values } = parseArgs({
	options: {
		owner: { type: 'string' },
		issuer: { type: 'string' },
		files: { type: 'boolean' },
		'dry-run': { type: 'boolean' },
		dev: { type: 'string' },
	},
});
const dryRun = values['dry-run'] ?? false;
const devPort = values.dev;
const deploying = !dryRun && devPort === undefined;
const before: Partial<Kept> = existsSync(KEPT) ? (JSON.parse(readFileSync(KEPT, 'utf8')) as Kept) : {};
const owner = values.owner ?? before.owner;
const issuer = (values.issuer ?? before.issuer)?.replace(/\/+$/, '');
const files = values.files ?? before.files ?? false;
if (!owner || !issuer) {
	console.error(
		'The first deploy needs --owner <user id> and --issuer <the account service, such as https://procrastimate.stf.lol>.',
	);
	process.exit(1);
}

function run(command: string[], { quiet = false } = {}): { ok: boolean; output: string } {
	const result = spawnSync(command[0]!, command.slice(1), {
		cwd: root,
		encoding: 'utf8',
		stdio: quiet ? 'pipe' : ['inherit', 'pipe', 'inherit'],
	});
	const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
	if (!quiet) process.stdout.write(result.stdout ?? '');
	return { ok: result.status === 0, output };
}

run(['bun', 'run', 'generate'], { quiet: true });

const base = readFileSync(join(root, 'wrangler.node.jsonc'), 'utf8');
// Wrangler reads paths relative to the config, and the generated one lives a folder down.
let config = base.replace('"main": "server/src/node-worker.ts"', '"main": "../server/src/node-worker.ts"');
config = config.replace('"$schema": "node_modules/', '"$schema": "../node_modules/');
if (files && deploying) {
	const made = run(['bunx', 'wrangler', 'r2', 'bucket', 'create', BUCKET], { quiet: true });
	if (!made.ok && !/already exists/i.test(made.output)) {
		console.error(made.output);
		console.error(
			'Could not make the R2 bucket. Enable R2 in the Cloudflare dashboard (free, but it asks for a payment method), or deploy without --files.',
		);
		process.exit(1);
	}
}
if (files) {
	const buckets = ['BACKUPS', 'ATTACHMENTS'].map(binding => `{ "binding": "${binding}", "bucket_name": "${BUCKET}" }`);
	config = config.replace(/\n}\s*$/, `\n\t"r2_buckets": [${buckets.join(', ')}],\n}\n`);
}
mkdirSync(join(root, '.wrangler'), { recursive: true });
const generated = join(root, '.wrangler', 'node.jsonc');
writeFileSync(generated, config);

const version = run(['git', 'rev-parse', 'HEAD'], { quiet: true }).output.trim();
const vars = [`OWNER_USER_ID:${owner}`, `AUTH_ISSUER:${issuer}`, `NODE_VERSION:${version}`].flatMap(pair => [
	'--var',
	pair,
]);
if (devPort !== undefined) {
	const served = spawnSync('bunx', ['wrangler', 'dev', '-c', generated, '--port', devPort, ...vars], {
		cwd: root,
		stdio: 'inherit',
	});
	process.exit(served.status ?? 1);
}
const deployed = run(['bunx', 'wrangler', 'deploy', '-c', generated, ...(dryRun ? ['--dry-run'] : []), ...vars]);
if (!deployed.ok) process.exit(1);
if (dryRun) process.exit(0);
writeFileSync(KEPT, `${JSON.stringify({ owner, issuer, files } satisfies Kept, null, '\t')}\n`);

const address = /https:\/\/[\w.-]+\.workers\.dev/.exec(deployed.output)?.[0];
console.log(address ? `\nYour node: ${address}` : '\nDeployed. The address is in the output above.');
