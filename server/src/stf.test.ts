import { expect, test } from 'bun:test';
import { developmentUser } from '@stefan.inc/auth';
import { setPublicRegistration } from './better-auth';
import { testApp, testEnv, ORIGIN } from './test-app';
import { parseConfig } from './config';
import { gateWorkerRequest } from './worker-gate';
import { projectUser } from './stf';
import { account, user } from './db/auth-schema';

const person = { sub: 'original-owner', email: 'owner@example.invalid', name: 'Robin', emailVerified: false };
const directory = {
	async profile() {
		return person;
	},
	async permit() {
		throw Error('Closed registration should never issue an enrollment');
	},
	async legacy(email: string, password: string, ip: string) {
		return email === person.email && password === 'test-password' && ip === '192.0.2.1'
			? { status: 200, profile: person }
			: { status: 401 };
	},
};
const production = { APP_ENV: 'production', LOCAL_AUTH: undefined, AUTH: directory };
const post = (body: object, headers: Record<string, string> = {}) => ({
	method: 'POST',
	headers: { 'content-type': 'application/json', ...headers },
	body: JSON.stringify(body),
});

test('existing subjects keep their data while registration is closed; neither matching emails nor AI users can sign in', async () => {
	const app = await testApp({ env: production });
	const first = projectUser(app.store, person, true);
	const head = app.store.space.head();
	expect(first.id).toBe(person.sub);
	expect(head).toBeGreaterThan(0);
	expect(projectUser(app.store, { ...person, name: 'Alex' }, false).name).toBe('Alex');
	expect(app.store.space.head()).toBe(head);
	expect(() => projectUser(app.store, { ...person, sub: 'second' }, true)).toThrow();
	expect(() => projectUser(app.store, { ...person, sub: 'new', email: 'new@example.invalid' }, false)).toThrow();
	app.db.update(user).set({ kind: 'ai' }).run();
	expect(() => projectUser(app.store, person, true)).toThrow();
	expect(app.db.select().from(account).all()).toHaveLength(0);
});

test('production rejects dev shortcuts and credentials submitted by a browser', async () => {
	const env = await testEnv({ APP_ENV: 'production', LOCAL_AUTH: undefined });
	expect(() => parseConfig({ ...env, LOCAL_AUTH: 'name' })).toThrow('Local sign-in is disabled');
	expect(() => parseConfig(env)).toThrow('Missing Auth service binding');
	expect(() => parseConfig({ ...env, LOCAL_AUTH: 'name', SENTRY_ENVIRONMENT: 'production' })).toThrow(
		'Local sign-in is disabled',
	);
	const app = await testApp({ env: production });
	setPublicRegistration(app.db, false);
	const paths = ['stf/local', 'sign-up/email', 'sign-in/email', 'change-password', 'stf/legacy', 'update-user'];
	const replies = await Promise.all(
		paths.map(path => app.fetch('/api/auth/' + path, post({ name: 'Alex' }, { origin: ORIGIN }))),
	);
	expect(replies.map(r => r.status)).toEqual(paths.map(() => 404));
	const early = await Promise.all(
		paths.map(path =>
			gateWorkerRequest(new Request(ORIGIN + '/api/auth/' + path, post({}, { origin: ORIGIN })), app.config),
		),
	);
	expect(early.map(reply => reply?.status)).toEqual(paths.map(() => 404));
	const start = await app.fetch(
		'/api/auth/stf/start',
		post({ switchAccount: true, callbackURL: '//example.invalid' }, { origin: ORIGIN }),
	);
	const { url } = await start.json();
	expect(new URL(url).searchParams.get('prompt')).toBe('login');
	expect(new URL(url).origin).toBe('https://auth.stf.lol');
	expect(start.headers.get('set-cookie')).not.toContain('example.invalid');
});

test('installed clients authenticate against Auth and receive only a ProcrastiMate session', async () => {
	const app = await testApp({ env: production });
	setPublicRegistration(app.db, false);
	const signIn = (password: string) =>
		app.fetch('/api/auth/sign-in/email', post({ email: person.email, password }, { 'cf-connecting-ip': '192.0.2.1' }));
	expect((await signIn('test-password')).status).toBe(403);
	projectUser(app.store, person, true);
	expect((await signIn('wrong-password')).status).toBe(401);
	const signed = await signIn('test-password');
	expect(signed.status).toBe(200);
	const token = signed.headers.get('set-auth-token');
	expect(token).toBeTruthy();
	const response = await app.fetch('/api/sync/token', { headers: { authorization: 'Bearer ' + token } });
	expect(await response.json()).toMatchObject({ user: { id: person.sub } });
});

test('a live app session sees profile edits, removal and the last name during an Auth outage', async () => {
	let current = { ...person, name: 'Updated', picture: 'data:image/png;base64,abcd' as string | undefined };
	const app = await testApp({
		env: {
			...production,
			AUTH: {
				...directory,
				async profile(sub: string) {
					if (sub !== person.sub || current.name === 'offline') throw Error('unavailable');
					return current;
				},
			},
		},
	});
	projectUser(app.store, person, true);
	const login = await app.fetch(
		'/api/auth/sign-in/email',
		post({ email: person.email, password: 'test-password' }, { 'cf-connecting-ip': '192.0.2.1' }),
	);
	const headers = { authorization: 'Bearer ' + login.headers.get('set-auth-token') };
	const read = async () => (await app.fetch('/api/auth/profile', { headers })).json();
	expect((await app.fetch('/api/auth/profile')).status).toBe(401);
	expect(await read()).toMatchObject({
		id: person.sub,
		name: current.name,
		picture: current.picture,
		editUrl: 'https://auth.stf.lol/',
	});
	current = { ...current, name: 'Again', picture: undefined };
	expect(await read()).toMatchObject({ name: 'Again', picture: null });
	current.name = 'offline';
	expect(await read()).toMatchObject({ name: 'Again', picture: null });
	expect(app.db.select().from(user).all()).toMatchObject([{ id: person.sub, name: 'Again', image: null }]);
});

test('development names resume the same local database without Auth', async () => {
	const app = await testApp();
	const login = async (name: string) =>
		await (await app.fetch('/api/auth/stf/local', post({ name }, { origin: ORIGIN }))).json();
	const first = await login('Mina Park');
	expect(first.user.id).toBe((await developmentUser('development')).sub);
	expect((await login('  mina  park ')).user.id).toBe(first.user.id);
	expect((await login('Leo West')).user.id).not.toBe(first.user.id);
});
