<script lang="ts">
	import { feedback } from '@stefan.inc/feedback-engine/svelte';
	import { untrack } from 'svelte';
	import CalendarStar from 'phosphor-svelte/lib/CalendarStar';
	import Plus from 'phosphor-svelte/lib/Plus';
	import {
		CALENDAR_DEFAULT_BLOCK_MINUTES,
		CALENDAR_SLOT_MINUTES,
		calendarScrollMinute,
		canDragCalendarTask,
		layoutBlocks,
		minutesToTime,
		slotTimeAtOffset,
		timeToMinutes,
		type CalendarBlockInput,
		type CalendarDayTasks,
	} from 'shared/calendar.ts';
	import { calendarDay, formatTime, WEEKDAY_NAMES } from 'shared/format.ts';
	import { toTimeOfDay, weekdayOf, type DateKey, type Task, type TimeOfDay } from 'shared/task.ts';
	import { scheduledDue } from 'shared/triggers.ts';
	import Checkbox from './Checkbox.svelte';
	import type { CalendarDrag } from '../calendar-drag.svelte.ts';
	import { CHECK_PLAY_MS, completeTask } from '../completion.ts';
	import { PRIORITIES } from '../priorities.ts';
	import { rowMenu } from '../row-menu.svelte.ts';
	import { sheets } from '../sheets.svelte.ts';

	let {
		days,
		dayTasks,
		today,
		nowMinutes,
		hourHeight = 64,
		drag,
		scrollTrigger,
		showDayHeaders = true,
		onaddslot,
		onselectday,
	}: {
		days: readonly DateKey[];
		dayTasks: readonly CalendarDayTasks[];
		today: DateKey;
		nowMinutes: number;
		hourHeight?: number;
		drag: CalendarDrag;
		scrollTrigger: number;
		showDayHeaders?: boolean;
		onaddslot: (date: DateKey, time: TimeOfDay | null) => void;
		onselectday?: (date: DateKey) => void;
	} = $props();

	const HOURS = Array.from({ length: 24 }, (_, h) => h);
	const gridHeight = $derived(24 * hourHeight);
	const blockHeight = $derived((CALENDAR_DEFAULT_BLOCK_MINUTES / 60) * hourHeight);

	let scroller = $state<HTMLDivElement>();
	let checking = $state<Record<string, boolean>>({});
	let hoverSlot = $state<{ date: DateKey; minute: number } | null>(null);

	const byDate = $derived(new Map(dayTasks.map((d) => [d.date, d])));

	const layoutsByDate = $derived.by(() => {
		const map = new Map<DateKey, { task: Task; startMinute: number; endMinute: number; column: number; columns: number }[]>();
		for (const day of dayTasks) {
			const inputs: CalendarBlockInput[] = [];
			const taskMap = new Map<string, Task>();
			for (const task of day.timed) {
				const due = scheduledDue(task, today);
				if (!due?.time) continue;
				const startMinute = timeToMinutes(due.time);
				const endMinute = Math.min(24 * 60, startMinute + CALENDAR_DEFAULT_BLOCK_MINUTES);
				inputs.push({ id: task.id, startMinute, endMinute, rank: task.priority });
				taskMap.set(task.id, task);
			}
			const laid = layoutBlocks(inputs).flatMap((item) => {
				const task = taskMap.get(item.id);
				return task ? [{ ...item, task }] : [];
			});
			map.set(day.date, laid);
		}
		return map;
	});

	$effect(() => {
		void scrollTrigger;
		if (!scroller) return;
		const viewingToday = untrack(() => days.includes(today));
		const minute = calendarScrollMinute(viewingToday, untrack(() => nowMinutes));
		const targetTop = Math.max(0, (minute / 60) * hourHeight - 16);
		scroller.scrollTo({ top: targetTop, behavior: scrollTrigger > 0 ? 'smooth' : 'instant' });
	});

	function check(task: Task) {
		if (checking[task.id]) return;
		checking[task.id] = true;
		setTimeout(() => {
			completeTask(task);
			delete checking[task.id];
		}, CHECK_PLAY_MS);
	}

	function openMenu(event: MouseEvent, task: Task) {
		event.preventDefault();
		rowMenu.open({ task, toggle: () => check(task) }, event.clientX, event.clientY);
	}

	function hourLabel(hour: number): string {
		const suffix = hour < 12 ? 'AM' : 'PM';
		const h = hour % 12 || 12;
		return `${h} ${suffix}`;
	}

	function onSlotClick(event: MouseEvent, date: DateKey, hour: number) {
		if (drag.busy) return;
		const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
		const half = event.clientY - rect.top >= hourHeight / 2 ? 30 : 0;
		const time = toTimeOfDay(hour, event.detail === 0 ? 0 : half);
		onaddslot(date, time);
	}

	function onColumnMove(event: PointerEvent, date: DateKey) {
		if (event.pointerType !== 'mouse' || drag.active) {
			hoverSlot = null;
			return;
		}
		if ((event.target as Element).closest('[data-calendar-task]')) {
			hoverSlot = null;
			return;
		}
		const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
		const time = slotTimeAtOffset(event.clientY - rect.top, hourHeight, CALENDAR_SLOT_MINUTES);
		hoverSlot = { date, minute: timeToMinutes(time) };
	}

	function targetSummary(): string {
		const target = drag.active?.target;
		if (!target) return 'Drop on calendar';
		const day = WEEKDAY_NAMES[weekdayOf(target.date)]!;
		return target.kind === 'all-day' ? `${day} · All day` : `${day} · ${formatTime(minutesToTime(target.minute))}`;
	}

	function startTimedDrag(event: PointerEvent, task: Task) {
		const el = event.currentTarget as HTMLElement;
		const grabOffsetY = Math.max(0, Math.min(blockHeight, event.clientY - el.getBoundingClientRect().top));
		drag.start(event, task, 'timed', { grabOffsetY });
	}
