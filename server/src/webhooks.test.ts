import { beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import type { AgentTask } from '../../shared/sharing';
import type { CreatedWebhook, WebhookDelivery } from '../../shared/webhooks';
import { aiAccount, json, signUp, taskRow, testApp, upload, type Session, type TestApp } from './test-app';
import { nextDeliveryAt } from './delivery';
import { DISABLE_AFTER_MS, WEBHOOK_RETRY_MS, deliverWebhooks, type SendWebhook } from './webhooks';

const RECEIVER = 'https://hooks.example/wake';

let app: TestApp;
let owner: Session;
let bot: Awaited<ReturnType<typeof aiAccount>>;
let watched: string;
let other: string;

type Sent = { url: string; body: WebhookDelivery; signature: string };
let sent: Sent[];
let status: number | null;
const receiver: SendWebhook = async (url, body, headers) => {
	sent.push({ url, body: JSON.parse(body), signature: headers['x-procrastimate-signature']! });
	return status;
};
const cron = (at = Date.now()) => deliverWebhooks(app.dbOf(owner.person.id), at, receiver);

const post = <T>(session: { headers: Record<string, string> }, path: string, body: unknown) =>
	json<T>(app.fetch(path, { method: 'POST', headers: session.headers, body: JSON.stringify(body) }));
const addTask = (session: { headers: Record<string, string> }, title: string, projectId: string | null) =>
	post<AgentTask>(session, '/api/tasks', { title, projectId });
const comment = (session: { headers: Record<string, string> }, taskId: string, body: string) =>
	post<{ id: string }>(session, '/api/comments', { taskId, body });
const register = (body: unknown) => post<CreatedWebhook>(bot, '/api/webhooks', body);
const summaries = () => sent.map(delivery => delivery.body.summary);

async function hmac(secret: string, body: string) {
	const encoder = new TextEncoder();
	const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
		'sign',
	]);
	const digest = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(body)));
	return `sha256=${Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('')}`;
}

beforeAll(async () => {
	app = await testApp();
	owner = await signUp(app, 'Owner');
	bot = await aiAccount(app, owner, 'Orchestrator');
	watched = (await post<{ id: string }>(bot, '/api/projects', { name: 'app' })).id;
	other = (await post<{ id: string }>(bot, '/api/projects', { name: 'home' })).id;
});
beforeEach(() => {
	sent = [];
	status = 202;
});

