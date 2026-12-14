import { githubIcon, setupFeedbackEngine, type Webhook } from '@stefan.inc/feedback-engine/svelte';
import { page } from '$app/state';
import { api } from './api.ts';
import { localDatabase } from './database.ts';
import { session } from './session.svelte.ts';
import { sheets } from './sheets.svelte.ts';
import { store } from './store.svelte.ts';

type SyncStatus = Parameters<Parameters<typeof localDatabase.onStatus>[0]>[0];

/**
 * Feedback in every build, as on iOS: Alt+Meta+click opens the editor on what was clicked, and on a phone the
 * package's own three-finger hold does. Its ProcrastiMate entry opens `/feedback` on this origin, and its GitHub Issue
 * webhook posts to this origin's API with the session cookie, so neither needs a token or proxy.
 */
const TO_STEFAN = 'Send to Stefan';
let current: ReturnType<typeof setupFeedbackEngine> | undefined;

/** Settings' entry: a few seconds to leave the menu and open the screen the feedback is about, then it captures. */
export const feedbackCountdown = () => current?.countdown();

export function startFeedback(): () => void {
	let sync: SyncStatus | undefined;
	const stopStatus = localDatabase.onStatus(status => (sync = status));
	// The editor reads the list each time its Share menu opens, so the entry the server allows can join it later.
	const webhooks: Webhook[] = [];
	const engine = setupFeedbackEngine({
		app: 'ProcrastiMate',
		version: __APP_VERSION__,
		procrastimate: { app: location.origin, project: 'Feedback', section: 'ProcrastiMate' },
		webhooks,
		pinned: [TO_STEFAN, 'ProcrastiMate'],
	});
	current = engine;
	// Everyone but the service's owner sends feedback to him: their own space has no project he reads. He keeps the
	// ProcrastiMate entry, which files into his own. Signups are his to open, which is how the app knows him.
	void api.auth
		.registration()
		.then(({ allowed }) => {
			if (!allowed) webhooks.unshift({ name: TO_STEFAN, url: '/api/feedback/submit' });
		})
		.catch(() => {});
	void api.feedback
		.github()
		.then(({ enabled }) => {
			if (enabled) webhooks.push({ name: 'GitHub Issue', url: '/api/feedback/issues', image: githubIcon });
		})
		.catch(() => {});
	engine.context('Session', () => ({
		api: `${location.origin}/api`,
		signedIn: session.state === 'in',
		user: session.userId,
	}));
	engine.context('Sync', () => ({
		online: navigator.onLine,
		live: sync?.live,
		pendingWrites: sync?.pending,
		lastError: sync?.lastError,
		rejected: sync?.rejected.length,
	}));
	engine.context('Navigation', () => ({ route: page.url.pathname + page.url.search, sheet: sheets.current.kind }));
	engine.context('Store', () => ({
		loaded: store.loaded,
		tasks: store.tasks.length,
		projects: store.projects.length,
		sections: store.sections.length,
		labels: store.labels.length,
		comments: store.comments.length,
	}));
	return () => {
		stopStatus();
		current = undefined;
		engine.destroy();
	};
}
