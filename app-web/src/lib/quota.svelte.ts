import { api, onApiResponse } from './api.ts';
import { onNodeResponse } from './nodes.ts';
import { toasts } from './toasts.svelte.ts';

/** sync-engine's breaker header, kept here since its constant lives in the Cloudflare package. */
const QUOTA_TRIPPED_HEADER = 'x-quota-tripped';

/**
 * The server's daily database budget as this tab last heard it. Any API answer or a sync pause can trip it; the next
 * answer that is not a trip, the owner's reset, or the end of the pause clears it. Tripped, the app keeps working on
 * its local copy and the layout shows a banner; the first trip a page load sees also toasts.
 */
class Quota {
	/** Epoch milliseconds when the server's breaker reopens, else null. */
	until = $state<number | null>(null);
	resetting = $state(false);
	#toasted = false;
	#expiry: ReturnType<typeof setTimeout> | undefined;
	#waiters = new Set<() => void>();
	#cleared = new Set<() => void>();

	/** Reads an answer from the app's own API. */
	observe(response: Response) {
		const tripped = response.status === 503 && response.headers.has(QUOTA_TRIPPED_HEADER);
		if (!tripped) {
			if (response.ok) this.#clear();
			return;
		}
		const seconds = Number(response.headers.get('retry-after'));
		this.trip(Date.now() + (Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 60_000));
	}

	trip(until: number) {
		if (until <= Date.now()) return;
		this.until = until;
		clearTimeout(this.#expiry);
		this.#expiry = setTimeout(() => this.#clear(), until - Date.now());
		if (this.#toasted) return;
		this.#toasted = true;
		toasts.show('Sync is paused: the server hit today’s database limit', undefined, 8000);
	}

	/** Resolves after `ms`, or as soon as the quota clears. */
	wait(ms: number): Promise<void> {
		return new Promise(resolve => {
			const done = () => {
				clearTimeout(timer);
				this.#waiters.delete(done);
				resolve();
			};
			const timer = setTimeout(done, ms);
			this.#waiters.add(done);
		});
	}

	/** Runs on every clear, for the sync engine to lift its own pause; `api.ts` imports this module, so it cannot. */
	onClear(listener: () => void): () => void {
		this.#cleared.add(listener);
		return () => void this.#cleared.delete(listener);
	}

	/** Answers the server's message when it refuses, such as for anyone but the owner. */
	async reset(): Promise<string | null> {
		if (this.resetting) return null;
		this.resetting = true;
		try {
			await api.quota.reset();
			return null;
		} catch (error) {
			return error instanceof Error && error.message ? error.message : 'Could not reset the quota';
		} finally {
			this.resetting = false;
		}
	}

	#clear() {
		clearTimeout(this.#expiry);
		if (this.until === null) return;
		this.until = null;
		for (const waiter of this.#waiters) waiter();
		for (const listener of this.#cleared) listener();
	}
}

export const quota = new Quota();
onApiResponse(response => quota.observe(response));
onNodeResponse(response => quota.observe(response));