</script>

<div {@attach feedback()} class="timeline-shell flex min-h-0 flex-1 flex-col overflow-hidden rounded-panel">
	{#if showDayHeaders}
		<div class="day-header-row flex shrink-0 items-center border-b border-[var(--glass-edge)] pr-2">
			<div class="w-14 shrink-0"></div>
			<div class="grid min-w-0 flex-1" style:grid-template-columns={`repeat(${days.length}, minmax(0, 1fr))`}>
				{#each days as date (date)}
					{@const isToday = date === today}
					{@const dayNum = Number(date.slice(8))}
					<div class="flex items-center justify-center gap-1.5 py-2.5">
						<button
							type="button"
							class="press flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[12px] font-medium transition-colors"
							class:text-accent={isToday}
							class:text-muted={!isToday}
							aria-label={calendarDay(date, today)}
							onclick={() => onselectday?.(date)}
						>
							<span>{WEEKDAY_NAMES[weekdayOf(date)]}</span>
							<span
								class={[
									'inline-grid size-6 place-items-center rounded-full text-[13px] font-semibold tabular-nums',
									isToday ? 'bg-accent text-on-accent' : 'text-ink',
								]}
							>
								{dayNum}
							</span>
						</button>
					</div>
				{/each}
			</div>
		</div>
	{/if}

	<div class="allday-row flex max-h-32 shrink-0 overflow-y-auto overscroll-contain border-b border-[var(--glass-edge)] pr-2 md:max-h-40">
		<div class="flex w-14 shrink-0 items-start justify-end whitespace-nowrap pl-2 pr-2 pt-2.5 text-[10px] font-medium tracking-wide text-faint uppercase">
			All day
		</div>
		<div class="grid min-w-0 flex-1" style:grid-template-columns={`repeat(${days.length}, minmax(0, 1fr))`}>
			{#each days as date (date)}
				{@const allDay = byDate.get(date)?.allDay ?? []}
				{@const dropActive = drag.active?.target?.kind === 'all-day' && drag.active.target.date === date}
				<div
					data-calendar-allday={date}
					class="allday-cell group relative flex min-h-8 flex-col gap-1 border-l border-[var(--glass-edge)] px-1 py-1 transition-colors first:border-l-0"
					class:drop-active={dropActive}
				>
					{#each allDay as task (task.id)}
						{@const draggable = canDragCalendarTask(task)}
						{@const isDragging = drag.active?.task.id === task.id}
						<div
							{@attach feedback('CalendarAllDayTask', () => ({ id: task.id, title: task.title, date }))}
							role="group"
							aria-label={task.title}
							data-calendar-task={task.id}
							class="allday-pill flex items-center gap-1 rounded-lg px-1.5 py-1 text-[11px]"
							class:dragging={isDragging}
							class:cursor-grab={draggable}
							style:--bar={task.priority < 4 ? PRIORITIES[task.priority].tone : 'var(--color-accent)'}
							onpointerdown={(event) => drag.start(event, task, 'all-day')}
							oncontextmenu={(event) => openMenu(event, task)}
						>
							<Checkbox
								checked={!!checking[task.id]}
								tone={PRIORITIES[task.priority].tone}
								label={`Complete ${task.title}`}
								class="size-3.5!"
								onclick={() => check(task)}
							/>
							<button
								type="button"
								class="min-w-0 flex-1 truncate text-left font-medium text-ink"
								class:line-through={checking[task.id]}
								onclick={() => sheets.openTask(task.id)}
							>
								{task.title}
							</button>
							{#if task.event}
								<CalendarStar size={11} class="shrink-0 text-faint" aria-hidden="true" />
							{/if}
						</div>
					{/each}
					<button
						type="button"
						class={[
							'allday-add flex items-center justify-center rounded-md text-[11px] text-faint transition-opacity focus-visible:opacity-100',
							allDay.length
								? 'absolute right-1 bottom-0.5 size-5 opacity-0 group-hover:opacity-100'
								: 'h-6 w-full opacity-0 group-hover:opacity-100 touch:opacity-60',
						]}
						aria-label={`Add all-day task on ${calendarDay(date, today)}`}
						onclick={() => onaddslot(date, null)}
					>
						<Plus size={12} weight="bold" />
					</button>
				</div>
			{/each}
		</div>
	</div>

	<div
		bind:this={scroller}
		data-calendar-scroller
		class="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-28 pr-2 md:pb-10"
	>
		<div class="relative flex" style:height={`${gridHeight}px`}>
			<div class="relative w-14 shrink-0 select-none" aria-hidden="true">
				{#each HOURS as hour (hour)}
					{#if hour > 0}
						<div
							class="absolute right-2 -translate-y-1/2 text-[11px] font-medium tabular-nums text-faint"
							style:top={`${hour * hourHeight}px`}
						>
							{hourLabel(hour)}
						</div>
					{/if}
				{/each}
			</div>

			<div
				class="relative grid min-w-0 flex-1"
				style:grid-template-columns={`repeat(${days.length}, minmax(0, 1fr))`}
			>
				{#each days as date (date)}
					{@const isToday = date === today}
					{@const blocks = layoutsByDate.get(date) ?? []}
					{@const dropSlot = drag.active?.target?.kind === 'timed' && drag.active.target.date === date ? drag.active.target : null}
					<div
						data-calendar-day={date}
						role="region"
						aria-label={`Schedule for ${calendarDay(date, today)}`}
						class="day-col relative border-l border-[var(--glass-edge)] first:border-l-0"
						class:today-col={isToday}
						onpointermove={(event) => onColumnMove(event, date)}
						onpointerleave={() => {
							if (hoverSlot?.date === date) hoverSlot = null;
						}}
					>
						{#each HOURS as hour (hour)}
							<button
								type="button"
								class="hour-slot absolute inset-x-0 border-t border-[var(--glass-edge)] text-left focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent"
								style:top={`${hour * hourHeight}px`}
								style:height={`${hourHeight}px`}
								aria-label={`Add task on ${calendarDay(date, today)} at ${formatTime(toTimeOfDay(hour, 0))}`}
								data-tooltip="off"
								onclick={(event) => onSlotClick(event, date, hour)}
							>
								<span
									class="half-line pointer-events-none absolute inset-x-0 border-t border-dashed border-[var(--glass-edge)] opacity-45"
									style:top={`${hourHeight / 2}px`}
								></span>
							</button>
						{/each}

						{#if hoverSlot?.date === date && !drag.active}
							<div
								class="hover-slot pointer-events-none absolute inset-x-1 flex items-center gap-1 rounded-xl px-2 text-[11px] font-medium text-accent"
								style:top={`${(hoverSlot.minute / 60) * hourHeight + 1}px`}
								style:height={`${blockHeight - 2}px`}
							>
								<Plus size={11} weight="bold" />
								<span>{formatTime(minutesToTime(hoverSlot.minute))}</span>
							</div>
						{/if}

						{#if dropSlot && drag.active}
							<div
								class="drop-ghost pointer-events-none absolute inset-x-1 z-20 flex items-center justify-between gap-1 rounded-xl px-2 py-1"
								style:top={`${(dropSlot.minute / 60) * hourHeight + 1}px`}
								style:height={`${Math.max(28, blockHeight - 2)}px`}
							>
								<span class="truncate text-[12px] font-semibold text-accent">{drag.active.task.title}</span>
								<span class="shrink-0 text-[11px] font-semibold tabular-nums text-accent">
									{formatTime(minutesToTime(dropSlot.minute))}
								</span>
							</div>
						{/if}

						{#each blocks as block (block.task.id)}
							{@const task = block.task}
							{@const draggable = canDragCalendarTask(task)}
							{@const isDragging = drag.active?.task.id === task.id}
							{@const top = (block.startMinute / 60) * hourHeight + 1}
							{@const height = Math.max(28, ((block.endMinute - block.startMinute) / 60) * hourHeight - 2)}
							{@const leftPct = (block.column / block.columns) * 100}
							{@const widthPct = (1 / block.columns) * 100}
							{@const due = scheduledDue(task, today)}
							{@const compactBlock = days.length >= 5}
							<div
								{@attach feedback('CalendarTimedTask', () => ({ id: task.id, title: task.title, date, startMinute: block.startMinute }))}
								role="group"
								aria-label={task.title}
								data-calendar-task={task.id}
								class="task-block absolute z-10 flex items-center gap-1 overflow-hidden rounded-lg px-1.5 py-0.5"
								class:dragging={isDragging}
								class:cursor-grab={draggable}
								class:event-anchored={task.event !== null}
								style:top={`${top}px`}
								style:height={`${height}px`}
								style:left={`calc(${leftPct}% + 2px)`}
								style:width={`calc(${widthPct}% - 4px)`}
								style:--bar={task.priority < 4 ? PRIORITIES[task.priority].tone : 'var(--color-accent)'}
								onpointerdown={(event) => startTimedDrag(event, task)}
								oncontextmenu={(event) => openMenu(event, task)}
							>
								<Checkbox
									checked={!!checking[task.id]}
									tone={PRIORITIES[task.priority].tone}
									label={`Complete ${task.title}`}
									class="size-3.5!"
									onclick={() => check(task)}
								/>
								<button
									type="button"
									class="flex min-w-0 flex-1 items-baseline gap-1.5 text-left"
									onclick={() => sheets.openTask(task.id)}
								>
									<span
										class={['min-w-0 truncate font-medium text-ink', compactBlock ? 'text-[11px]' : 'text-[12px]']}
										class:line-through={checking[task.id]}
									>
										{task.title}
									</span>
									{#if due?.time && !compactBlock && block.columns === 1}
										<span class={['shrink-0 text-[10px] tabular-nums text-muted', days.length > 1 && 'hidden sm:inline']}>
											{formatTime(due.time)}
										</span>
									{/if}
								</button>
								{#if task.event}
									<CalendarStar size={11} class="shrink-0 text-faint" aria-hidden="true" />
								{/if}
							</div>
						{/each}

						{#if isToday}
							<div
								class="now-line pointer-events-none absolute inset-x-0 z-20 flex items-center"
								style:top={`${(nowMinutes / 60) * hourHeight}px`}
								aria-label={`Current time ${formatTime(toTimeOfDay(Math.floor(nowMinutes / 60), nowMinutes % 60))}`}
							>
								<span class="now-dot -ml-1 size-2 rounded-full"></span>
								<span class="now-bar h-[1.5px] flex-1"></span>
							</div>
						{/if}
					</div>
				{/each}
			</div>
		</div>
	</div>
</div>

{#if drag.active}
	<div
		class="drag-floating glass-strong pointer-events-none fixed z-50 flex max-w-60 items-center gap-2 rounded-2xl px-3 py-2"
		style:left={`${drag.active.clientX + 12}px`}
		style:top={`${drag.active.clientY - 18}px`}
	>
		<span class="truncate text-[13px] font-semibold text-ink">{drag.active.task.title}</span>
		<span class="shrink-0 rounded-full bg-accent/15 px-2 py-0.5 text-[11px] font-semibold tabular-nums text-accent">
			{targetSummary()}
		</span>
	</div>
{/if}

<style>
	.timeline-shell {
		background: color-mix(in srgb, var(--glass-solid) 86%, transparent);
		box-shadow: inset 0 0 0 1px var(--glass-edge);
	}

	.today-col {
		background: color-mix(in srgb, var(--color-accent) 3%, transparent);
	}

	.allday-cell.drop-active {
		background: color-mix(in srgb, var(--color-accent) 14%, transparent);
		box-shadow: inset 0 0 0 1.5px var(--color-accent);
	}

	.allday-pill,
	.task-block {
		background: color-mix(in srgb, var(--bar) 12%, var(--glass-solid));
		box-shadow:
			inset 3px 0 0 0 var(--bar),
			inset 0 0 0 1px color-mix(in srgb, var(--bar) 24%, transparent);
		-webkit-touch-callout: none;
		user-select: none;
		transition:
			opacity 140ms var(--ease-spring),
			background 140ms var(--ease-spring),
			box-shadow 140ms var(--ease-spring);
	}

	.task-block.event-anchored {
		border-style: dashed;
		box-shadow:
			inset 3px 0 0 0 var(--color-muted),
			inset 0 0 0 1px var(--glass-edge);
		background: color-mix(in srgb, var(--color-ink) 6%, var(--glass-solid));
	}

	@media (hover: hover) {
		.allday-pill:hover,
		.task-block:hover {
			background: color-mix(in srgb, var(--bar) 18%, var(--glass-solid));
		}
	}

	.allday-pill.dragging,
	.task-block.dragging {
		opacity: 0.35;
	}

	.hover-slot {
		background: color-mix(in srgb, var(--color-accent) 8%, transparent);
		border: 1px dashed color-mix(in srgb, var(--color-accent) 38%, transparent);
	}

	.drop-ghost {
		background: color-mix(in srgb, var(--color-accent) 16%, var(--glass-solid));
		border: 1.5px solid var(--color-accent);
		box-shadow: 0 6px 18px -6px color-mix(in srgb, var(--color-accent) 55%, transparent);
	}

	.now-dot,
	.now-bar {
		background: var(--tone-overdue);
	}

	.drag-floating {
		box-shadow:
			0 16px 36px -10px var(--glass-shadow-strong),
			inset 0 0 0 1px color-mix(in srgb, var(--color-accent) 30%, transparent);
	}
</style>
