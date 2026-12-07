<script lang="ts">
	import { untrack } from 'svelte';
	import { feedback } from '@stefan.inc/feedback-engine/svelte';
	import { formatDate } from 'shared/format.ts';
	import {
		DEFAULT_PRIORITY_DAYS,
		extendPriority,
		formatPriorityCountdown,
		isActivePriority,
		MAX_PRIORITY_DAYS,
		MAX_PRIORITY_WORDS,
		MIN_PRIORITY_DAYS,
		PRIORITY_DURATION_PRESETS,
		priorityEndDate,
		priorityErrorMessage,
		priorityWordCount,
		type CurrentPriority,
		type PriorityError,
	} from 'shared/priorities.ts';
	import type { Label } from 'shared/task.ts';
	import { clock } from '../clock.svelte.ts';
	import { mobile } from '../motion.ts';
	import { store } from '../store.svelte.ts';

	let {
		label,
		ondone,
		oncancel,
		onremove,
	}: {
		/** Provided when editing an existing priority; omitted when adding a new one. */
		label?: Label;
		ondone: (saved?: Label) => void;
		oncancel: () => void;
		onremove?: () => void;
	} = $props();

	const uid = $props.id();
	const initial = untrack(() => ({
		name: label?.name ?? '',
		startDate: label?.priority?.startDate ?? clock.today,
		days: String(label?.priority?.days ?? DEFAULT_PRIORITY_DAYS),
	}));
	let name = $state(initial.name);
	let startDate = $state(initial.startDate);
	let days = $state(initial.days);
	let error = $state<PriorityError | null>(null);

	const editing = $derived(!!label);
	const words = $derived(priorityWordCount(name));
	const tooManyWords = $derived(words > MAX_PRIORITY_WORDS);
	const parsedDays = $derived.by(() => {
		const raw = String(days ?? '').trim();
		if (!/^\d+$/.test(raw)) return null;
		const n = Number(raw);
		return Number.isInteger(n) && n >= MIN_PRIORITY_DAYS && n <= MAX_PRIORITY_DAYS ? n : null;
	});
	const draftPriority = $derived<CurrentPriority | null>(
		parsedDays === null ? null : { startDate, days: parsedDays },
	);
	const isActive = $derived(label ? isActivePriority(label, clock.today) : false);
	const canRestart = $derived(editing && startDate < clock.today);
	const EXTEND_PRESETS = [7, 14, 30] as const;

	function applyExtend(add: number) {
		const base: CurrentPriority = draftPriority ?? { startDate: clock.today, days: DEFAULT_PRIORITY_DAYS };
		const next = extendPriority(base, add, clock.today);
		startDate = next.startDate;
		days = String(next.days);
		error = null;
	}

	function restartToday() {
		startDate = clock.today;
		error = null;
	}

	function submit(event: SubmitEvent) {
		event.preventDefault();
		if (parsedDays === null) {
			error = 'invalid-days';
			return;
		}
		if (label) {
			const nextError = store.updateCurrentPriority(
				label.id,
				{ name, priority: { startDate, days: parsedDays } },
				clock.today,
			);
			if (nextError) {
				error = nextError;
				return;
			}
			ondone(store.label(label.id));
			return;
		}
		const result = store.setCurrentPriority(name, parsedDays, clock.today);
		if (result.error || !result.label) {
			error = result.error ?? 'empty';
			return;
		}
		ondone(result.label);
	}
</script>

<form {@attach feedback()} class="flex flex-col gap-2.5" onsubmit={submit} novalidate>
	<div class="flex flex-col gap-1">
		<div class="flex items-center justify-between text-[12px]">
			<label for={`${uid}-name`} class="font-medium text-muted">Priority</label>
			<span class="tabular-nums {tooManyWords ? 'text-[var(--tone-overdue)]' : 'text-faint'}">
				{words}/{MAX_PRIORITY_WORDS} words
			</span>
		</div>
		<input
			id={`${uid}-name`}
			data-autofocus={mobile.current ? undefined : ''}
			type="text"
			class="field w-full"
			placeholder="e.g. Learn AI"
			autocomplete="off"
			bind:value={name}
			oninput={() => (error = null)}
		/>
	</div>

	<div class="flex flex-col gap-1.5">
		<div class="flex items-center justify-between text-[12px]">
			<label for={`${uid}-days`} class="font-medium text-muted">Duration (days)</label>
			{#if canRestart}
				<button
					type="button"
					class="text-[12px] text-accent hover:underline"
					onclick={restartToday}
				>
					Restart today
				</button>
			{/if}
		</div>
		<input
			id={`${uid}-days`}
			type="text"
			inputmode="numeric"
			pattern="[0-9]*"
			class="field w-full tabular-nums"
			bind:value={days}
			oninput={() => (error = null)}
		/>
		{#if editing && isActive}
			<div class="flex flex-wrap gap-1" role="group" aria-label="Extend duration">
				{#each EXTEND_PRESETS as add (add)}
					<button
						type="button"
						class="chip h-7 px-2.5 text-[12px] tabular-nums touch:h-9"
						onclick={() => applyExtend(add)}
					>
						+{add}d
					</button>
				{/each}
			</div>
		{:else}
			<div class="flex flex-wrap gap-1" role="group" aria-label="Duration presets">
				{#each PRIORITY_DURATION_PRESETS as preset (preset)}
					<button
						type="button"
						class="chip h-7 px-2.5 text-[12px] tabular-nums touch:h-9"
						data-active={parsedDays === preset}
						onclick={() => {
							days = String(preset);
							if (editing) startDate = clock.today;
							error = null;
						}}
					>
						{preset}d
					</button>
				{/each}
			</div>
		{/if}
	</div>

	{#if draftPriority}
		<p class="text-[12px] text-muted tabular-nums">
			{formatPriorityCountdown(draftPriority, clock.today)} · ends {formatDate(priorityEndDate(draftPriority), clock.today)}
		</p>
	{/if}

	{#if error}
		<p role="alert" class="text-[12px] text-[var(--tone-overdue)]">{priorityErrorMessage(error)}</p>
	{/if}

	<div class="flex items-center justify-end gap-1.5 pt-0.5">
		{#if editing && onremove}
			<button
				type="button"
				class="btn btn-quiet mr-auto text-[var(--tone-overdue)]!"
				onclick={() => {
					store.removeCurrentPriority(label!.id);
					onremove();
				}}
			>
				Remove
			</button>
		{/if}
		<button type="button" class="btn btn-quiet" onclick={oncancel}>Cancel</button>
		<button type="submit" class="btn btn-primary press">{editing ? 'Save' : 'Add'}</button>
	</div>
</form>
