<script lang="ts">
	import { feedback } from '@stefan.inc/feedback-engine/svelte';
	import { slide } from 'svelte/transition';
	import { cubicOut } from 'svelte/easing';
	import CaretLeft from 'phosphor-svelte/lib/CaretLeft';
	import CaretRight from 'phosphor-svelte/lib/CaretRight';
	import SidebarSimple from 'phosphor-svelte/lib/SidebarSimple';
	import {
		calendarCandidates,
		calendarDays,
		calendarDayTasks,
		calendarDropDue,
		calendarRangeTitle,
		calendarUnscheduled,
		stepCalendar,
		weekStrip,
		type CalendarSpan,
	} from 'shared/calendar.ts';
	import { filterKey } from 'shared/list-filters.ts';
	import { FIXED_NAMES } from 'shared/screens.ts';
	import type { DateKey, Task, TimeOfDay } from 'shared/task.ts';
	import { scheduledDue } from 'shared/triggers.ts';
	import CalendarPlan from '#lib/components/CalendarPlan.svelte';
	import CalendarTimeline from '#lib/components/CalendarTimeline.svelte';
	import CalendarWeekStrip from '#lib/components/CalendarWeekStrip.svelte';
	import FilterMenu from '#lib/components/FilterMenu.svelte';
	import { CalendarDrag, type CalendarDropTarget } from '#lib/calendar-drag.svelte.ts';
	import { clock } from '#lib/clock.svelte.ts';
	import { toastPostponed } from '#lib/completion.ts';
	import { listFilters } from '#lib/list-filters.svelte.ts';
	import { mobile, motion } from '#lib/motion.ts';
	import { quickAddDefaults } from '#lib/screen.ts';
	import { session } from '#lib/session.svelte.ts';
	import { sheets } from '#lib/sheets.svelte.ts';
	import { store } from '#lib/store.svelte.ts';

	const HOUR_HEIGHT = 64;

	let anchor = $state<DateKey>(clock.today);
	let pickedSpan = $state<CalendarSpan | null>(null);
	let pickedPlan = $state<boolean | null>(null);
	let scrollTrigger = $state(0);

	const span = $derived<CalendarSpan>(pickedSpan ?? (mobile.current ? 'day' : 'week'));
	const planOpen = $derived<boolean>(pickedPlan ?? !mobile.current);

	const days = $derived(calendarDays(anchor, span));
	const title = $derived(calendarRangeTitle(days));
	const key = filterKey({ kind: 'calendar' });
	const filter = $derived({ filter: listFilters.get(key), me: session.userId ?? '' });

	const candidates = $derived(calendarCandidates(store.own.tasks, days, clock.today));
	const dayTasks = $derived(calendarDayTasks(store.own.tasks, days, clock.today, filter));
	const plan = $derived(calendarUnscheduled(store.own.tasks, clock.today, filter));
	const planCount = $derived(plan.overdue.length + plan.noDate.length);

	const nowMinutes = $derived.by(() => {
		const d = new Date(clock.now);
		return d.getHours() * 60 + d.getMinutes();
	});

	const busyDays = $derived.by(() => {
		const strip = weekStrip(anchor);
		const set = new Set<DateKey>();
		const stripSet = new Set(strip);
		for (const task of store.own.tasks) {
			if (task.completedAt !== null) continue;
			const due = scheduledDue(task, clock.today);
			if (due && stripSet.has(due.date)) set.add(due.date);
		}
		return set;
	});

	const spanOptions = $derived<{ value: CalendarSpan; label: string }[]>(
		mobile.current
			? [
					{ value: 'day', label: 'Day' },
					{ value: 'three-days', label: '3 Days' },
				]
			: [
					{ value: 'day', label: 'Day' },
					{ value: 'three-days', label: '3 Days' },
					{ value: 'week', label: 'Week' },
				],
	);

	function handleDrop(task: Task, target: CalendarDropTarget) {
		const original = task.due;
		const next = calendarDropDue(target.date, target.kind === 'timed' ? target.minute : null);
		if (original?.date === next.date && original?.time === next.time) return;
		store.updateTask(task.id, { due: next });
		toastPostponed(task, original);
	}

	const drag = new CalendarDrag({
		hourHeight: () => HOUR_HEIGHT,
		onDrop: handleDrop,
	});

	function goToday() {
		anchor = clock.today;
		scrollTrigger += 1;
	}

	function step(delta: number) {
		anchor = stepCalendar(anchor, span, delta);
	}

	function selectDay(date: DateKey) {
		anchor = date;
		if (!mobile.current && span === 'week') {
			pickedSpan = 'day';
		}
	}

	function openSlotQuickAdd(date: DateKey, time: TimeOfDay | null) {
		sheets.openQuickAdd(quickAddDefaults({ kind: 'calendar', date, time }));
	}

	function onkeydown(event: KeyboardEvent) {
		const target = event.target;
		if (
			sheets.current.kind !== 'none' ||
			event.metaKey ||
			event.ctrlKey ||
			event.altKey ||
			(target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)))
		) {
			return;
		}
		if (event.key === 't') {
			event.preventDefault();
			goToday();
		} else if (event.key === '[') {
			event.preventDefault();
			step(-1);
		} else if (event.key === ']') {
			event.preventDefault();
			step(1);
		}
	}
