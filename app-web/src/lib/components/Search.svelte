<script lang="ts">
	import { feedback } from '@stefan.inc/feedback-engine/svelte';
	import { screenPath } from 'shared/screens.ts';
	import { goto } from '$app/navigation';
	import { fade, scale } from 'svelte/transition';
	import { flip } from 'svelte/animate';
	import { cubicOut } from 'svelte/easing';
	import MagnifyingGlass from 'phosphor-svelte/lib/MagnifyingGlass';
	import ProjectGlyph from './ProjectGlyph.svelte';
	import Tray from 'phosphor-svelte/lib/Tray';
	import Check from 'phosphor-svelte/lib/Check';
	import X from 'phosphor-svelte/lib/X';
	import CalendarBlank from 'phosphor-svelte/lib/CalendarBlank';
	import ArrowElbowDownRight from 'phosphor-svelte/lib/ArrowElbowDownRight';
	import { excerpt, search, searchSections, type SearchRow as Row, type TaskHit } from 'shared/search.ts';
	import { toDateKey } from 'shared/task.ts';
	import Highlighted from './Highlighted.svelte';
	import LinkedText from './LinkedText.svelte';
	import Sheet from './Sheet.svelte';
	import TitleFlow from './TitleFlow.svelte';
	import { store } from '../store.svelte.ts';
	import { labelStyle } from '../label-colors.ts';
	import { labelIcon } from '../label-icon.ts';
	import { isActivePriority } from 'shared/priorities.ts';
	import { clock } from '../clock.svelte.ts';
	import { sheets } from '../sheets.svelte.ts';
	import { motion } from '../motion.ts';
	import { dueTone, formatDate, formatDue } from 'shared/format.ts';
	import { PRIORITIES } from '../priorities.ts';
	import { isMenuKey, rowMenu, taskMenu } from '../row-menu.svelte.ts';

	const uid = $props.id();
	let query = $state('');
	let active = $state(0);
	let input: HTMLInputElement;
	let list = $state<HTMLDivElement>();

	const results = $derived(search(query, store.own.tasks, { projects: store.ownProjects, labels: store.own.labels }));
	const sections = $derived(searchSections(results));
	const rows = $derived(sections.flatMap((section) => section.rows));
	const index = $derived(new Map(rows.map((row, i) => [row.key, i])));
	const optionId = (row: Row) => `${uid}-${row.key}`;

	$effect(() => input.focus());

	$effect(() => {
		void query;
		active = 0;
	});

	$effect(() => {
		const row = rows[active];
		if (row) list?.querySelector(`#${CSS.escape(optionId(row))}`)?.scrollIntoView({ block: 'nearest' });
	});

	function open(row: Row | undefined) {
		if (!row) return;
		switch (row.kind) {
			case 'project':
				sheets.close();
				void goto(screenPath({ kind: 'project', id: row.hit.item.id }));
				return;
			case 'label':
				sheets.close();
				void goto(screenPath({ kind: 'label', id: row.hit.item.id }));
				return;
			case 'task':
				sheets.openTask(row.hit.task.id);
				return;
			default: {
				const never: never = row;
				return never;
			}
		}
	}

	function onkeydown(event: KeyboardEvent) {
		const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
		if (step && rows.length) {
			event.preventDefault();
			active = (active + step + rows.length) % rows.length;
		} else if (event.key === 'Enter') {
			event.preventDefault();
			open(rows[active]);
		} else if (isMenuKey(event)) {
			const row = rows[active];
			const option = row && list?.querySelector(`#${CSS.escape(optionId(row))}`);
			if (row?.kind !== 'task' || !option) return;
			event.preventDefault();
			rowMenu.openBelow({ task: row.hit.task }, option);
		} else if (event.key === 'Escape' || ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k')) {
			event.preventDefault();
			sheets.close();
		}
	}

	const projectOf = (hit: TaskHit) => store.project(hit.task.projectId);
	const labelOf = (name: string) => store.own.labels.find((l) => l.name === name);
