import { createAuth, developmentUser, type Identity } from '@stefan.inc/auth';
import { APIError, createAuthEndpoint } from 'better-auth/api';
import { setSessionCookie } from 'better-auth/cookies';
import { isQuotaExceededError } from 'sync-engine/core';
import { reportError } from './sentry';
import { and, eq } from 'drizzle-orm';
import { ORPCError } from '@orpc/server';
import { z } from 'zod';
import { settings } from '../../shared/db/schema';
import type { Config } from './config';
import { user } from './db/auth-schema';
import type { Store } from './db/store';

// Both the Worker gate and the app handler apply this policy. No public URL accepts
// an identity directly. Only installed clients without a browser Origin can use the bridge.
export function authRoute(request: Request, path: string, config: Config) {
	if (config.localAuth === 'name') return path;
	switch (request.method + ' ' + path) {
		case 'GET /api/auth/callback/stf':
		case 'GET /api/auth/get-session':
		case 'POST /api/auth/stf/start':
		case 'POST /api/auth/sign-out':
			return path;
		case 'POST /api/auth/stf/ios':
			return request.headers.has('origin') ? null : path;
		case 'POST /api/auth/sign-in/email':
			return !config.localAuth && !request.headers.has('origin') ? '/api/auth/stf/legacy' : null;
		default:
			return null;
	}
}

function exchangeFailure(error: unknown, source: string) {
	if (isQuotaExceededError(error)) throw error;
	// Provider errors may include codes or tokens in their response or URL.
	reportError(new Error('Auth ' + source + ' failed'), 'error', {
		kind: error instanceof Error ? error.name : 'unknown',
	});
}

const closed = 'Not public yet, you know who to talk to for access';
const ios = z.object({
	code: z.string().min(1).max(2048),
	state: z.string().min(32).max(128),
	nonce: z.string().min(32).max(128),
	verifier: z.string().min(43).max(128),
	iss: z.string().url(),
});

// A profile read can refresh an existing person, never admit a new one or replace the app session.
export async function accountProfile(store: Store, config: Config, id: string) {
	const { localAuth, directory } = config;
	const editUrl =
		localAuth === 'name' ? null : localAuth === 'sso' ? 'http://127.0.0.1:6210/' : 'https://auth.stf.lol/';
	const match = and(eq(user.id, id), eq(user.kind, 'human'));
	const fields = { name: user.name, picture: user.image };
	let current = store.db.select(fields).from(user).where(match).get();
	if (!current) throw new ORPCError('FORBIDDEN');
	if (editUrl) {
		const fresh = await (
			localAuth === 'sso'
				? fetch('http://127.0.0.1:6211/internal/profile', {
						method: 'POST',
						headers: { 'x-auth-local': '1' },
						body: id,
						signal: AbortSignal.timeout(3000),
					}).then(response => response.json() as Promise<Identity | null>)
				: directory!.profile(id)
		).catch(error => {
			exchangeFailure(error, 'profile');
			return null;
		});
		if (fresh?.sub === id && (current.name !== fresh.name || current.picture !== (fresh.picture ?? null))) {
			current = store.db
				.update(user)
				.set({ name: fresh.name, image: fresh.picture ?? null, updatedAt: new Date() })
				.where(match)
				.returning(fields)
				.get();
			if (!current) throw new ORPCError('FORBIDDEN');
		}
	}
	return { id, ...current, editUrl };
}

// A central identity never resumes an account by email. The subject is the original sync owner ID.
export function projectUser(store: Store, profile: Identity, allowNew: boolean) {
	const { db } = store;
	const match = eq(user.id, profile.sub);
	const existing = db.select().from(user).where(match).get();
	if (existing ? existing.kind !== 'human' : !allowNew)
		throw new APIError('FORBIDDEN', { code: 'REGISTRATION_CLOSED', message: closed });
	const fields = {
		name: profile.name,
		email: profile.email,
		emailVerified: profile.emailVerified,
		image: profile.picture ?? null,
	};
	const now = new Date();
	if (!existing) {
		if (db.select({ id: user.id }).from(user).where(eq(user.email, fields.email)).get())
			throw new APIError('FORBIDDEN', { message: 'This email is already in use.' });
		db.insert(user)
			.values({ id: profile.sub, ...fields, createdAt: now, updatedAt: now })
			.run();
	} else if (
		existing.name !== fields.name ||
		existing.email !== fields.email ||
		existing.emailVerified !== fields.emailVerified ||
		existing.image !== fields.image
	) {
		db.update(user)
			.set({ ...fields, updatedAt: now })
			.where(match)
			.run();
	}
	if (!db.select({ id: settings.id }).from(settings).where(eq(settings.id, profile.sub)).get())
		store.space.change(server => server.put('settings', profile.sub, { user_id: profile.sub }));
	return db.select().from(user).where(match).get()!;
}

const destination = (value?: string | null) =>
	value && /^\/feedback(?:\?nonce=[\w%-]+)?$/.test(value) ? value : '/inbox';

