<script lang="ts">
	import { feedback } from '@stefan.inc/feedback-engine/svelte';
	import { calendarDay, WEEKDAY_NAMES } from 'shared/format.ts';
	import { weekStrip } from 'shared/calendar.ts';
	import { weekdayOf, type DateKey } from 'shared/task.ts';

	let {
		anchor,
		today,
		busyDays,
		onselect,
	}: {
		anchor: DateKey;
		today: DateKey;
		busyDays: ReadonlySet<DateKey>;
		onselect: (date: DateKey) => void;
	} = $props();

	const days = $derived(weekStrip(anchor));
</script>

<div {@attach feedback()} class="grid grid-cols-7 gap-1 px-0.5 py-1.5" role="group" aria-label="Week days">
	{#each days as date (date)}
		{@const isSelected = date === anchor}
		{@const isToday = date === today}
		{@const dayNumber = Number(date.slice(8))}
		{@const hasTasks = busyDays.has(date)}
		<button
			type="button"
			class="press flex flex-col items-center gap-0.5 rounded-2xl py-1.5 transition-colors touch:py-2"
			class:selected={isSelected}
			class:today={isToday && !isSelected}
			aria-label={calendarDay(date, today)}
			aria-current={isSelected ? 'date' : undefined}
			onclick={() => onselect(date)}
		>
			<span class="text-[11px] font-medium" class:text-muted={!isSelected} class:text-on-accent={isSelected}>
				{WEEKDAY_NAMES[weekdayOf(date)]!.slice(0, 1)}
			</span>
			<span class="text-[14px] font-semibold tabular-nums" class:text-accent={isToday && !isSelected} class:text-on-accent={isSelected}>
				{dayNumber}
			</span>
			<span
				class="size-1 rounded-full"
				class:bg-on-accent={hasTasks && isSelected}
				class:bg-accent={hasTasks && !isSelected}
				class:opacity-0={!hasTasks}
				aria-hidden="true"
			></span>
		</button>
	{/each}
</div>

<style>
	.selected {
		background: var(--color-accent);
		color: var(--color-on-accent);
		box-shadow: 0 4px 12px -4px color-mix(in srgb, var(--color-accent) 65%, transparent);
	}

	.today {
		background: color-mix(in srgb, var(--color-accent) 10%, transparent);
	}

	@media (hover: hover) {
		button:not(.selected):hover {
			background: color-mix(in srgb, var(--color-ink) 6%, transparent);
		}
	}
</style>
