import { betterAuth } from 'better-auth';
import { APIError } from 'better-auth/api';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { stfPlugin } from './stf';
import { bearer } from 'better-auth/plugins';
import type { AuthMethods } from '../../shared/api/contract';
import { serverConfig, settings } from '../../shared/db/schema';
import { eq } from 'drizzle-orm';
import type { Person } from '../../shared/sharing';
import type { App } from './app';
import { authSchema } from './db/auth-schema';
import type { Db } from './db/sqlite';
import type { Store } from './db/store';
import type { AppleSecret, Config } from './config';
import { reportError } from './sentry';
import { base64Decode, signJwt } from './jwt';

/** A year. Days offline must not sign the account out; a day online extends the session. */
const SESSION_SECONDS = 60 * 60 * 24 * 365;
const SESSION_UPDATE_SECONDS = 60 * 60 * 24;
/** How long a request trusts the signed session cookie before reading the session row again. */
const COOKIE_CACHE_SECONDS = 60 * 5;
const APPLE_BUNDLE_ID = 'com.stefan.procrastimate';
export const PUBLIC_REGISTRATION_KEY = 'public_registration';
const REGISTRATION_EMAIL = 'steven.mirea@gmail.com';
const REGISTRATION_CLOSED = 'Not public yet, you know who to talk to for access';
const ALLOWED_HOSTS = [
	'procrastimate.stf.lol',
	'procrastimate.localhost:6120',
	'127.0.0.1:*',
	'localhost:*',
	'procrastimate.test',
];

const TRUSTED_ORIGINS = [
	'https://procrastimate.stf.lol',
	'http://procrastimate.localhost:6120',
	'http://127.0.0.1:6125',
	'http://127.0.0.1:6120',
	'http://127.0.0.1:6121',
	'http://localhost:6125',
	'http://localhost:6120',
	'https://procrastimate.test',
	'http://procrastimate.test',
];

/** Loopback ports are chosen by the dev server and the test suite, so they cannot be listed one by one. */
function trustedOrigins(request?: Request): string[] {
	const origin = request?.headers.get('origin') ?? '';
	const loopback = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin) ? [origin] : [];
	return [...TRUSTED_ORIGINS, ...loopback];
}

type Where = { field: string; value: string };

type UserRow = { id: string; email: string; name: string; kind?: 'human' | 'ai' | null; ownerId?: string | null };

export type Auth = {
	handler: (request: Request) => Promise<Response>;
	api: { getSession: (input: { headers: Headers }) => Promise<{ user: UserRow; session: { id: string } } | null> };
	$context: Promise<{
		adapter: {
			create: <T>(data: { model: string; data: Record<string, unknown> }) => Promise<T>;
			findOne: <T>(data: { model: string; where: Where[] }) => Promise<T | null>;
			findMany: <T>(data: { model: string; where?: Where[] }) => Promise<T[]>;
		};
		internalAdapter: { deleteUser: (userId: string) => Promise<void> };
	}>;
};

/** A provider without credentials is hidden, so CI boots without them. */
export function authMethods({ localAuth }: Config): AuthMethods {
	return {
		local: localAuth === 'name',
		localSso: localAuth === 'sso',
		// Already-installed iOS clients still read these flags.
		email: true,
		google: false,
		apple: false,
		googleIosClientId: null,
		appleNative: false,
	};
}

/** Apple's client secret is an ES256 JWT. A stored JWT wins; otherwise the Worker mints one from the .p8. */
async function appleClientSecret(secret: AppleSecret, servicesId: string | null): Promise<string> {
	if (secret.kind === 'stored') return secret.jwt;
	const { teamId, keyId, pem } = secret;
	const subject = servicesId ?? APPLE_BUNDLE_ID;
	const body = pem
		.replace(/-----BEGIN PRIVATE KEY-----/, '')
		.replace(/-----END PRIVATE KEY-----/, '')
		.replace(/\s/g, '');
	const key = await crypto.subtle.importKey(
		'pkcs8',
		base64Decode(body),
		{ name: 'ECDSA', namedCurve: 'P-256' },
		false,
		['sign'],
	);
	const now = Math.floor(Date.now() / 1000);
	const claims = {
		iss: teamId,
		iat: now,
		exp: now + 60 * 60 * 24 * 150,
		aud: 'https://appleid.apple.com',
		sub: subject,
	};
	return signJwt({ alg: 'ES256', kid: keyId, typ: 'JWT' }, claims, key, { name: 'ECDSA', hash: 'SHA-256' });
}