describe('webhooks', () => {
	test('a human’s task and comment in the watched project wake the hook once, signed; the bot’s own never do', async () => {
		const before = await addTask(owner, 'Written before the hook', watched);
		const hook = await register({ url: RECEIVER, projectIds: [watched] });
		expect(hook.secret).toMatch(/^[0-9a-f]{64}$/);

		const mine = await addTask(bot, 'Filed by the bot', watched);
		await comment(bot, mine.id, 'The bot talking to itself');
		await addTask(owner, 'Somewhere else', other);
		expect(await cron()).toBe(0);
		expect(sent).toEqual([]);

		const task = await addTask(owner, 'Fix the login screen', watched);
		const said = await comment(owner, before.id, 'Use the new icon');
		expect(await cron()).toBe(1);
		expect(sent).toHaveLength(1);
		const [delivery] = sent;
		expect(delivery!.url).toBe(RECEIVER);
		expect(delivery!.body.summary).toBe('1 task added, 1 comment added');
		expect(
			delivery!.body.events.map(({ type, taskId, commentId, projectId, actorId }) => ({
				type,
				taskId,
				commentId,
				projectId,
				actorId,
			})),
		).toEqual([
			{ type: 'task.added', taskId: task.id, commentId: null, projectId: watched, actorId: owner.person.id },
			{ type: 'comment.added', taskId: before.id, commentId: said.id, projectId: watched, actorId: owner.person.id },
		]);
		expect(delivery!.signature).toBe(await hmac(hook.secret, JSON.stringify(delivery!.body)));

		expect(await cron()).toBe(0);
		expect(sent).toHaveLength(1);
		await json(app.fetch(`/api/webhooks?id=${hook.id}`, { method: 'DELETE', headers: bot.headers }));
	});

	test('a device’s sync counts, and so does a task a human moves into the watched project', async () => {
		const hook = await register({ url: RECEIVER, projectIds: [watched] });
		const id = crypto.randomUUID();
		await upload(app, owner, [
			{
				op: 'put',
				table: 'tasks',
				id,
				values: taskRow(id, owner.person.id, 'Typed on the phone', { projectId: other }),
			},
		]);
		await upload(app, owner, [{ op: 'patch', table: 'tasks', id, values: { title: 'Typed on the phone, edited' } }]);
		expect(await cron()).toBe(0);

		await upload(app, owner, [{ op: 'patch', table: 'tasks', id, values: { project_id: watched } }]);
		expect(await cron()).toBe(1);
		expect(sent[0]!.body.events.map(event => [event.type, event.taskId])).toEqual([['task.added', id]]);
		await json(app.fetch(`/api/webhooks?id=${hook.id}`, { method: 'DELETE', headers: bot.headers }));
	});

	test('a failed POST waits a minute before resending the same delivery until one lands', async () => {
		const hook = await register({ url: RECEIVER });
		await addTask(owner, 'Survives an outage', null);
		const start = Date.now();
		status = 500;
		await cron(start);
		// Before the 1-minute retry delay passes, another alarm pass does not hammer the failing receiver.
		status = null;
		await cron(start + WEBHOOK_RETRY_MS - 1);
		expect(sent).toHaveLength(1);
		await cron(start + WEBHOOK_RETRY_MS);
		const [listed] = (
			await json<{ webhooks: { failingSince: number | null; lastError: string | null }[] }>(
				app.fetch('/api/webhooks', { headers: bot.headers }),
			)
		).webhooks;
		expect(listed!.lastError).toBe('No answer');
		expect(listed!.failingSince).not.toBeNull();
		expect(nextDeliveryAt(app.dbOf(owner.person.id))).toBe(start + WEBHOOK_RETRY_MS * 2);

		status = 200;
		await addTask(owner, 'Added during the outage', null);
		await cron(start + WEBHOOK_RETRY_MS * 2);
		await cron(start + WEBHOOK_RETRY_MS * 2);
		const ids = sent.map(delivery => delivery.body.id);
		expect(ids.slice(0, 3)).toEqual([ids[0]!, ids[0]!, ids[0]!]);
		expect(ids[3]).not.toBe(ids[0]);
		expect(summaries()).toEqual(['1 task added', '1 task added', '1 task added', '1 task added']);
		const [healed] = (
			await json<{ webhooks: { failingSince: number | null; lastError: string | null }[] }>(
				app.fetch('/api/webhooks', { headers: bot.headers }),
			)
		).webhooks;
		expect(healed).toMatchObject({ failingSince: null, lastError: null });
		expect(nextDeliveryAt(app.dbOf(owner.person.id))).toBeNull();
		await json(app.fetch(`/api/webhooks?id=${hook.id}`, { method: 'DELETE', headers: bot.headers }));
	});

	test('a retry keeps its id and events while other writes land, and an empty run clears the failure', async () => {
		const hook = await register({ url: RECEIVER });
		await addTask(owner, 'First', null);
		const start = Date.now();
		status = 500;
		await cron(start);
		const elsewhere = await signUp(app, 'Elsewhere');
		await addTask(elsewhere, 'Another space moves the log head', null);
		await addTask(owner, 'Arrives during the retry', null);
		await cron(start + WEBHOOK_RETRY_MS);
		expect(sent.map(delivery => delivery.body.id)).toEqual([sent[0]!.body.id, sent[0]!.body.id]);
		expect(summaries()).toEqual(['1 task added', '1 task added']);

		status = 202;
		await cron(start + WEBHOOK_RETRY_MS * 2);
		await cron(start + WEBHOOK_RETRY_MS * 2);
		expect(summaries()).toEqual(['1 task added', '1 task added', '1 task added', '1 task added']);
		expect(sent[3]!.body.id).not.toBe(sent[0]!.body.id);
		expect(sent[3]!.body.events[0]!.taskId).not.toBe(sent[0]!.body.events[0]!.taskId);

		status = 500;
		const doomed = await addTask(owner, 'Deleted before it lands', null);
		const failAt = Date.now();
		await cron(failAt);
		await json(app.fetch(`/api/tasks?id=${doomed.id}`, { method: 'DELETE', headers: owner.headers }));
		await cron(failAt + WEBHOOK_RETRY_MS);
		const [cleared] = (
			await json<{ webhooks: { failingSince: number | null; lastError: string | null }[] }>(
				app.fetch('/api/webhooks', { headers: bot.headers }),
			)
		).webhooks;
		expect(cleared).toMatchObject({ failingSince: null, lastError: null });
		await json(app.fetch(`/api/webhooks?id=${hook.id}`, { method: 'DELETE', headers: bot.headers }));
	});

	test('moving a task with subtasks into the watched project is one addition', async () => {
		const hook = await register({ url: RECEIVER, projectIds: [watched] });
		const parent = await addTask(owner, 'Parent', other);
		await post(owner, '/api/tasks', { title: 'Child', parentId: parent.id });
		await cron();
		expect(sent).toEqual([]);
		await json(
			app.fetch(`/api/tasks?id=${parent.id}`, {
				method: 'PATCH',
				headers: owner.headers,
				body: JSON.stringify({ projectId: watched }),
			}),
		);
		await cron();
		expect(sent.map(delivery => delivery.body.events.map(event => event.taskId))).toEqual([[parent.id]]);
		await json(app.fetch(`/api/webhooks?id=${hook.id}`, { method: 'DELETE', headers: bot.headers }));
	});

	test('a hook naming sections wakes only for tasks whose root sits in them, and a move into one counts', async () => {
		const mine = (await post<{ id: string }>(bot, '/api/sections', { projectId: watched, name: 'VelociPod' })).id;
		const theirs = (await post<{ id: string }>(bot, '/api/sections', { projectId: watched, name: 'ShopALotl' })).id;
		const hook = await register({ url: RECEIVER, sectionIds: [mine] });
		expect(hook.projectIds).toEqual([watched]);

		const inMine = await post<AgentTask>(owner, '/api/tasks', { title: 'Mine', projectId: watched, sectionId: mine });
		const child = await post<AgentTask>(owner, '/api/tasks', { title: 'Child of mine', parentId: inMine.id });
		await post(owner, '/api/tasks', { title: 'Theirs', projectId: watched, sectionId: theirs });
		await addTask(owner, 'Top of the project', watched);
		const moving = await post<AgentTask>(owner, '/api/tasks', {
			title: 'Moving',
			projectId: watched,
			sectionId: theirs,
		});
		await cron();
		await json(
			app.fetch(`/api/tasks?id=${moving.id}`, {
				method: 'PATCH',
				headers: owner.headers,
				body: JSON.stringify({ sectionId: mine }),
			}),
		);
		await cron();
		expect(sent.map(delivery => delivery.body.events.map(event => [event.taskId, event.sectionId]))).toEqual([
			[
				[inMine.id, mine],
				[child.id, mine],
			],
			[[moving.id, mine]],
		]);
		expect(
			await app
				.fetch('/api/webhooks', {
					method: 'POST',
					headers: bot.headers,
					body: JSON.stringify({ url: RECEIVER, sectionIds: ['no-such-section'] }),
				})
				.then(r => r.status),
		).toBe(404);
		expect(
			await app
				.fetch('/api/webhooks', {
					method: 'POST',
					headers: bot.headers,
					body: JSON.stringify({ url: RECEIVER, projectIds: [other], sectionIds: [mine] }),
				})
				.then(r => r.status),
		).toBe(400);
		await json(app.fetch(`/api/webhooks?id=${hook.id}`, { method: 'DELETE', headers: bot.headers }));
	});

	test('a hook excluding sections skips tasks and comments whose root sits in them, keeps unsectioned and other sections, and wakes on a move out', async () => {
		const claimed = (await post<{ id: string }>(bot, '/api/sections', { projectId: watched, name: 'Claimed' })).id;
		const unclaimed = (await post<{ id: string }>(bot, '/api/sections', { projectId: watched, name: 'Unclaimed' })).id;
		const otherSection = (await post<{ id: string }>(bot, '/api/sections', { projectId: other, name: 'Other' })).id;
		const hook = await register({ url: RECEIVER, projectIds: [watched], excludeSectionIds: [claimed] });
		expect(hook.projectIds).toEqual([watched]);
		expect(hook.excludeSectionIds).toEqual([claimed]);

		const inClaimed = await post<AgentTask>(owner, '/api/tasks', {
			title: 'In claimed',
			projectId: watched,
			sectionId: claimed,
		});
		const claimedChild = await post<AgentTask>(owner, '/api/tasks', { title: 'Child', parentId: inClaimed.id });
		await post(owner, '/api/comments', { taskId: claimedChild.id, body: 'Human reply on excluded subtask' });
		const inUnclaimed = await post<AgentTask>(owner, '/api/tasks', {
			title: 'In unclaimed',
			projectId: watched,
			sectionId: unclaimed,
		});
		const topLevel = await addTask(owner, 'Unsectioned', watched);
		await cron();

		await json(
			app.fetch(`/api/tasks?id=${inClaimed.id}`, {
				method: 'PATCH',
				headers: owner.headers,
				body: JSON.stringify({ sectionId: null }),
			}),
		);
		await json(
			app.fetch(`/api/tasks?id=${inUnclaimed.id}`, {
				method: 'PATCH',
				headers: owner.headers,
				body: JSON.stringify({ sectionId: claimed }),
			}),
		);
		await cron();

		expect(sent.map(delivery => delivery.body.events.map(event => [event.taskId, event.sectionId]))).toEqual([
			[
				[inUnclaimed.id, unclaimed],
				[topLevel.id, null],
			],
			[[inClaimed.id, null]],
		]);
		expect(
			await app
				.fetch('/api/webhooks', {
					method: 'POST',
					headers: bot.headers,
					body: JSON.stringify({ url: RECEIVER, sectionIds: [unclaimed], excludeSectionIds: [claimed] }),
				})
				.then(r => r.status),
		).toBe(400);
		expect(
			await app
				.fetch('/api/webhooks', {
					method: 'POST',
					headers: bot.headers,
					body: JSON.stringify({ url: RECEIVER, projectIds: [watched], excludeSectionIds: [otherSection] }),
				})
				.then(r => r.status),
		).toBe(400);
		expect(
			await app
				.fetch('/api/webhooks', {
					method: 'POST',
					headers: bot.headers,
					body: JSON.stringify({ url: RECEIVER, projectIds: [watched], excludeSectionIds: ['no-such-section'] }),
				})
				.then(r => r.status),
		).toBe(404);
		await json(app.fetch(`/api/webhooks?id=${hook.id}`, { method: 'DELETE', headers: bot.headers }));
	});

	test('deleting the AI account deletes the webhooks it registered', async () => {
		const temp = await aiAccount(app, owner, 'Temporary');
		await post(temp, '/api/webhooks', { url: 'https://hooks.example/temporary' });
		const mine = await register({ url: RECEIVER });
		const removed = await app.fetch(`/api/ai?id=${temp.person.id}`, { method: 'DELETE', headers: owner.headers });
		expect(removed.status).toBe(200);
		const left = await json<{ webhooks: { url: string }[] }>(app.fetch('/api/webhooks', { headers: bot.headers }));
		expect(left.webhooks.map(hook => hook.url)).toEqual([RECEIVER]);
		await json(app.fetch(`/api/webhooks?id=${mine.id}`, { method: 'DELETE', headers: bot.headers }));
	});

	test('a 410 or a day of failures disables the hook; registering again resumes from now with the same secret', async () => {
		const hook = await register({ url: RECEIVER });
		await addTask(owner, 'Nobody listens', null);
		status = 410;
		await cron();
		await addTask(owner, 'Still nobody', null);
		await cron();
		expect(sent).toHaveLength(1);

		status = 202;
		const again = await register({ url: RECEIVER });
		expect(again).toMatchObject({ id: hook.id, secret: hook.secret, disabledAt: null, lastError: null });
		expect(await cron()).toBe(0);
		await addTask(owner, 'Back again', null);
		expect(await cron()).toBe(1);
		expect(summaries().at(-1)).toBe('1 task added');

		status = 503;
		await addTask(owner, 'Flaky receiver', null);
		const start = Date.now();
		await cron(start);
		await cron(start + DISABLE_AFTER_MS - 60_000);
		const [failing] = (
			await json<{ webhooks: { disabledAt: number | null }[] }>(app.fetch('/api/webhooks', { headers: bot.headers }))
		).webhooks;
		expect(failing!.disabledAt).toBeNull();
		await cron(start + DISABLE_AFTER_MS);
		const [disabled] = (
			await json<{ webhooks: { disabledAt: number | null }[] }>(app.fetch('/api/webhooks', { headers: bot.headers }))
		).webhooks;
		expect(disabled!.disabledAt).toBe(start + DISABLE_AFTER_MS);
		await json(app.fetch(`/api/webhooks?id=${hook.id}`, { method: 'DELETE', headers: bot.headers }));
	});

	test('registering checks the URL, the projects, and that the caller manages the space', async () => {
		const refused = (body: unknown, headers = bot.headers) =>
			app.fetch('/api/webhooks', { method: 'POST', headers, body: JSON.stringify(body) }).then(r => r.status);
		expect(await refused({ url: 'http://hooks.example/wake' })).toBe(400);
		expect(await refused({ url: RECEIVER, projectIds: ['no-such-project'] })).toBe(404);
		expect(await refused({ url: RECEIVER, projectIds: Array.from({ length: 51 }, (_, i) => `p${i}`) })).toBe(400);

		const stranger = await signUp(app, 'Stranger');
		expect(await refused({ url: RECEIVER }, stranger.headers)).toBe(200);
		const theirs = await json<{ webhooks: unknown[] }>(app.fetch('/api/webhooks', { headers: stranger.headers }));
		expect(theirs.webhooks).toHaveLength(1);
		const intruding = await app.fetch(`/api/webhooks?space=${owner.person.id}`, { headers: stranger.headers });
		expect(intruding.status).toBe(403);

		const local = await register({ url: 'http://127.0.0.1:3773/api/hooks/a/b' });
		expect(local.url).toBe('http://127.0.0.1:3773/api/hooks/a/b');
		await json(app.fetch(`/api/webhooks?id=${local.id}`, { method: 'DELETE', headers: bot.headers }));
	});
});