export function stfPlugin(config: Config, store: Store, open: () => boolean) {
	const { localAuth, directory } = config;
	const localIssuer = localAuth ? 'http://127.0.0.1:6210/api/auth' : undefined;
	const origin = localAuth ? 'http://127.0.0.1:6120' : 'https://procrastimate.stf.lol';
	const web = createAuth({ clientId: 'procrastimate', redirectUri: origin + '/api/auth/callback/stf', localIssuer });
	const mobile = createAuth({
		clientId: 'procrastimate-ios',
		redirectUri: 'com.stefan.procrastimate://auth/callback',
		localIssuer,
	});
	const key = localAuth ? 'pm_return' : '__Host-pm_return';
	async function issue(ctx: Parameters<typeof setSessionCookie>[0], profile: Identity) {
		const who = projectUser(store, profile, localAuth === 'name' || open());
		const session = await ctx.context.internalAdapter.createSession(who.id);
		// The shared photo can be much larger than a browser cookie. Keep it in the profile only.
		await setSessionCookie(ctx, { session, user: { ...who, image: null } });
		ctx.setHeader('cache-control', 'no-store');
		return { token: session.token, user: { id: who.id, name: who.name, email: who.email } };
	}
	return {
		id: 'stf',
		rateLimit: [
			{ pathMatcher: (path: string) => path.startsWith('/stf/') || path === '/callback/stf', window: 10, max: 3 },
		],
		endpoints: {
			stfStart: createAuthEndpoint(
				'/stf/start',
				{
					method: 'POST',
					body: z.object({ callbackURL: z.string().max(512).optional(), switchAccount: z.boolean().optional() }),
				},
				async ctx => {
					const flow = await web.begin();
					if (!localAuth && open()) {
						const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(flow.state));
						await directory!.permit(
							Array.from(new Uint8Array(hash), v => v.toString(16).padStart(2, '0')).join(''),
							flow.state,
						);
					}
					ctx.setHeader('cache-control', 'no-store');
					ctx.setHeader('set-cookie', flow.cookie);
					ctx.setCookie(key, destination(ctx.body.callbackURL), {
						path: '/',
						sameSite: 'lax',
						secure: !localAuth,
						httpOnly: true,
						maxAge: 600,
					});
					const authorize = new URL(flow.url);
					if (ctx.body.switchAccount) authorize.searchParams.set('prompt', 'login');
					return ctx.json({ url: authorize.href });
				},
			),
			stfReturn: createAuthEndpoint('/callback/stf', { method: 'GET', requireRequest: true }, async ctx => {
				const target = new URL(destination(ctx.getCookie(key)), origin);
				ctx.setHeader('cache-control', 'no-store');
				ctx.setHeader('referrer-policy', 'no-referrer');
				ctx.setHeader('set-cookie', web.clearCookie);
				ctx.setCookie(key, '', { path: '/', secure: !localAuth, httpOnly: true, maxAge: 0 });
				try {
					await issue(ctx, await web.finish(ctx.request));
				} catch (error) {
					const refused = error instanceof APIError && error.status === 'FORBIDDEN';
					if (!refused) exchangeFailure(error, 'callback');
					target.searchParams.set('error', refused ? 'REGISTRATION_CLOSED' : 'SIGN_IN_FAILED');
				}
				throw ctx.redirect(target.pathname + target.search);
			}),
			stfLocal: createAuthEndpoint(
				'/stf/local',
				{ method: 'POST', body: z.object({ name: z.string().trim().min(1).max(60) }) },
				async ctx => {
					if (localAuth !== 'name') throw new APIError('NOT_FOUND');
					return ctx.json(await issue(ctx, await developmentUser(config.environment, ctx.body.name)));
				},
			),
			stfIos: createAuthEndpoint('/stf/ios', { method: 'POST', body: ios, requireRequest: true }, async ctx => {
				if (ctx.request.headers.has('origin')) throw new APIError('FORBIDDEN');
				const { code, state, nonce, iss, verifier } = ctx.body;
				const profile = await mobile
					.exchange(new URLSearchParams({ code, state, iss }), { state, nonce, verifier })
					.catch(error => {
						exchangeFailure(error, 'iOS exchange');
						return null;
					});
				if (!profile) throw new APIError('UNAUTHORIZED');
				return ctx.json(await issue(ctx, profile));
			}),
			stfLegacy: createAuthEndpoint(
				'/stf/legacy',
				{ method: 'POST', requireRequest: true, body: z.object({ email: z.email(), password: z.string().max(256) }) },
				async ctx => {
					if (!directory || localAuth || ctx.request.headers.has('origin')) throw new APIError('FORBIDDEN');
					const result = await directory
						.legacy(ctx.body.email, ctx.body.password, ctx.request.headers.get('cf-connecting-ip') ?? '')
						.catch(error => {
							exchangeFailure(error, 'installed client');
							throw new APIError('SERVICE_UNAVAILABLE');
						});
					if (!result.profile) throw new APIError(result.status === 429 ? 'TOO_MANY_REQUESTS' : 'UNAUTHORIZED');
					return ctx.json(await issue(ctx, result.profile));
				},
			),
		},
	};
}