</script>

<Sheet {@attach feedback()} label="Search" desktop="scale" class="flex-col-reverse overflow-hidden md:top-[14vh] md:left-1/2 md:max-h-[min(560px,72vh)] md:w-[min(640px,calc(100vw-2rem))] md:-translate-x-1/2 md:flex-col md:rounded-panel">
	<div class="flex shrink-0 items-center gap-2.5 px-4 py-3 touch:py-2">
		<MagnifyingGlass size={18} class="shrink-0 text-muted" />
		<input
			bind:this={input}
			bind:value={query}
			type="search"
			role="combobox"
			aria-label="Search"
			aria-expanded={rows.length > 0}
			aria-controls="{uid}-results"
			aria-autocomplete="list"
			aria-activedescendant={rows[active] ? optionId(rows[active]) : undefined}
			placeholder="Search tasks, notes, projects, and labels"
			autocomplete="off"
			autocapitalize="off"
			spellcheck="false"
			enterkeyhint="search"
			class="h-10 min-w-0 flex-1 bg-transparent text-[17px] outline-none placeholder:text-faint touch:h-11"
			{onkeydown}
		/>
		{#if query}
			<button
				type="button"
				class="icon-btn hit-area size-7 bg-ink/10 touch:size-8"
				aria-label="Clear search"
				onmousedown={(e) => e.preventDefault()}
				onclick={() => {
					query = '';
					input.focus();
				}}
				transition:scale={motion({ start: 0.6, duration: 140, easing: cubicOut })}
			>
				<X size={12} weight="bold" />
			</button>
		{/if}
		<kbd class="rounded-full bg-ink/[0.06] px-2 py-0.5 text-[11px] text-faint touch:hidden">Esc</kbd>
	</div>
	{#if query.trim()}
		<div
			bind:this={list}
			id="{uid}-results"
			role="listbox"
			tabindex="-1"
			aria-label="Search results"
			class="min-h-0 overflow-y-auto overscroll-contain border-ink/5 p-1.5 max-md:border-b md:border-t"
			ontouchmove={() => input.blur()}
		>
			{#each sections as section (section.title)}
				<div role="group" aria-labelledby="{uid}-{section.title}" class="pb-1">
					<div id="{uid}-{section.title}" class="flex items-center justify-between px-2.5 pt-2 pb-1 text-[12px] font-medium tracking-wide text-faint uppercase">
						{section.title}
						<span class="font-normal normal-case tabular-nums">{section.total}</span>
					</div>
					{#each section.rows as row (row.key)}
						{@const i = index.get(row.key)!}
						<!-- Arrow keys and Enter drive the options from the search field, which keeps focus. -->
						<!-- svelte-ignore a11y_click_events_have_key_events -->
						<div
							id={optionId(row)}
							role="option"
							tabindex="-1"
							aria-selected={i === active}
							data-active={i === active}
							class="result flex w-full cursor-pointer items-start gap-3 rounded-2xl px-2.5 py-2 text-left touch:min-h-11 touch:py-2.5"
							animate:flip={motion({ duration: 180, easing: cubicOut })}
							in:fade={motion({ duration: 120 })}
							onmousedown={(e) => e.preventDefault()}
							onpointermove={(e) => e.pointerType === 'mouse' && (active = i)}
							onclick={() => open(row)}
							{@attach row.kind === 'task' && taskMenu(() => ({ task: row.hit.task }))}
						>
							{#if row.kind === 'project'}
								<ProjectGlyph project={row.hit.item} size={18} class="mt-px shrink-0 text-muted" />
								<span class="min-w-0 flex-1 truncate text-[14px] leading-5 touch:text-[15px]">
									<Highlighted highlight={row.hit.name} />
								</span>
							{:else if row.kind === 'label'}
								{@const Icon = labelIcon(row.hit.item)}
								<Icon size={18} class="mt-px shrink-0 text-[var(--label-tone)]" style={labelStyle(row.hit.item.color)} />
								<span class="min-w-0 flex-1 truncate text-[14px] leading-5 touch:text-[15px]">
									<Highlighted highlight={row.hit.name} />
								</span>
							{:else}
								{@const task = row.hit.task}
								{@const project = projectOf(row.hit)}
								{@const notes = row.hit.matches.notes?.[0]}
								{@const completedAt = store.completedAt(task)}
								{@const done = completedAt !== null}
								{@const parent = task.parentId ? store.task(task.parentId) : undefined}
								<span
									class="status mt-0.5 grid size-[18px] shrink-0 place-items-center rounded-full border-[1.5px]"
									class:done
									style={`--tone: ${PRIORITIES[task.priority].tone}`}
									aria-hidden="true"
								>
									{#if done}<Check size={10} weight="bold" />{/if}
								</span>
								<span class="min-w-0 flex-1">
									<TitleFlow
										title={task.title}
										ranges={row.hit.matches.title?.[0]?.ranges}
										labels={(row.hit.matches.labels ?? []).map((match) => {
											const found = labelOf(match.text);
											return {
												...match,
												color: found?.color ?? 'gray',
												priority: found ? isActivePriority(found, clock.today) : false,
											};
										})}
										class="text-[14px] leading-5 touch:text-[15px] {done ? 'text-faint line-through' : ''}"
									/>
									{#if notes}
										<span class="block truncate text-[12px] leading-4 text-muted"><LinkedText {...excerpt(notes)} /></span>
									{/if}
									{#if parent}
										<span class="flex min-w-0 items-center gap-1 text-[12px] leading-4 text-muted" aria-label={`Subtask of ${parent.title}`}>
											<ArrowElbowDownRight size={12} class="shrink-0" /><span class="truncate">{parent.title}</span>
										</span>
									{/if}
									{#if done}
										<span class="mt-0.5 block text-[12px] leading-4 text-muted">
											Completed {formatDate(toDateKey(new Date(completedAt!)), clock.today)}
										</span>
									{:else if task.due}
										<span
											class="mt-0.5 flex items-center gap-1 text-[12px] leading-4"
											style={`color: var(--tone-${dueTone(task.due, clock.today)})`}
										>
											<CalendarBlank size={12} />{formatDue(task.due, clock.today)}
										</span>
									{/if}
								</span>
								<span class="mt-0.5 flex max-w-[40%] shrink-0 items-center gap-1 text-[12px] leading-4 text-muted">
									{#if project}
										<ProjectGlyph {project} size={12} class="shrink-0" />
										<span class="truncate"><Highlighted highlight={row.hit.matches.project?.[0] ?? { text: project.name, ranges: [] }} /></span>
									{:else}
										<Tray size={12} class="shrink-0" />Inbox
									{/if}
								</span>
							{/if}
						</div>
					{/each}
				</div>
			{:else}
				<p class="px-3 py-6 text-center text-[14px] text-muted" in:fade={motion({ duration: 120 })}>No results for “{query.trim()}”</p>
			{/each}
		</div>
	{/if}
</Sheet>

<style>
	.result {
		transition:
			background 120ms var(--ease-spring),
			scale 220ms var(--ease-spring);
	}

	.result[data-active='true'] {
		background: color-mix(in srgb, var(--color-ink) 7%, transparent);
	}

	.result:active {
		background: color-mix(in srgb, var(--color-ink) 10%, transparent);
		scale: 0.98;
	}

	.status {
		border-color: var(--tone);
		background: color-mix(in srgb, var(--tone) 8%, transparent);
	}

	.status.done {
		border-color: var(--color-faint);
		background: var(--color-faint);
		color: var(--color-surface);
	}

	input::-webkit-search-cancel-button {
		display: none;
	}
</style>