async function socialProviders({ google, apple }: Config) {
	const providers: Record<string, unknown> = {};
	const googleIds = [google.web?.clientId, google.iosClientId].filter(id => id !== undefined && id !== null);
	if (googleIds.length) {
		providers.google = {
			clientId: googleIds.length === 1 ? googleIds[0] : googleIds,
			clientSecret: google.web?.clientSecret ?? 'ios-id-token-only',
		};
	}
	if (apple) {
		const appleSecret = await appleClientSecret(apple.secret, apple.servicesId);
		const ids = [apple.servicesId, APPLE_BUNDLE_ID].filter(id => id !== null);
		providers.apple = {
			clientId: ids.length === 1 ? ids[0] : ids,
			clientSecret: appleSecret,
			// `appBundleIdentifier` alone would drop the Services ID from the accepted audiences.
			audience: ids,
		};
	}
	return providers;
}

/** Signing Apple's secret is a WebCrypto call, so the providers are built once per config, not per request. */
const providersByConfig = new WeakMap<Config, Promise<Record<string, unknown>>>();
function cachedProviders(config: Config) {
	const existing = providersByConfig.get(config);
	if (existing) return existing;
	const created = socialProviders(config);
	providersByConfig.set(config, created);
	return created;
}

/** Missing row means open; any row other than `true` or `1` closes registration to everyone but Stefan. */
export function isPublicRegistrationOpen(db: Db): boolean {
	const row = db
		.select({ value: serverConfig.value })
		.from(serverConfig)
		.where(eq(serverConfig.key, PUBLIC_REGISTRATION_KEY))
		.get();
	if (!row) return true;
	const value = row.value.trim().toLowerCase();
	return value === 'true' || value === '1';
}

export function setPublicRegistration(db: Db, open: boolean): void {
	const value = open ? 'true' : 'false';
	db.insert(serverConfig)
		.values({ key: PUBLIC_REGISTRATION_KEY, value })
		.onConflictDoUpdate({ target: serverConfig.key, set: { value } })
		.run();
}

/**
 * Better Auth on the app database, whose additive migration creates its tables. Its adapter runs without
 * transactions: SQLite here is synchronous, and Drizzle's synchronous transaction cannot wait on the adapter's awaits.
 */
