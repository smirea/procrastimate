import { toasts } from './toasts.svelte.ts';

/**
 * A row of a server-backed list. `key` stays the same from the optimistic placeholder to the server's copy, so the
 * row never re-mounts. `saved` settles with the server's copy, or null when the server refused it.
 */
export type Row<T> = { key: string; value: T; pending: boolean; saved: Promise<T | null> };

const PENDING = 'pending-';

/**
 * A list the server owns but the user changes instantly: an add shows its placeholder at once, a remove hides the row
 * at once, and a refusal puts things back and says so in a toast. Acting on a row that is still being created waits
 * for it.
 */
export class OptimisticList<T> {
	rows = $state.raw<Row<T>[]>([]);
	/** Server ids being deleted, so a list read before the delete committed does not bring them back. */
	#removing = new Set<string>();
	#tails = new Map<string, Promise<void>>();

	constructor(private readonly keyOf: (value: T) => string) {}

	/**
	 * The list can be read before or after an add commits, so a row added here survives a list without it, and a row
	 * the list already has keeps its key, so it never re-mounts or loses state tied to it.
	 */
	load(values: readonly T[]) {
		values = values.filter(value => !this.#removing.has(this.keyOf(value)));
		const ids = new Set(values.map(this.keyOf));
		const saved = new Map(this.rows.filter(row => !row.pending).map(row => [this.keyOf(row.value), row]));
		const loaded = values.map(value => {
			const row = saved.get(this.keyOf(value));
			return row ? { ...row, value } : { key: this.keyOf(value), value, pending: false, saved: Promise.resolve(value) };
		});
		const added = this.rows.filter(
			row => row.pending || (row.key.startsWith(PENDING) && !ids.has(this.keyOf(row.value))),
		);
		this.rows = [...loaded, ...added];
	}

	add(placeholder: T, request: () => Promise<T>, failure: string): Row<T> {
		const key = `${PENDING}${crypto.randomUUID()}`;
		const saved = request().then(
			value => {
				const id = this.keyOf(value);
				this.rows = this.rows
					.filter(row => row.key === key || row.pending || this.keyOf(row.value) !== id)
					.map(row => (row.key === key ? { ...row, value, pending: false } : row));
				return value;
			},
			() => {
				if (this.rows.some(row => row.key === key)) toasts.show(failure);
				this.rows = this.rows.filter(row => row.key !== key);
				return null;
			},
		);
		const row = { key, value: placeholder, pending: true, saved };
		this.rows = [...this.rows, row];
		return row;
	}

	/**
	 * Shows `next` at once, then the server's copy, or puts back what the row showed when the server refuses it. A later
	 * change to the row wins over this one's answer, and its requests run after this one's, so it wins on the server too.
	 */
	update(row: Row<T>, next: T, request: (value: T) => Promise<T>, failure: string): Promise<void> {
		const show = () => {
			const prior = this.rows.find(r => r.key === row.key)?.value;
			if (prior !== undefined) this.rows = this.rows.map(r => (r.key === row.key ? { ...r, value: next } : r));
			return prior;
		};
		let prior = this.rows.find(r => r.key === row.key)?.pending === false ? show() : undefined;
		const settle = (to: T) =>
			(this.rows = this.rows.map(r => (r.key === row.key && r.value === next ? { ...r, value: to } : r)));
		return this.#serial(row.key, async () => {
			if ((await row.saved) === null) return;
			prior ??= show();
			if (prior === undefined || !this.rows.some(r => r.key === row.key)) return;
			try {
				settle(await request(next));
			} catch {
				settle(prior);
				toasts.show(failure);
			}
		});
	}

	async remove(row: Row<T>, request: (value: T) => Promise<unknown>, failure: string) {
		const index = this.rows.findIndex(r => r.key === row.key);
		if (index === -1) return;
		const shown = this.rows[index]!;
		this.rows = this.rows.toSpliced(index, 1);
		const value = await row.saved;
		if (value === null) return;
		const id = this.keyOf(value);
		this.#removing.add(id);
		this.rows = this.rows.filter(r => r.pending || this.keyOf(r.value) !== id);
		await this.#serial(row.key, async () => {
			try {
				await request(value);
			} catch {
				const back = { ...row, value: shown.pending ? value : shown.value, pending: false };
				this.rows = this.rows.toSpliced(Math.min(index, this.rows.length), 0, back);
				toasts.show(failure);
			} finally {
				this.#removing.delete(id);
			}
		});
	}

	/** Runs a row's server requests one after another, so the user's last change to it is the server's last too. */
	#serial(key: string, work: () => Promise<void>): Promise<void> {
		const run = (this.#tails.get(key) ?? Promise.resolve()).then(work);
		this.#tails.set(key, run);
		void run.finally(() => {
			if (this.#tails.get(key) === run) this.#tails.delete(key);
		});
		return run;
	}
}
