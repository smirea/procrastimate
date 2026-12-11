import type { Home, NodeInfo, NodePromptsAnswer, Source, Sources } from 'shared/api/contract.ts';
import { nodeBehind } from 'shared/db/sync.ts';
import { api } from './api.ts';
import { localDatabase } from './database.ts';
import { DEVICE_KEYS } from './device.ts';
import { forgetTokens, nodeFetch, syncSources, useDirectory } from './nodes.ts';
import { reportError } from './sentry.ts';
import { toasts } from './toasts.svelte.ts';

/**
 * Where the user's data lives and whose nodes this browser syncs, as the account service lists them. The last
 * answer is kept, so a launch offline still knows its nodes; a list is only ever replaced by a whole one, since the
 * sync engine drops the rows of a node that is no longer listed.
 */

/**
 * How soon a project someone just shared shows up: nothing tells a browser that another user's node now has
 * something for it, so it asks the account service, which is one small read, while the tab is looked at.
 */
const REFRESH_MS = 300_000;
/** Coming back to the tab asks at once, but not on every glance. */
const FOCUS_REFRESH_MS = 15_000;

function kept(userId: string): Sources | null {
	try {
		const sources = JSON.parse(localStorage.getItem(DEVICE_KEYS.sources) ?? 'null') as Sources | null;
		return sources?.user === userId ? sources : null;
	} catch {
		return null;
	}
}

class HomeState {
	/** Null until this browser knows: it has asked, or it kept an earlier answer. */
	sources = $state.raw<Sources | null>(null);
	busy = $state(false);
	error = $state('');
	/** What the user pastes into their AI agent. Asked for once a visit. */
	prompts = $state.raw<NodePromptsAnswer | null>(null);
	/** The user's own node lacks something this app syncs, so it must be updated before those writes are taken. */
	behind = $state(false);
	#checked = '';
	#promptsAsked = false;
	#synced = '';
	#asked = 0;

	/** True once the account service said the user has not chosen where their data lives. */
	get unchosen(): boolean {
		return this.sources !== null && this.sources.home === null;
	}

	get own(): boolean {
		return this.sources?.home?.kind === 'own';
	}

	/** Everyone whose node this browser syncs because they share something with the user. */
	get sharers(): Source[] {
		const sources = this.sources;
		return sources ? sources.sources.filter(source => source.id !== sources.user) : [];
	}

	/** Asks the user's own node what it syncs, once per address, and says so when this app syncs more. */
	async #checkOwnNode(address: string): Promise<void> {
		if (this.#checked === address) return;
		this.#checked = address;
		const info = await nodeFetch(null, '/api/node')
			.then(response => (response.ok ? (response.json() as Promise<NodeInfo>) : null))
			.catch(() => null);
		if (!info) {
			this.#checked = '';
			return;
		}
		this.behind = nodeBehind(info.tables);
		if (this.behind) toasts.show('Your node needs an update. The prompt is in Settings.', undefined, 10_000);
	}

	/** Gives up everything `owner` shares with the user. Their node drops out of the list, and its rows from this browser. */
	async leave(owner: string): Promise<boolean> {
		try {
			await api.shares.leave({ query: { space: owner } });
		} catch {
			return false;
		}
		await this.refresh();
		return true;
	}

	/** Every node this browser syncs hears the user's new name now, not when a token next runs out. */
	async renamed(): Promise<void> {
		forgetTokens();
		const ids = this.sources?.sources.map(source => source.id) ?? [];
		await Promise.all(ids.map(id => nodeFetch(id, '/api/me').catch(() => null)));
	}

	/** Everything the user's node holds, as one JSON file. */
	async download(): Promise<boolean> {
		const response = await nodeFetch(null, '/api/node/export').catch(() => null);
		if (!response?.ok) return false;
		const link = document.createElement('a');
		link.href = URL.createObjectURL(await response.blob());
		link.download = `procrastimate-${new Date().toLocaleDateString('sv')}.json`;
		link.click();
		setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
		return true;
	}

	async forgetHosted(): Promise<boolean> {
		try {
			await api.directory.forgetHosted();
		} catch {
			return false;
		}
		await this.refresh();
		return true;
	}

	/** Syncs what was kept at once, then what the account service says now, and again as it changes. */
	start(userId: string): () => void {
		const cached = kept(userId);
		if (cached) void this.#adopt(cached, false);
		void this.refresh();
		const timer = setInterval(() => {
			if (document.visibilityState === 'visible') void this.refresh();
		}, REFRESH_MS);
		const onVisible = () => {
			if (document.visibilityState === 'visible' && Date.now() - this.#asked > FOCUS_REFRESH_MS) void this.refresh();
		};
		document.addEventListener('visibilitychange', onVisible);
		return () => {
			clearInterval(timer);
			document.removeEventListener('visibilitychange', onVisible);
			this.sources = null;
			this.behind = false;
			this.#checked = '';
			this.#synced = '';
		};
	}

	/** Offline or a failing service keeps the list this browser has. */
	async refresh(): Promise<void> {
		this.#asked = Date.now();
		const sources = await api.directory.sources().catch(() => null);
		if (sources) await this.#adopt(sources, true);
	}

	async loadPrompts(): Promise<void> {
		if (this.#promptsAsked) return;
		this.#promptsAsked = true;
		this.prompts = await api.node.prompts().catch(() => {
			this.#promptsAsked = false;
			return null;
		});
	}

	async choose(home: Home): Promise<boolean> {
		this.busy = true;
		this.error = '';
		try {
			await this.#adopt(await api.directory.setHome(home), true);
			return true;
		} catch (error) {
			this.error = error instanceof Error && error.message ? error.message : 'Could not save that';
			return false;
		} finally {
			this.busy = false;
		}
	}

	async #adopt(sources: Sources, keep: boolean): Promise<void> {
		this.sources = sources;
		useDirectory(sources);
		if (keep) localStorage.setItem(DEVICE_KEYS.sources, JSON.stringify(sources));
		// An account that has not chosen syncs nothing yet, and a list without its own node would drop its rows.
		if (sources.home === null) return;
		if (sources.home.kind === 'own' && sources.home.url) void this.#checkOwnNode(sources.home.url);
		else this.behind = false;
		const list = syncSources(sources);
		const key = JSON.stringify(list);
		if (key === this.#synced) return;
		this.#synced = key;
		await localDatabase.setSources(list).catch(error => {
			this.#synced = '';
			reportError(error);
		});
	}
}

export const home = new HomeState();
