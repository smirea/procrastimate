/**
 * Writes `.dev.vars` for `wrangler dev`, which must exist so wrangler never falls back to the root `.env` schema.
 * It holds the Worker secrets found in the environment, which `bun run preview` fills from env-manager dev, and the
 * local stand-ins for the rest. Never prints a value.
 */
import { join } from 'node:path';
import { WORKER_SECRETS, withLocalStandIns } from '../server/src/config';

const rootPath = new URL('../', import.meta.url).pathname;
// What the last run wrote, kept as JSON beside wrangler's state so a generated VAPID pair survives the next run.
const rememberedPath = join(rootPath, '.wrangler/dev-vars.json');
const remembered = Bun.file(rememberedPath);
const existing = ((await remembered.exists()) ? await remembered.json() : {}) as Record<string, string>;

const fromEnvironment: Record<string, string> = {};
for (const name of WORKER_SECRETS) {
	const value = process.env[name];
	if (value) fromEnvironment[name] = value;
}
const secrets: Record<string, string> = await withLocalStandIns({ ...existing, ...fromEnvironment });
// wrangler's dotenv takes a single-quoted value literally but keeps the backslashes of `\"` in a double-quoted one,
// which broke the JSON signing key.
const quoted = (value: string) => (/['\n]/.test(value) ? JSON.stringify(value) : `'${value}'`);
await Bun.write(rememberedPath, JSON.stringify(secrets));
await Bun.write(
	join(rootPath, '.dev.vars'),
	Object.entries(secrets)
		.map(([name, value]) => `${name}=${quoted(value)}\n`)
		.join(''),
);
console.log(`Wrote .dev.vars: ${Object.keys(secrets).join(', ')}`);
