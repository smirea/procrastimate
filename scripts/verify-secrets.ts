/**
 * CI, before `wrangler deploy`: fails when the Worker lacks a secret production requires, so a deploy never ships a
 * Worker that cannot start. Reads secret names only, with the Cloudflare credentials in its environment.
 */
import { REQUIRED_WORKER_SECRETS } from '../server/src/config';

const result = Bun.spawnSync(['bunx', 'wrangler', 'secret', 'list', '--format', 'json'], {
	stdout: 'pipe',
	stderr: 'inherit',
});
if (result.exitCode !== 0) process.exit(result.exitCode);
// Wrangler can print a banner before its JSON.
const output = result.stdout.toString();
const onWorker = new Set(
	(JSON.parse(output.slice(output.indexOf('['))) as { name: string }[]).map(secret => secret.name),
);
const missing = REQUIRED_WORKER_SECRETS.filter(name => !onWorker.has(name));
if (missing.length) {
	console.error(
		`The Worker lacks required secrets: ${missing.join(', ')}. Set them in env-manager prod, then run bun run secrets:push.`,
	);
	process.exit(1);
}
console.log(`The Worker has every required secret: ${REQUIRED_WORKER_SECRETS.join(', ')}`);
