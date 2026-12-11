import { version } from '$app/env';
import { assets, immutable } from '$app/manifest';
import { self } from '$app/service-worker';
import { DEVICE_HEADER } from 'shared/auth.ts';
import { notificationTargetSchema } from 'shared/notifications.ts';
import type { PushMessage } from 'shared/push.ts';
import { notificationHref } from 'shared/screens.ts';
import { cachedInstallId } from '../lib/install-cache.ts';
import databaseWorker from 'virtual:database-worker';

/**
 * The app shell, so a cold launch offline opens the local tasks: the one HTML (`/`, since the host redirects
 * `/index.html`), the built scripts, the database worker with the SQLite wasm it runs, and the static files. A new
 * deploy takes over at once (`skipWaiting` and `claim`) and drops the old shells.
 */
const SHELL = `shell-${version}`;
/**
 * The database worker loads only sqlite-wasm's `sqlite3.wasm`. A worker file cached on first use instead was lost with
 * the old shell at every deploy, so the first launch offline after one could not open the database.
 */
const DATABASE_WASM = /\/sqlite3-[\w-]+\.wasm$/;
/** Past this a navigation answers from the shell, so a connection that is up but barely moving still opens at once. */
const NAVIGATION_DEADLINE_MS = 1500;
// The manifest's paths have no leading slash. `_headers` and `.well-known` are the host's, not served as files.
const PRECACHED = new Set([
	'/',
	...immutable.map(file => `/${file.path}`).filter(path => !path.endsWith('.wasm')),
	...databaseWorker.filter(path => !path.endsWith('.wasm') || DATABASE_WASM.test(path)),
	...assets.map(file => `/${file.path}`).filter(path => !path.startsWith('/.well-known/') && path !== '/_headers'),
]);

/**
 * The host sends the shell compressed, with `Vary: Accept-Encoding`, and the Cache API keeps those headers on a body
 * it has already decoded. A script load's request carries `Accept-Encoding` where a page's `fetch` does not, so the
 * `Vary` check misses the entry and Chromium cannot load a module from the cache: stored without the encoding
 * headers, and matched ignoring `Vary`.
 */
async function decoded(response: Response): Promise<Response> {
	const headers = new Headers(response.headers);
	headers.delete('content-encoding');
	headers.delete('content-length');
	headers.delete('vary');
	return new Response(await response.arrayBuffer(), {
		status: response.status,
		statusText: response.statusText,
		headers,
	});
}

/**
 * The host answers a missing file with the app's HTML and a 200 (`not_found_handling: single-page-application`). While
 * a deploy rolls out, a page from the new version can ask a server still on the old one for a new script and get that
 * HTML. Cached under the script's immutable name, it blanked the app on every launch until the next deploy.
 */
function isFallback(path: string, response: Response): boolean {
	return path !== '/' && !path.endsWith('.html') && !!response.headers.get('content-type')?.includes('text/html');
}

async function precache(): Promise<void> {
	const cache = await caches.open(SHELL);
	await Promise.all(
		[...PRECACHED].map(async path => {
			const response = await fetch(path);
			if (!response.ok) throw new Error(`${path} answered ${response.status}`);
			// Failing the install keeps the working worker and its shell; the browser tries again on a later launch.
			if (isFallback(path, response)) throw new Error(`${path} answered the HTML fallback`);
			await cache.put(path, await decoded(response));
		}),
	);
}

self.addEventListener('install', event => {
	event.waitUntil(precache().then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
	event.waitUntil(
		caches
			.keys()
			.then(keys =>
				Promise.all(keys.filter(key => key.startsWith('shell-') && key !== SHELL).map(key => caches.delete(key))),
			)
			.then(() => self.clients.claim()),
	);
});

self.addEventListener('fetch', event => {
	const { request } = event;
	if (request.method !== 'GET') return;
	const url = new URL(request.url);
	// `/n/<user>/api/...` is a hosted node, which is the network's to answer like the account service's `/api/`.
	if (url.origin !== self.location.origin || url.pathname.startsWith('/api/') || url.pathname.startsWith('/n/')) return;
	if (request.mode === 'navigate') {
		event.respondWith(navigate(request));
		return;
	}
	const immutable = url.pathname.startsWith('/_app/immutable/');
	if (!immutable && !PRECACHED.has(url.pathname)) return;
	// The database worker's script carries the page's client header in its query; an immutable file's name is its hash.
	event.respondWith(
		caches.match(request, { ignoreVary: true, ignoreSearch: immutable }).then(
			cached =>
				cached ??
				fetch(request).then(async response => {
					if (immutable && response.ok && !isFallback(url.pathname, response))
						await (await caches.open(SHELL)).put(request, await decoded(response.clone()));
					return response;
				}),
		),
	);
});

/** The network's page while it answers in time, else the cached shell, else whatever the network ends up answering. */
async function navigate(request: Request): Promise<Response> {
	const network = fetch(request);
	const deadline = new Promise<'late'>(resolve => setTimeout(() => resolve('late'), NAVIGATION_DEADLINE_MS));
	const first = await Promise.race([network.catch(() => 'failed' as const), deadline]);
	if (first instanceof Response) return first;
	const shell = await caches.match('/', { ignoreVary: true });
	if (shell) return shell;
	return first === 'failed' ? Response.error() : network.catch(() => Response.error());
}

/** The browser rotated the subscription while the app was closed, so the server learns the new one here. */
self.addEventListener('pushsubscriptionchange', event => {
	const change = event as Event & {
		oldSubscription: PushSubscription | null;
		newSubscription: PushSubscription | null;
	};
	event.waitUntil(
		(async () => {
			const subscription =
				change.newSubscription ??
				(await self.registration.pushManager.subscribe({
					userVisibleOnly: true,
					applicationServerKey: change.oldSubscription?.options.applicationServerKey ?? undefined,
				}));
			const installId = await cachedInstallId();
			if (!installId) return;
			await fetch('/api/push/subscription', {
				method: 'PUT',
				credentials: 'include',
				headers: { 'content-type': 'application/json', [DEVICE_HEADER]: installId },
				body: JSON.stringify({ subscription: subscription.toJSON() }),
			});
		})(),
	);
});

// iOS revokes the subscription of a site whose push shows nothing, so every push shows a notification.
self.addEventListener('push', event => {
	const message = parse(event.data?.text());
	event.waitUntil(
		self.registration.showNotification(message.title, {
			body: message.body,
			tag: message.tag,
			icon: '/icons/icon-192.png',
			badge: '/icons/badge-96.png',
			data: { opens: message.opens },
		}),
	);
});

self.addEventListener('notificationclick', event => {
	event.notification.close();
	const opens: PushMessage['opens'] = event.notification.data?.opens ?? null;
	event.waitUntil(open(opens));
});

async function open(opens: PushMessage['opens']) {
	const [client] = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
	if (client) {
		await client.focus();
		client.postMessage({ type: 'open-notification', opens });
		return;
	}
	await self.clients.openWindow(notificationHref(opens));
}

function parse(text: string | undefined): PushMessage {
	try {
		const message = JSON.parse(text ?? '');
		if (typeof message?.title === 'string') {
			return {
				title: message.title,
				body: typeof message.body === 'string' ? message.body : '',
				tag: typeof message.tag === 'string' ? message.tag : '',
				opens: notificationTargetSchema.safeParse(message.opens).data ?? null,
			};
		}
	} catch {}
	return { title: 'ProcrastiMate', body: 'A task is due', tag: '', opens: null };
}