</script>

<svelte:window {onkeydown} />
<svelte:head><title>{FIXED_NAMES.calendar} · ProcrastiMate</title></svelte:head>

<section
	{@attach feedback(undefined, () => ({ span, anchor, planOpen, planCount }))}
	{@attach drag.container}
	class="calendar-page flex min-h-0 flex-col gap-2"
>
	<header class="flex flex-wrap items-center justify-between gap-2 px-1 pt-0.5">
		<div class="flex min-w-0 items-center gap-1.5">
			<div class="-ml-1 shrink-0">
				<FilterMenu list={key} tasks={candidates} />
			</div>
			<h1 class="truncate text-[20px] font-semibold tracking-tight text-ink md:text-[22px]">{title}</h1>
			<div class="ml-1 flex items-center gap-0.5">
				<button
					type="button"
					class="icon-btn size-8 touch:size-11"
					aria-label={`Previous ${span === 'week' ? 'week' : span === 'three-days' ? '3 days' : 'day'}`}
					onclick={() => step(-1)}
				>
					<CaretLeft size={16} weight="bold" />
				</button>
				<button
					type="button"
					class="chip h-8 px-3 text-[12px] font-medium touch:h-11"
					onclick={goToday}
				>
					Today
				</button>
				<button
					type="button"
					class="icon-btn size-8 touch:size-11"
					aria-label={`Next ${span === 'week' ? 'week' : span === 'three-days' ? '3 days' : 'day'}`}
					onclick={() => step(1)}
				>
					<CaretRight size={16} weight="bold" />
				</button>
			</div>
		</div>

		<div class="flex items-center gap-1.5">
			<div class="segmented inline-flex items-center rounded-full p-0.5" role="group" aria-label="Calendar view">
				{#each spanOptions as option (option.value)}
					{@const active = span === option.value}
					<button
						type="button"
						class="seg-btn press rounded-full px-2.5 py-1 text-[12px] font-medium touch:min-h-11 touch:px-3.5"
						class:active
						aria-pressed={active}
						onclick={() => (pickedSpan = option.value)}
					>
						{option.label}
					</button>
				{/each}
			</div>

			<button
				type="button"
				class="chip h-8 gap-1.5 px-3 text-[12px] font-medium touch:h-11"
				data-active={planOpen}
				aria-pressed={planOpen}
				aria-label={planOpen ? 'Hide Plan panel' : 'Show Plan panel'}
				onclick={() => (pickedPlan = !planOpen)}
			>
				<SidebarSimple size={15} weight={planOpen ? 'fill' : 'regular'} />
				<span>Plan</span>
				{#if planCount > 0}
					<span class="rounded-full bg-accent/15 px-1.5 py-0.25 text-[11px] font-semibold tabular-nums text-accent">
						{planCount}
					</span>
				{/if}
			</button>
		</div>
	</header>

	{#if mobile.current || span !== 'week'}
		<div class="shrink-0">
			<CalendarWeekStrip {anchor} today={clock.today} {busyDays} onselect={(date) => (anchor = date)} />
		</div>
	{/if}

	{#if mobile.current && planOpen}
		<div class="shrink-0" transition:slide={motion({ duration: 200, easing: cubicOut })}>
			<CalendarPlan {plan} today={clock.today} {drag} compact />
		</div>
	{/if}

	<div class="flex min-h-0 flex-1 gap-3">
		<CalendarTimeline
			{days}
			{dayTasks}
			today={clock.today}
			{nowMinutes}
			hourHeight={HOUR_HEIGHT}
			{drag}
			{scrollTrigger}
			showDayHeaders={!mobile.current || span !== 'day'}
			onaddslot={openSlotQuickAdd}
			onselectday={selectDay}
		/>

		{#if !mobile.current && planOpen}
			<CalendarPlan {plan} today={clock.today} {drag} />
		{/if}
	</div>
</section>

<style>
	.calendar-page {
		height: calc(100dvh - 4.5rem);
	}

	@media (min-width: 768px) {
		.calendar-page {
			height: calc(100dvh - 1.5rem);
		}
	}

	.segmented {
		background: var(--fill-control);
		box-shadow: inset 0 0 0 1px var(--glass-edge);
	}

	.seg-btn {
		color: var(--color-muted);
	}

	.seg-btn.active {
		background: var(--color-surface);
		color: var(--color-ink);
		box-shadow: 0 1px 3px color-mix(in srgb, var(--glass-shadow) 60%, transparent);
	}
</style>
