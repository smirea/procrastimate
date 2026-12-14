import { DEVICE_KEYS } from './device.ts';
import { sheets } from './sheets.svelte.ts';

/** A chunk still missing this soon after a reload is not a replaced deploy, so it fails as usual. */
const RELOAD_WINDOW_MS = 10_000;

let reloading = false;

/** Whether the page is reloading for a newer deploy, so errors from the old one are not worth reporting. */
export const reloadingForNewBuild = () => reloading;

/**
 * A deploy deletes the previous build's chunks, so a page started from an older shell (a tab's cached HTML, or a
 * service worker shell a new worker replaced mid-load) fails to import them. SvelteKit reloads on such a failure
 * during a navigation but not while hydrating the first page, which leaves it blank, so any failed chunk reloads it.
 */
export function reloadOnStaleBuild() {
	window.addEventListener('vite:preloadError', () => {
		const last = Number(sessionStorage.getItem(DEVICE_KEYS.staleBuildReload));
		if (Date.now() - last < RELOAD_WINDOW_MS) return;
		sessionStorage.setItem(DEVICE_KEYS.staleBuildReload, String(Date.now()));
		reloading = true;
		location.reload();
	});
}

/** A browser asks for a new service worker about once a day on its own; a tab that is looked at asks this often. */
const UPDATE_CHECK_MS = 15 * 60_000;

/**
 * A deploy reaches an open tab without anyone reloading it. Coming back to the tab asks for the new service worker,
 * which takes over as soon as it is installed; the page it took over still runs the old build, so it reloads the
 * next time nobody is looking at it and nothing is open that a reload would close. Until then the old build keeps
 * working, and `reloadOnStaleBuild` covers the tab that is never hidden.
 */
export function followNewBuilds() {
	if (!('serviceWorker' in navigator)) return;
	const workers = navigator.serviceWorker;
	// The first worker a browser installs claims the page too, and that page already runs the build it serves.
	let controlled = workers.controller !== null;
	let replaced = false;
	let checked = Date.now();

	const settle = () => {
		const editing = document.activeElement?.matches('input, textarea, [contenteditable]') ?? false;
		if (!replaced || document.visibilityState === 'visible' || sheets.current.kind !== 'none' || editing) return;
		reloading = true;
		location.reload();
	};
	workers.addEventListener('controllerchange', () => {
		if (controlled) replaced = true;
		controlled = true;
		settle();
	});
	document.addEventListener('visibilitychange', () => {
		if (document.visibilityState !== 'visible') return settle();
		if (Date.now() - checked < UPDATE_CHECK_MS) return;
		checked = Date.now();
		void workers
			.getRegistration()
			.then(registration => registration?.update())
			.catch(() => {});
	});
}
