import { goto, replaceState } from '$app/navigation';
import { page } from '$app/state';
import type { NotificationTarget } from 'shared/notifications.ts';
import { pushSubscriptionSchema, type PushSubscriptionInfo } from 'shared/push.ts';
import { TASK_PARAM } from 'shared/links.ts';
import { notificationHref } from 'shared/screens.ts';
import { api, isUnauthorized } from './api.ts';
import { DEVICE_KEYS, installId } from './device.ts';
import { forgetInstallId, rememberInstallId } from './install-cache.ts';
import { refusalOver, refusedRecently, subscribe } from './push-refusal.ts';
import { reportError } from './sentry.ts';
import { session } from './session.svelte.ts';
import { store } from './store.svelte.ts';
import { sheets } from './sheets.svelte.ts';

type PushState =
	| { kind: 'checking' }
	| { kind: 'unsupported' }
	/** The server has no push key, as with the local Bun dev server. */
	| { kind: 'unavailable' }
	/** Permission not asked yet, or granted without a subscription. */
	| { kind: 'off' }
	| { kind: 'enabling' }
	| { kind: 'denied' }
	| { kind: 'on'; subscription: PushSubscriptionInfo }
	| { kind: 'error'; message: string };

/** `on` and `ask` are the two sides of the Settings switch; `needs-permission` asks the browser again. */
type NotificationLine = 'on' | 'ask' | 'off' | 'needs-permission';

const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

class Push {
	state = $state<PushState>({ kind: 'checking' });

	#key: Uint8Array<ArrayBuffer> | null = null;
	#registered: string | null = null;

	get line(): NotificationLine {
		if (this.state.kind === 'on') return 'on';
		if (this.state.kind === 'denied') return 'needs-permission';
		return this.state.kind === 'off' || this.state.kind === 'enabling' ? 'ask' : 'off';
	}

	start() {
		void this.detect();
		const listeners: [EventTarget, string, (event: Event) => void][] = [
			[window, 'online', () => this.#retry()],
			[document, 'visibilitychange', () => document.visibilityState === 'visible' && this.#retry()],
		];
		if ('serviceWorker' in navigator) {
			listeners.push([navigator.serviceWorker, 'message', event => openMessage((event as MessageEvent).data)]);
		}
		for (const [target, type, listener] of listeners) target.addEventListener(type, listener);
		return () => {
			for (const [target, type, listener] of listeners) target.removeEventListener(type, listener);
			this.#registered = null;
		};
	}

	/** Tells the server to stop pushing to this device, before the cookie goes. Best effort. */
	async forget() {
		if (!this.#registered) return;
		this.#registered = null;
		await Promise.all([api.push.unsubscribe().catch(() => {}), forgetInstallId().catch(() => {})]);
	}

	async detect() {
		const next = await this.#detect().catch(
			(error: unknown) => ({ kind: 'error', message: messageOf(error) }) as const,
		);
		// A prompt that resolved while detection was in flight already recorded a newer outcome.
		if (this.state.kind === 'enabling' || this.state.kind === 'on' || this.state.kind === 'denied') return;
		this.state = next;
	}

	async #detect(): Promise<PushState> {
		if (!pushSupported()) return { kind: 'unsupported' };
		const key = await fetchKey();
		if (!key) return { kind: 'unavailable' };
		this.#key = key;
		if (session.state !== 'in') return { kind: 'off' };
		if (Notification.permission === 'denied') return { kind: 'denied' };
		// Nothing asks before the user turns the switch on: a prompt with no context is one people block for good.
		if (Notification.permission === 'default' || localStorage.getItem(DEVICE_KEYS.pushOff)) return { kind: 'off' };
		const registration = await navigator.serviceWorker.getRegistration();
		const subscription = await registration?.pushManager.getSubscription();
		const rekeying = localStorage.getItem(REKEY_KEY) !== null;
		const current = subscription && sameKey(subscription.options.applicationServerKey, key) ? subscription : null;
		if (!current && refusedRecently(localStorage.getItem(DEVICE_KEYS.pushRefusedAt), Date.now()))
			return { kind: 'off' };
		if (!registration || (!subscription && !rekeying)) {
			await this.#subscribe(Promise.resolve('granted' as NotificationPermission), key);
			return this.state;
		}
		const fresh = current ?? (await rekey(registration, subscription, key));
		if (fresh === 'refused') return { kind: 'off' };
		const info = pushSubscriptionSchema.parse(fresh.toJSON());
		await this.#register(info);
		return { kind: 'on', subscription: info };
	}

	/** The browser may only offer its own settings. */
	request() {
		const key = this.#key;
		if (!key || this.state.kind === 'on' || this.state.kind === 'enabling') return;
		localStorage.removeItem(DEVICE_KEYS.pushOff);
		this.state = { kind: 'enabling' };
		void this.#subscribe(Notification.requestPermission(), key);
	}

	/** Stays off on this browser until the switch is turned on again, whatever permission the browser still holds. */
	async turnOff() {
		if (this.state.kind !== 'on') return;
		localStorage.setItem(DEVICE_KEYS.pushOff, '1');
		this.state = { kind: 'off' };
		this.#registered = null;
		const registration = await navigator.serviceWorker.getRegistration().catch(() => null);
		const subscription = await registration?.pushManager.getSubscription().catch(() => null);
		await Promise.all([
			api.push.unsubscribe().catch(() => {}),
			forgetInstallId().catch(() => {}),
			subscription?.unsubscribe().catch(() => {}),
		]);
	}

	async #subscribe(permission: Promise<NotificationPermission>, key: Uint8Array<ArrayBuffer>) {
		try {
			const granted = await permission;
			if (granted !== 'granted') {
				this.state = { kind: granted === 'denied' ? 'denied' : 'off' };
				return;
			}
			const subscription = await subscribe(await navigator.serviceWorker.ready, key);
			if (subscription === 'refused') {
				this.state = { kind: 'off' };
				return;
			}
			const info = pushSubscriptionSchema.parse(subscription.toJSON());
			await this.#register(info);
			this.state = { kind: 'on', subscription: info };
		} catch (error) {
			reportError(error);
			this.state = { kind: 'error', message: messageOf(error) };
		}
	}