export async function createAuth(config: Config, store: Store): Promise<Auth> {
	const { db } = store;
	const options = {
		appName: 'procrastimate',
		secret: config.authSecret,
		baseURL: {
			allowedHosts: ALLOWED_HOSTS,
			protocol: 'auto' as const,
			fallback: 'https://procrastimate.stf.lol',
		},
		trustedOrigins,
		database: drizzleAdapter(db, { provider: 'sqlite', schema: authSchema, transaction: false }),
		emailAndPassword: { enabled: config.localAuth === 'name' },
		// `input: false` keeps sign-up from claiming to be an AI account or naming an owner.
		user: {
			additionalFields: {
				kind: { type: 'string', required: false, defaultValue: 'human', input: false },
				ownerId: { type: 'string', required: false, input: false },
			},
		},
		socialProviders: config.localAuth === 'name' ? await cachedProviders(config) : {},
		// Settings exist for every user from sign-up; clients only ever patch them.
		databaseHooks: {
			user: {
				create: {
					// Runs for email sign-up and both social flows; AI accounts go through the raw adapter, which skips hooks.
					before: async (user: { email: string }) => {
						if (!isPublicRegistrationOpen(db) && user.email.toLowerCase() !== REGISTRATION_EMAIL) {
							throw new APIError('FORBIDDEN', { code: 'REGISTRATION_CLOSED', message: REGISTRATION_CLOSED });
						}
					},
					// Through the engine, so the row syncs to the user's devices like any other.
					after: async (user: { id: string }) => {
						store.space.change(server => {
							if (!db.select({ id: settings.id }).from(settings).where(eq(settings.id, user.id)).get()) {
								server.put('settings', user.id, { user_id: user.id });
							}
						});
					},
				},
			},
		},
		session: {
			expiresIn: SESSION_SECONDS,
			updateAge: SESSION_UPDATE_SECONDS,
			cookieCache: { enabled: true, maxAge: COOKIE_CACHE_SECONDS },
		},
		plugins: [bearer(), stfPlugin(config, store, () => isPublicRegistrationOpen(db))],
		// Cloudflare sets `cf-connecting-ip` to the client and a client cannot forge it; Better Auth's default, the
		// `x-forwarded-for` a client can prefill, sends anyone whose chain is not exactly one address to one shared bucket.
		advanced: {
			trustedProxyHeaders: true,
			cookiePrefix: 'procrastimate',
			ipAddress: { ipAddressHeaders: ['cf-connecting-ip'] },
		},
		// Counters in the database, so every Worker isolate enforces the same limits.
		rateLimit: config.authRateLimit ? { enabled: true, storage: 'database' as const } : { enabled: false },
		telemetry: { enabled: false },
		// Better Auth answers its own failures, a 500 included, so they reach Sentry only through its logger.
		logger: {
			log: (level: 'debug' | 'info' | 'warn' | 'error', message: string, ...args: unknown[]) => {
				console[level](`better-auth: ${message}`, ...args);
				if (level !== 'error') return;
				const error = args.find(arg => arg instanceof Error) ?? new Error(`better-auth: ${message}`);
				reportError(error, 'error', { message, args });
			},
		},
	};
	return betterAuth(options as never) as Auth;
}

export type SessionUser = Person & { email: string };

const asPerson = (row: UserRow): Person => ({
	id: row.id,
	name: row.name,
	kind: row.kind ?? 'human',
	ownerId: row.ownerId ?? null,
});

/**
 * Better Auth throws where its handler would answer an error. A refused credential is no session; anything else, a
 * database that cannot be read above all, stays an error, so the request answers 5xx and the clients keep their
 * session instead of signing out on the 401 a swallowed failure would turn into.
 */
export async function readSession(request: Request, app: App): Promise<SessionUser | null> {
	return (await readSessionRow(request, app))?.user ?? null;
}

/** The session's user with the id of its `session` row, which a sync socket reads again before it sends changes. */
export async function readSessionRow(
	request: Request,
	{ auth }: App,
): Promise<{ user: SessionUser; session: string } | null> {
	const found = await auth.api.getSession({ headers: request.headers }).catch((error: unknown) => {
		if (error instanceof APIError && error.statusCode === 401) return null;
		throw error;
	});
	if (!found?.user.id) return null;
	return { user: { ...asPerson(found.user), email: found.user.email ?? '' }, session: found.session.id };
}

const users = async ({ auth }: App) => (await auth.$context).adapter;

export async function aiAccounts(app: App, ownerId: string): Promise<Person[]> {
	const rows = await (
		await users(app)
	).findMany<UserRow>({ model: 'user', where: [{ field: 'ownerId', value: ownerId }] });
	return rows.filter(row => row.kind === 'ai').map(asPerson);
}

/** A user that can never sign in: no credential row, and an email nobody receives. */
export async function createAiUser(app: App, ownerId: string, name: string): Promise<Person> {
	const now = new Date();
	const row = await (
		await users(app)
	).create<UserRow>({
		model: 'user',
		data: {
			name,
			email: `ai-${crypto.randomUUID()}@ai.procrastimate.invalid`,
			emailVerified: false,
			kind: 'ai',
			ownerId,
			createdAt: now,
			updatedAt: now,
		},
	});
	return asPerson(row);
}

export async function deleteUser({ auth }: App, userId: string): Promise<void> {
	// Sessions and accounts reference the user with `ON DELETE CASCADE`.
	await (await auth.$context).internalAdapter.deleteUser(userId);
}
