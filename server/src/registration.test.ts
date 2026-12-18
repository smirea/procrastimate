import { expect, test } from 'bun:test';
import { serverConfig } from '../../shared/db/schema';
import { PUBLIC_REGISTRATION_KEY } from './better-auth';
import { aiAccount, json, ORIGIN, signUp, testApp, tokenHeaders, type TestApp } from './test-app';

const setPublicRegistration = (app: TestApp, value: string) =>
	app.db
		.insert(serverConfig)
		.values({ key: PUBLIC_REGISTRATION_KEY, value })
		.onConflictDoUpdate({ target: serverConfig.key, set: { value } })
		.run();

const postSignUp = (app: TestApp, email: string, name = 'User') =>
	app.fetch('/api/auth/sign-up/email', {
		method: 'POST',
		headers: { 'content-type': 'application/json', origin: ORIGIN },
		body: JSON.stringify({ email, password: 'test-password-1', name }),
	});

test('public registration defaults to open, closes even for a matching email when server_config sets it false, and reopens without restarting', async () => {
	const app = await testApp();

	const initial = await signUp(app, 'First');

	setPublicRegistration(app, 'false');

	const refused = await postSignUp(app, 'stranger@procrastimate.test', 'Stranger');
	expect(refused.status).toBe(403);
	expect(await refused.json()).toMatchObject({ code: 'REGISTRATION_CLOSED' });

	const owner = await postSignUp(app, 'steven.mirea@gmail.com', 'Stefan');
	expect(owner.status).toBe(403);

	const bot = await aiAccount(app, initial, 'Helper');
	expect(bot.person.kind).toBe('ai');

	setPublicRegistration(app, 'true');

	const reopened = await postSignUp(app, 'reopened@procrastimate.test', 'Reopened');
	expect(reopened.status).toBe(200);
});

test('only a human session with a current stefan grant can read or toggle public registration', async () => {
	const app = await testApp({ env: { OWNER_USER_ID: 'set-below' } });
	const owner = await signUp(app, 'Owner');
	const other = await signUp(app, 'Other');
	const bot = await aiAccount(app, owner, 'Bot');
	app.config.ownerId = other.person.id;
	let granted = true;
	app.config.directory = {
		async profile() {
			return granted
				? { sub: owner.person.id, name: 'Owner', email: 'owner@example.org', emailVerified: false, role: 'stefan' }
				: null;
		},
		async permit() {
			throw Error('Unexpected enrollment');
		},
		async legacy() {
			return { status: 401 };
		},
	};

	expect((await app.fetch('/api/auth/registration')).status).toBe(401);
	expect(
		(
			await app.fetch('/api/auth/registration', {
				method: 'PUT',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ open: false }),
			})
		).status,
	).toBe(401);

	expect(
		await json<{ allowed: boolean; open: boolean }>(app.fetch('/api/auth/registration', { headers: other.headers })),
	).toEqual({
		allowed: false,
		open: false,
	});
	expect(
		(
			await app.fetch('/api/auth/registration', {
				method: 'PUT',
				headers: other.headers,
				body: JSON.stringify({ open: false }),
			})
		).status,
	).toBe(403);

	expect((await app.fetch('/api/auth/registration', { headers: tokenHeaders(bot.token) })).status).toBe(403);
	expect(
		(
			await app.fetch('/api/auth/registration', {
				method: 'PUT',
				headers: tokenHeaders(bot.token),
				body: JSON.stringify({ open: false }),
			})
		).status,
	).toBe(403);

	expect(
		await json<{ allowed: boolean; open: boolean }>(app.fetch('/api/auth/registration', { headers: owner.headers })),
	).toEqual({
		allowed: true,
		open: true,
	});
	expect(
		await json<{ open: boolean }>(
			app.fetch('/api/auth/registration', {
				method: 'PUT',
				headers: owner.headers,
				body: JSON.stringify({ open: false }),
			}),
		),
	).toEqual({ open: false });
	expect((await postSignUp(app, 'blocked@procrastimate.test', 'Blocked')).status).toBe(403);

	expect(
		await json<{ open: boolean }>(
			app.fetch('/api/auth/registration', {
				method: 'PUT',
				headers: owner.headers,
				body: JSON.stringify({ open: true }),
			}),
		),
	).toEqual({ open: true });
	expect((await postSignUp(app, 'allowed@procrastimate.test', 'Allowed')).status).toBe(200);

	const personal = await json<{ token: string }>(
		app.fetch('/api/ai-tokens', {
			method: 'POST',
			headers: owner.headers,
			body: JSON.stringify({ aiUserId: owner.person.id, name: 'My app' }),
		}),
	);
	const viaToken = await app.fetch('/api/auth/registration', {
		method: 'PUT',
		headers: tokenHeaders(personal.token),
		body: JSON.stringify({ open: false }),
	});
	expect(viaToken.status).toBe(403);

	granted = false;
	const revoked = await app.fetch('/api/auth/registration', {
		method: 'PUT',
		headers: owner.headers,
		body: JSON.stringify({ open: false, role: 'stefan' }),
	});
	expect(revoked.status).toBe(403);
});