	async #register(subscription: PushSubscriptionInfo) {
		if (this.#registered === subscription.endpoint) return;
		if (session.state !== 'in') return;
		try {
			await Promise.all([api.push.subscribe({ subscription }), rememberInstallId(installId())]);
			this.#registered = subscription.endpoint;
		} catch (error) {
			if (isUnauthorized(error)) session.clear();
			else reportError(error);
		}
	}

	#retry() {
		const askAgain =
			this.state.kind === 'off' && refusalOver(localStorage.getItem(DEVICE_KEYS.pushRefusedAt), Date.now());
		if (this.state.kind === 'unavailable' || this.state.kind === 'error' || askAgain) void this.detect();
		else if (this.state.kind === 'on') void this.#register(this.state.subscription);
	}
}

export const push = new Push();

/** Opens the task a notification was for when its tap launched the app on `?task=`. */
export function openTaskFromUrl() {
	const id = page.url.searchParams.get(TASK_PARAM);
	if (id === null) return;
	openNotification({ kind: 'task', id });
	const url = new URL(page.url.href);
	url.searchParams.delete(TASK_PARAM);
	replaceState(url, page.state);
}

/** A tapped notification opens its task's details, or the list its tasks share. */
export function openNotification(opens: NotificationTarget | null) {
	if (opens?.kind !== 'task') {
		sheets.close();
		void goto(notificationHref(opens));
	} else if (store.task(opens.id)) sheets.openTask(opens.id);
}

/** The service worker's word that a notification was tapped while the app was open. */
function openMessage(message: unknown) {
	if (typeof message !== 'object' || message === null) return;
	const { type, opens } = message as { type?: unknown; opens?: NotificationTarget | null };
	if (type === 'open-notification') openNotification(opens ?? null);
}

async function fetchKey(): Promise<Uint8Array<ArrayBuffer> | null> {
	const publicKey = await api.push
		.key()
		.then(body => body.publicKey)
		.catch(() => null);
	if (!publicKey) return null;
	try {
		const base64 = publicKey.replaceAll('-', '+').replaceAll('_', '/');
		return Uint8Array.from(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')), c => c.charCodeAt(0));
	} catch {
		return null;
	}
}

/** Set while a rekey has dropped the old subscription but not made the new one, so a retry or relaunch finishes it. */
const REKEY_KEY = DEVICE_KEYS.pushRekey;

/**
 * Moves a subscription made for a rotated server key to the current one. Permission is already granted, so this
 * needs no prompt. Browsers refuse a second key on a live subscription, so the old one goes first. A failed
 * subscribe throws, which leaves push in the `error` state that retries when the device comes back online or visible;
 * a refused one waits out the backoff.
 */
async function rekey(
	registration: ServiceWorkerRegistration,
	stale: PushSubscription | null | undefined,
	key: Uint8Array<ArrayBuffer>,
): Promise<PushSubscription | 'refused'> {
	localStorage.setItem(REKEY_KEY, '1');
	await stale?.unsubscribe();
	const fresh = await subscribe(registration, key);
	if (fresh !== 'refused') localStorage.removeItem(REKEY_KEY);
	return fresh;
}

function sameKey(current: ArrayBuffer | null, key: Uint8Array) {
	if (!current) return false;
	const bytes = new Uint8Array(current);
	return bytes.length === key.length && bytes.every((byte, i) => byte === key[i]);
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
