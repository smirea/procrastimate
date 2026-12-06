<script lang="ts">
	import { feedback } from '@stefan.inc/feedback-engine/svelte';
	import CalendarPlus from 'phosphor-svelte/lib/CalendarPlus';
	import CalendarStar from 'phosphor-svelte/lib/CalendarStar';
	import DotsSixVertical from 'phosphor-svelte/lib/DotsSixVertical';
	import { canDragCalendarTask, type CalendarUnscheduled } from 'shared/calendar.ts';
	import { formatDate } from 'shared/format.ts';
	import type { DateKey, Task } from 'shared/task.ts';
	import { scheduledDue } from 'shared/triggers.ts';
	import Checkbox from './Checkbox.svelte';
	import PendingCount from './PendingCount.svelte';
	import ProjectGlyph from './ProjectGlyph.svelte';
	import type { CalendarDrag } from '../calendar-drag.svelte.ts';
	import { CHECK_PLAY_MS, completeTask } from '../completion.ts';
	import { PRIORITIES } from '../priorities.ts';
	import { postponer, rowMenu } from '../row-menu.svelte.ts';
	import { sheets } from '../sheets.svelte.ts';
	import { store } from '../store.svelte.ts';

	let {
		plan,
		today,
		drag,
		compact = false,
	}: {
		plan: CalendarUnscheduled;
		today: DateKey;
		drag: CalendarDrag;
		compact?: boolean;
	} = $props();

	let checking = $state<Record<string, boolean>>({});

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

	const empty = $derived(plan.overdue.length === 0 && plan.noDate.length === 0);
</script>

{#snippet planItem(task: Task, overdue: boolean)}
	{@const draggable = canDragCalendarTask(task)}
	{@const isDragging = drag.active?.task.id === task.id}
	{@const project = store.project(task.projectId)}
	{@const due = overdue ? scheduledDue(task, today) : null}
	<li
		{@attach feedback('CalendarPlanRow', () => ({ id: task.id, title: task.title, overdue }))}
		class="plan-row group relative flex items-center gap-2 rounded-2xl px-2.5 py-2 transition-colors"
		class:dragging={isDragging}
		class:cursor-grab={draggable}
		onpointerdown={(event) => drag.start(event, task, 'plan')}
		oncontextmenu={(event) => openMenu(event, task)}
		data-calendar-plan-task={task.id}
	>
		<Checkbox
			checked={!!checking[task.id]}
			tone={PRIORITIES[task.priority].tone}
			label={`Complete ${task.title}`}
			onclick={() => check(task)}
		/>
		<button
			type="button"
			class="min-w-0 flex-1 text-left"
			onclick={() => sheets.openTask(task.id)}
		>
			<div class="truncate text-[13px] font-medium text-ink" class:line-through={checking[task.id]}>
				{task.title}
			</div>
			{#if due || project || task.event}
				<div class="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted">
					{#if due}
						<span class="text-[var(--tone-overdue)]">{formatDate(due.date, today)}</span>
					{/if}
					{#if task.event}
						<span class="inline-flex items-center gap-0.5 text-faint">
							<CalendarStar size={11} />
							<span class="truncate">{task.event.title}</span>
						</span>
					{/if}
					{#if project}
						<span class="inline-flex min-w-0 items-center gap-1 text-faint">
							<ProjectGlyph {project} size={11} />
							<span class="truncate">{project.name}</span>
						</span>
					{/if}
				</div>
			{/if}
		</button>
		{#if draggable}
			<button
				type="button"
				class="icon-btn size-7 shrink-0 text-faint touch:size-11"
				aria-label={`Schedule ${task.title}`}
				data-no-drag
				onclick={(event) => postponer.openBelow(task, event.currentTarget)}
			>
				<CalendarPlus size={15} />
			</button>
			<button
				type="button"
				class="icon-btn hidden size-7 shrink-0 cursor-grab text-faint touch:inline-grid touch:size-11"
				aria-label={`Drag ${task.title} onto calendar`}
				data-handle
				onpointerdown={(event) => drag.start(event, task, 'plan', { handle: true })}
			>
				<DotsSixVertical size={15} />
			</button>
		{/if}
	</li>
{/snippet}

<aside
	{@attach feedback()}
	class={[
		'glass flex min-h-0 flex-col rounded-panel p-3',
		compact ? 'max-h-56' : 'h-full w-64 shrink-0',
	]}
	aria-label="Plan tasks"
>
	<div class="mb-2 flex items-center justify-between px-1">
		<h2 class="text-[13px] font-semibold tracking-tight text-ink">Plan</h2>
		<span class="text-[11px] text-faint">Drag onto calendar</span>
	</div>
	<div class="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain pr-0.5">
		{#if empty}
			<div class="py-8 text-center">
				<p class="text-[13px] font-medium text-ink">All scheduled</p>
				<p class="mt-0.5 text-[12px] text-muted">Overdue and undated tasks show up here.</p>
			</div>
		{:else}
			{#if plan.overdue.length}
				<section aria-label="Overdue tasks to schedule">
					<div class="mb-1 flex items-center justify-between px-1.5">
						<h3 class="text-[11px] font-semibold tracking-wide text-[var(--tone-overdue)] uppercase">Overdue</h3>
						<PendingCount open={plan.overdue.length} class="text-[11px]" />
					</div>
					<ul class="space-y-1">
						{#each plan.overdue as task (task.id)}
							{@render planItem(task, true)}
						{/each}
					</ul>
				</section>
			{/if}
			{#if plan.noDate.length}
				<section aria-label="Unscheduled tasks">
					<div class="mb-1 flex items-center justify-between px-1.5">
						<h3 class="text-[11px] font-semibold tracking-wide text-faint uppercase">No date</h3>
						<PendingCount open={plan.noDate.length} class="text-[11px]" />
					</div>
					<ul class="space-y-1">
						{#each plan.noDate as task (task.id)}
							{@render planItem(task, false)}
						{/each}
					</ul>
				</section>
			{/if}
		{/if}
	</div>
</aside>

<style>
	.plan-row {
		background: color-mix(in srgb, var(--color-surface) 75%, transparent);
		box-shadow: inset 0 0 0 1px var(--glass-edge);
		-webkit-touch-callout: none;
		user-select: none;
	}

	@media (hover: hover) {
		.plan-row:hover {
			background: color-mix(in srgb, var(--color-surface) 95%, transparent);
		}
	}

	.plan-row.dragging {
		opacity: 0.35;
	}
</style>
