import { expect, test } from 'bun:test';
import { serverConfig } from '../../shared/db/schema';
import { PUBLIC_REGISTRATION_KEY } from './better-auth';
import { aiAccount, ORIGIN, signUp, testApp, type TestApp } from './test-app';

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

test('public registration defaults to open, closes to everyone but Stefan when server_config sets it false, and reopens without restarting', async () => {
	const app = await testApp();

	const initial = await signUp(app, 'First');

	setPublicRegistration(app, 'false');

	const refused = await postSignUp(app, 'stranger@procrastimate.test', 'Stranger');
	expect(refused.status).toBe(403);
	expect(await refused.json()).toMatchObject({ code: 'REGISTRATION_CLOSED' });

	const owner = await postSignUp(app, 'steven.mirea@gmail.com', 'Stefan');
	expect(owner.status).toBe(200);

	const bot = await aiAccount(app, initial, 'Helper');
	expect(bot.person.kind).toBe('ai');

	setPublicRegistration(app, 'true');

	const reopened = await postSignUp(app, 'reopened@procrastimate.test', 'Reopened');
	expect(reopened.status).toBe(200);
});
