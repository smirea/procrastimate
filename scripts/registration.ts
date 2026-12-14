/**
 * Inspect or toggle public registration in production's `Central` Durable Object without a redeploy:
 *   bun run registration status
 *   bun run registration open
 *   bun run registration close
 */
import { PUBLIC_REGISTRATION_KEY } from '../server/src/better-auth';
import env from './env';

const WORKER = 'procrastimate';
const DO_CLASS = 'Central';
const DO_NAME = 'main';

const command = process.argv[2] ?? 'status';
if (command !== 'status' && command !== 'open' && command !== 'close') {
	throw new Error(`Unknown command "${command}". Usage: bun run registration <status|open|close>`);
}

const accountId = env.CLOUDFLARE_ACCOUNT_ID;
const apiToken = env.CLOUDFLARE_API_TOKEN;
if (!accountId || !apiToken) {
	throw new Error(
		'Missing CLOUDFLARE_ACCOUNT_ID or CLOUDFLARE_API_TOKEN. Run through `bun run registration <status|open|close>`.',
	);
}

type CfEnvelope<T> = { success: boolean; result: T | null; errors?: { code: number; message: string }[] };
type Namespace = { id: string; class?: string; script?: string };
type QueryResult = { results: { columns: string[]; rows: unknown[][] }[] };

async function cf<T>(path: string, init?: RequestInit): Promise<T> {
	const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}${path}`, {
		...init,
		headers: {
			authorization: `Bearer ${apiToken}`,
			'content-type': 'application/json',
			...init?.headers,
		},
	});
	const body = (await response.json()) as CfEnvelope<T>;
	if (!response.ok || !body.success || !body.result) {
		const message = body.errors?.map(error => `${error.code}: ${error.message}`).join('; ') || response.statusText;
		throw new Error(`Cloudflare API ${path} failed (${response.status}): ${message}`);
	}
	return body.result;
}

const namespaces = await cf<Namespace[]>('/workers/durable_objects/namespaces');
const appNamespace = namespaces.find(namespace => namespace.script === WORKER && namespace.class === DO_CLASS);
if (!appNamespace) {
	throw new Error(`Could not find Durable Object namespace ${WORKER}/${DO_CLASS}`);
}

const query = (queries: { sql: string; params?: unknown[] }[]) =>
	cf<QueryResult>(`/workers/durable_objects/namespaces/${appNamespace.id}/query/v2`, {
		method: 'POST',
		body: JSON.stringify({ durable_object_name: DO_NAME, jurisdiction: 'none', queries }),
	});

const readSql = 'SELECT value FROM server_config WHERE key = ?';
const upsertSql =
	'INSERT INTO server_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value';

const response =
	command === 'status'
		? await query([{ sql: readSql, params: [PUBLIC_REGISTRATION_KEY] }])
		: await query([
				{ sql: upsertSql, params: [PUBLIC_REGISTRATION_KEY, command === 'open' ? 'true' : 'false'] },
				{ sql: readSql, params: [PUBLIC_REGISTRATION_KEY] },
			]);

const raw = response.results.at(-1)?.rows[0]?.[0];
const value = typeof raw === 'string' ? raw : null;
const open = value === null || value.trim().toLowerCase() === 'true' || value.trim().toLowerCase() === '1';
console.log(
	`public_registration: ${open ? 'open' : 'closed'} (${value === null ? 'unset, default open' : `db="${value}"`})`,
);
