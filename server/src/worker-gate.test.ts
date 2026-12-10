import { beforeAll, describe, expect, test } from 'bun:test';
import { config, type Config } from './config';
import { ORIGIN, testEnv } from './test-app';
import { gateWorkerRequest } from './worker-gate';

let cfg: Config;
beforeAll(async () => {
	cfg = config(await testEnv());
});

const req = (method: string, path: string, headers: Record<string, string> = {}) =>
	new Request(`${ORIGIN}${path}`, { method, headers });

describe('Worker edge gate', () => {
	test('stateless public routes answer directly without waking the App object', async () => {
		const status = await gateWorkerRequest(req('GET', '/api/status'), cfg);
		expect([status?.status, await status?.json()]).toEqual([200, { ok: true }]);

		const methods = await gateWorkerRequest(req('GET', '/api/auth/methods'), cfg);
		expect(methods?.status).toBe(200);
		expect((await methods?.json())?.email).toBe(true);

		const pushKey = await gateWorkerRequest(req('GET', '/api/push/key'), cfg);
		expect([pushKey?.status, await pushKey?.json()]).toEqual([200, { publicKey: cfg.vapid.publicKey }]);

		const docs = await gateWorkerRequest(req('GET', '/api/docs'), cfg);
		expect(docs?.status).toBe(200);
		expect(await docs?.text()).toContain('# ProcrastiMate');

		const sentry = await gateWorkerRequest(req('POST', '/api/sentry'), cfg);
		expect(sentry?.status).toBe(204);
	});

	test('unknown /api/* paths return 404 and unauthenticated protected routes return 401 before reaching the object', async () => {
		const notFound = await Promise.all(
			(
				[
					['GET', '/api/api/favicon?url=https://example.com'],
					['GET', '/api/.git-credentials'],
					['DELETE', '/api/status'],
					['DELETE', '/api/images'],
					['POST', '/api/favicon'],
				] as const
			).map(async ([method, path]) => [path, (await gateWorkerRequest(req(method, path), cfg))?.status]),
		);
		expect(notFound.every(([, status]) => status === 404)).toBe(true);

		expect((await gateWorkerRequest(req('GET', '/api/live'), cfg))?.status).toBe(426);

		const unauthorized = await Promise.all(
			(
				[
					['GET', '/api/sync/token', {}],
					['POST', '/api/sync', {}],
					['POST', '/api/quota/reset', {}],
					['GET', '/api/me', { cookie: 'unrelated=1' }],
					['GET', '/api/images?id=12345678&size=full', {}],
					['GET', '/api/favicon?url=https://example.com', {}],
					['GET', '/api/ramble/socket', {}],
					['GET', '/api/live', { upgrade: 'websocket' }],
				] as const
			).map(async ([method, path, headers]) => [
				path,
				(await gateWorkerRequest(req(method, path, headers), cfg))?.status,
			]),
		);
		expect(unauthorized.every(([, status]) => status === 401)).toBe(true);
	});

	test('public DO routes, Better Auth paths, and credentialed requests pass through to the object', async () => {
		const passed = await Promise.all(
			(
				[
					['GET', '/api/shared?token=owner.id', {}],
					['POST', '/api/auth/sign-in/email', {}],
					['GET', '/api/sync/token', { cookie: '__Secure-procrastimate.session_token=abc' }],
					['POST', '/api/sync', { authorization: 'Bearer sess-tok' }],
					['GET', '/api/view', { authorization: 'Bearer pm.owner.secret' }],
					['GET', '/api/live', { upgrade: 'websocket', 'sec-websocket-protocol': 'sync-engine.v1, bearer.tok' }],
					['GET', '/api/ramble/socket', { upgrade: 'websocket', cookie: 'procrastimate.session_token=abc' }],
					['POST', '/api/quota/reset', { cookie: 'procrastimate.session_token=abc' }],
				] as const
			).map(([method, path, headers]) => gateWorkerRequest(req(method, path, headers), cfg)),
		);
		expect(passed.every(res => res === null)).toBe(true);
	});
});
