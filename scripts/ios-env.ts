/**
 * Writes `app-ios/Config/Env.xcconfig` so Debug reads `dev` and Release reads `prod`, whatever `.env.local` is switched
 * to. `bun run env:ios` runs it with env-manager dev under `DEV_` names and prod under `PROD_`. Run directly, as CI
 * does, Debug takes the schema defaults Bun loads from `.env` and Release the pinned production URL.
 */
import { join } from 'node:path';

const rootPath = new URL('../', import.meta.url).pathname;
const wrangler = Bun.JSONC.parse(await Bun.file(join(rootPath, 'wrangler.jsonc')).text()) as {
	routes: { pattern: string }[];
};
/** The Worker's custom domain. `Config/Base.xcconfig` pins the same URL. */
const PROD_API_URL = `https://${wrangler.routes[0]!.pattern}`;

/** The app-ios target's variables. `optional` ones, like `SENTRY_ENVIRONMENT`, may stay empty. */
const KEYS = [
	{ name: 'API_URL', optional: false },
	{ name: 'SENTRY_ENVIRONMENT', optional: true },
];

const dev = (name: string) => process.env[`DEV_${name}`] || process.env[name] || '';
const prod = (name: string) => process.env[`PROD_${name}`] || '';

/** `123-abc.apps.googleusercontent.com` becomes the reversed scheme Google redirects to. Anything else keeps the placeholder. */
function googleUrlScheme(clientId: string): string {
	const match = /^([A-Za-z0-9-]+)\.apps\.googleusercontent\.com$/.exec(clientId.trim());
	return match ? `com.googleusercontent.apps.${match[1]}` : 'com.stefan.procrastimate';
}

if (prod('API_URL') && prod('API_URL') !== PROD_API_URL) {
	throw new Error(
		`prod API_URL is ${prod('API_URL')}, but Release is pinned to ${PROD_API_URL} in app-ios/Config/Base.xcconfig`,
	);
}
const lines = ['// Generated from env-manager dev and prod. Do not edit.'];
for (const key of KEYS) {
	const devValue = dev(key.name);
	// A missing prod `API_URL` uses the pinned production URL.
	const prodValue = prod(key.name) || (key.name === 'API_URL' ? PROD_API_URL : '');
	if (!key.optional && (!devValue || !prodValue)) {
		throw new Error(`${key.name} has no value for ${devValue ? 'prod' : 'dev'}`);
	}
	const setting = (config: 'Debug' | 'Release', value: string) =>
		`${key.name}[config=${config}] = ${value.replaceAll('//', '/$()/')}`;
	lines.push(setting('Debug', devValue), setting('Release', prodValue));
}
lines.push(
	`GOOGLE_URL_SCHEME[config=Debug] = ${googleUrlScheme(dev('GOOGLE_IOS_CLIENT_ID'))}`,
	`GOOGLE_URL_SCHEME[config=Release] = ${googleUrlScheme(prod('GOOGLE_IOS_CLIENT_ID'))}`,
);
await Bun.write(join(rootPath, 'app-ios/Config/Env.xcconfig'), `${lines.join('\n')}\n`);
console.log(`Wrote app-ios/Config/Env.xcconfig: ${KEYS.map(key => key.name).join(', ')}`);
