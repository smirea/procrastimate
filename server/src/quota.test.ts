import { expect, test } from 'bun:test';
import type { QuotaController, QuotaSnapshot } from 'sync-engine/cloudflare';
import { aiAccount, signUp, testApp, tokenHeaders } from './test-app';

const tripped: QuotaSnapshot = {
	project: 'procrastimate',
	day: '2026-12-07',
	rowsRead: 261_893,
	rowsWritten: 120,
	rowsReadLimit: 250_000,
	rowsWrittenLimit: 20_000,
	tripped: true,
	trippedDimension: 'rows_read',
	trippedAt: 0,
	skippedBackupDay: null,
};

test('only OWNER_USER_ID can reset the quota; other humans, AI accounts, and signed-out callers leave it tripped', async () => {
	let state = tripped;
	const quota = {
		reset: () => (state = { ...state, rowsRead: 0, rowsWritten: 0, tripped: false, trippedDimension: null }),
	} as unknown as QuotaController;
	const app = await testApp({ env: { OWNER_USER_ID: 'set-below' }, quota });
	const owner = await signUp(app, 'Owner');
	const other = await signUp(app, 'Other');
	const bot = await aiAccount(app, owner, 'Bot');
	(app.config as { ownerId: string | null }).ownerId = owner.person.id;
	const reset = (headers?: Record<string, string>) => app.fetch('/api/quota/reset', { method: 'POST', headers });

	expect((await reset()).status).toBe(401);
	expect((await reset(other.headers)).status).toBe(403);
	expect((await reset(tokenHeaders(bot.token))).status).toBe(403);
	expect(state.tripped).toBe(true);

	const answer = await reset(owner.headers);
	expect(answer.status).toBe(200);
	expect(await answer.json()).toEqual({
		day: '2026-12-07',
		rowsRead: 0,
		rowsReadLimit: 250_000,
		rowsWritten: 0,
		rowsWrittenLimit: 20_000,
		tripped: false,
	});
});
