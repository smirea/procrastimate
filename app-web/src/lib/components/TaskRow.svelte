<script module lang="ts">
	let observer: ResizeObserver | undefined;

	/**
	 * The browser decides whether the meta shares the row's last line (the title, or the last notes or subtask preview),
	 * since a wrapping flex row breaks on natural widths. This only reads where the meta landed and flips the date's order
	 * and the alignment, which changes no size (a flip that did would loop the observer), so it can't oscillate. The text's size catches a wrap, but meta
	 * that appears or grows within its line changes no height, so the meta is observed too.
	 */
	function sync(text: HTMLElement) {
		const meta = text.querySelector<HTMLElement>('[data-row-meta]');
		const last = meta?.previousElementSibling as HTMLElement | null | undefined;
		const inline = !!last && !!meta && meta.offsetTop < last.offsetTop + last.offsetHeight - 1;
		if (inline) text.dataset.inline = '';
		else delete text.dataset.inline;
	}

	/** Observes the row's text or its meta, and syncs the text either way. */
	function fit(el: HTMLElement) {
		observer ??= new ResizeObserver((entries) => {
			for (const { target } of entries) sync((target.hasAttribute('data-row-meta') ? target.parentElement : target) as HTMLElement);
		});
		observer.observe(el);
		return () => observer?.unobserve(el);
	}
</script>

<script lang="ts">
	import { feedback } from '@stefan.inc/feedback-engine/svelte';
	import Bell from 'phosphor-svelte/lib/Bell';
	import ChatCircle from 'phosphor-svelte/lib/ChatCircle';
	import { scale } from 'svelte/transition';
	import { notesPreview } from 'shared/links.ts';
	import { cubicOut } from 'svelte/easing';
	import CalendarBlank from 'phosphor-svelte/lib/CalendarBlank';
	import CalendarStar from 'phosphor-svelte/lib/CalendarStar';
	import MapPin from 'phosphor-svelte/lib/MapPin';
	import ProjectGlyph from './ProjectGlyph.svelte';
	import Tray from 'phosphor-svelte/lib/Tray';
	import Repeat from 'phosphor-svelte/lib/Repeat';
	import Waveform from 'phosphor-svelte/lib/Waveform';
	import ImageSquare from 'phosphor-svelte/lib/ImageSquare';
	import Paperclip from 'phosphor-svelte/lib/Paperclip';
	import ArrowElbowDownRight from 'phosphor-svelte/lib/ArrowElbowDownRight';
	import CalendarPlus from 'phosphor-svelte/lib/CalendarPlus';
	import CloudArrowUp from 'phosphor-svelte/lib/CloudArrowUp';
	import Smiley from 'phosphor-svelte/lib/Smiley';
	import type { Snippet } from 'svelte';
	import type { Task } from 'shared/task.ts';
	import Checkbox from './Checkbox.svelte';
	import LinkedText from './LinkedText.svelte';
	import TitleFlow from './TitleFlow.svelte';
	import SubtaskProgress from './SubtaskProgress.svelte';
	import PersonName from './PersonName.svelte';
	import ReactionChips from './ReactionChips.svelte';
	import ReactionPicker from './ReactionPicker.svelte';
	import { useLookup } from '../lookup.ts';
	import { session } from '../session.svelte.ts';
	import { clock } from '../clock.svelte.ts';
	import { reveal } from '../sheets.svelte.ts';
	import { motion } from '../motion.ts';
	import { store } from '../store.svelte.ts';
	import { addedAgo, attachmentsLabel, dueTone, formatDue, formatTime, repeatLabel } from 'shared/format.ts';
	import { isImage } from 'shared/values.ts';
	import { isActivePriority } from 'shared/priorities.ts';
	import { toDateKey } from 'shared/task.ts';
	import { eventLabel, formatLocation, scheduledDue } from 'shared/triggers.ts';
	import { parseMemoSource } from 'shared/memo-tasks.ts';
	import { githubLabel } from 'shared/github.ts';
	import GithubLogo from 'phosphor-svelte/lib/GithubLogo';
	import { PRIORITIES } from '../priorities.ts';
	import { completeTask, CHECK_PLAY_MS } from '../completion.ts';
	import { progressOf } from 'shared/subtasks.ts';
	import { postponer, taskMenu } from '../row-menu.svelte.ts';

	let {
		task,
		showProject = false,
		timeOnly = false,
		showAdded = false,
		subtask = false,
		card = false,
		trailing,
	}: {
		task: Task;
		showProject?: boolean;
		timeOnly?: boolean;
		showAdded?: boolean;
		/**
		 * A row in its parent's details: it stays when done, toggles in place with no toast since the checkbox is its own
		 * undo, opens by sliding in, and wraps its whole title.
		 */
		subtask?: boolean;
		/** The card quick add shows for the task it just saved: the row's display with no checkbox or row actions. */
		card?: boolean;
		trailing?: Snippet;
	} = $props();

	const lookup = useLookup();
	let checking = $state(false);
	// The row shows one truncated line, so linking and favicons for the rest of a long note only cost DOM and requests.
	const preview = $derived(notesPreview(task.notes));
	const editable = $derived(lookup.canEdit(task.id));
	const project = $derived(lookup.project(task.projectId));
	const section = $derived(lookup.section(task.sectionId));
	const labelChips = $derived(
		lookup.labelsOf(task).map((label) => ({
			text: label.name,
			ranges: [],
			color: label.color,
			priority: isActivePriority(label, clock.today),
		})),
	);
	const parent = $derived(task.parentId && !subtask ? lookup.task(task.parentId) : undefined);
	const subtasks = $derived(lookup.subtasks(task.id));
	/** A task left open under a completed parent is done with it. */
	const done = $derived(lookup.completedAt(task) !== null);
	const progress = $derived(progressOf(subtasks, done));
	const pending = $derived(done ? [] : subtasks.filter((s) => s.completedAt === null));
	const due = $derived(done ? null : scheduledDue(task, clock.today));
	const event = $derived(task.event ? eventLabel(task.event, clock.today) : null);
	const fromMemo = $derived(parseMemoSource(task.sourceKey) !== null);
	const commentBadge = $derived(lookup.commentBadge(task.id));
	const reactionGroups = $derived(lookup.reactions(task.id));
	const myReaction = $derived(reactionGroups?.find((group) => group.authorIds.includes(session.userId ?? ''))?.emoji);
	const canReact = $derived(!card && lookup.menus && editable);
	const canPostpone = $derived(!card && !task.event && editable && !done);
	const hasReactions = $derived(!!reactionGroups && !card);
	const unsynced = $derived(lookup.unsynced(task.id));
	/** Null `createdBy` is a task the user made before the server stamped it, or an import, so it names no one. */
	const other = $derived(task.createdBy !== null && task.createdBy !== session.userId);
	const by = $derived(other ? store.person(task.createdBy) : undefined);

	/** The last preview line keeps at least 8rem and takes all the room meta beside it leaves, as on iOS. */
	const previewLast = 'min-w-0 grow-[999] basis-32';

	const revealed = $derived(reveal.id === task.id);
	let row: HTMLElement;
	$effect(() => {
		if (revealed) row.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
	});

	function complete() {
		if (subtask) {
			if (done) store.reopenTask(task.id);
			else store.completeTask(task.id, clock.today);
			return;
		}
		if (checking) return;
		checking = true;
		setTimeout(() => {
			completeTask(task);
			checking = false;
		}, CHECK_PLAY_MS);
	}
</script>

<div
	{@attach feedback()}
	bind:this={row}
	class="group flex items-start gap-3 rounded-2xl px-2 transition-colors duration-500 hover:bg-surface/60"
	class:revealed
	data-task={subtask || card ? undefined : task.title}
	{@attach lookup.menus && !card && taskMenu(() => ({ task, toggle: subtask || !done ? complete : undefined }))}
>
	{#if card}
		<!-- The card shows the task, so it has no checkbox. -->
	{:else if editable}
		<Checkbox checked={checking || done} tone={PRIORITIES[task.priority].tone} label={`Complete ${task.title}`} class="mt-3 touch:mt-3.5" onclick={complete} />
	{:else}
		<span class="mt-3 size-[18px] shrink-0 rounded-full border-[1.5px] border-dashed border-faint/60 touch:mt-3.5 touch:size-5" aria-hidden="true"></span>
	{/if}
	<!-- The button sits under the text rather than around it, since HTML forbids a link inside a button. -->
	<div class="relative min-w-0 flex-1 py-2.5 touch:min-h-11 touch:py-3" data-row-text>
		<button type="button" class="absolute inset-0 rounded-xl" aria-label={card ? `Edit ${task.title}` : task.title} onclick={() => lookup.open(task.id, subtask ? 'forward' : 'none')}></button>
		<div class="text pointer-events-none relative flex flex-wrap items-center gap-x-3 gap-y-0.5" {@attach fit}>
			<div class={['min-w-0 grow', (task.notes || pending.length) && 'basis-full']} data-row-title>
				<TitleFlow
					title={task.title}
					labels={labelChips}
					wrap={subtask}
					class="text-[14px] leading-5 transition-colors {checking || done ? 'text-faint line-through' : 'text-ink'}"
				/>
			</div>
			{#if task.notes}
				<div class={['truncate text-[12px] leading-4 text-muted', pending.length ? 'basis-full' : previewLast]}><LinkedText text={preview} /></div>
			{/if}
			{#if pending.length}
				<ul class="truncate text-[12px] leading-4 text-muted {previewLast}" aria-label="Open subtasks">
					{#each pending as item (item.id)}
						<li class="inline not-first:ml-3"><span class="text-faint" aria-hidden="true">〇</span> {item.title}</li>
					{/each}
				</ul>
			{/if}
			{#if due || task.recurrence || task.reminders.length || task.attachments.length || task.github.length || task.location || progress || commentBadge || parent || fromMemo || other || showProject}
				<div class="meta flex min-w-0 grow flex-wrap items-center gap-x-3 gap-y-1 text-[12px] leading-4 text-muted" data-row-meta {@attach fit}>
					{#if task.event && event && due}
						<span
							class="due flex min-w-0 items-center gap-1"
							aria-label={[event.when, `${event.lead}${task.event.series ? ' every' : ''} ${event.title}${event.trail ? ` ${event.trail}` : ''}`].filter(Boolean).join(', ')}
						>
							{#if event.when}<span class="shrink-0" style={`color: var(--tone-${dueTone(due, clock.today)})`}>{event.when}</span>{/if}
							<span class="flex min-w-0 items-center gap-1 text-muted">
								{#if event.when}<span class="shrink-0">(</span>{/if}
								{#if task.event.series}<Repeat size={12} weight="bold" class="shrink-0" />{/if}
								<span class="shrink-0">{event.lead}</span>
								<CalendarStar size={12} class="shrink-0" />
								<span class="truncate">{event.title}</span>
								{#if event.trail}<span class="shrink-0">{event.trail}</span>{/if}
								{#if event.when}<span class="-ml-1 shrink-0">)</span>{/if}
							</span>
						</span>
					{:else if due && !(timeOnly && !due.time)}
						<span class="due flex items-center gap-1" style={`color: var(--tone-${dueTone(due, clock.today)})`}>
							<CalendarBlank size={12} />
							{timeOnly && due.time ? formatTime(due.time) : formatDue(due, clock.today)}
						</span>
					{/if}
					{#if task.location}
						<span class="flex min-w-0 items-center gap-1">
							<MapPin size={12} class="shrink-0" /><span class="truncate">{formatLocation(task.location)}</span>
						</span>
					{/if}
					{#if task.recurrence}
						<span class="flex items-center text-[var(--tone-repeat)]" role="img" aria-label={repeatLabel(task.recurrence, due)}>
							<Repeat size={12} weight="bold" />
						</span>
					{/if}
					{#if progress}
						<SubtaskProgress {progress} />
					{/if}
					{#if task.reminders.length}
						<span class="flex items-center gap-1" aria-label={`${task.reminders.length} reminders`}>
							<Bell size={12} />{task.reminders.length}
						</span>
					{/if}
					{#if task.attachments.length}
						{@const files = task.attachments.filter((attachment) => !isImage(attachment)).length}
						<span class="flex items-center gap-1" role="img" aria-label={attachmentsLabel(task.attachments.length - files, files)}>
							{#if files}<Paperclip size={12} />{:else}<ImageSquare size={12} />{/if}{task.attachments.length}
						</span>
					{/if}
					{#if task.github.length}
						<span class="flex min-w-0 items-center gap-1" role="img" aria-label={`GitHub ${task.github.map(githubLabel).join(', ')}`}>
							<GithubLogo size={12} class="shrink-0" /><span class="truncate">{task.github.map((ref) => `#${ref.number}`).join(' ')}</span>
						</span>
					{/if}
					{#if commentBadge}
						{#if commentBadge.unread}
							<span
								class="flex items-center gap-1 font-semibold text-accent"
								data-comments="unread"
								aria-label={`${commentBadge.unread} unread of ${commentBadge.count} comments`}
								in:scale={motion({ start: 0.6, duration: 180, easing: cubicOut })}
							>
								<ChatCircle size={12} weight="fill" />{commentBadge.unread}
							</span>
						{:else}
							<span class="flex items-center gap-1" data-comments="read" aria-label={`${commentBadge.count} comments`}>
								<ChatCircle size={12} />{commentBadge.count}
							</span>
						{/if}
					{/if}
					{#if fromMemo}
						<span class="flex items-center" role="img" aria-label="From Notouroboros">
							<Waveform size={12} />
						</span>
					{/if}
					{#if other}
						<span class="flex min-w-0 items-center gap-1" aria-label={`Created by ${by?.name ?? 'someone else'}`}>
							by <PersonName person={by} class="text-ink" />
						</span>
					{/if}
					{#if parent}
						<span class="flex min-w-0 items-center gap-1" aria-label={`Subtask of ${parent.title}`}>
							<ArrowElbowDownRight size={12} class="shrink-0" /><span class="truncate">{parent.title}</span>
						</span>
					{/if}
					{#if showProject}
						<span class="project ml-auto flex shrink-0 items-center gap-1">
							{#if project}<ProjectGlyph {project} size={12} />{project.name}{#if section}{` / ${section.name}`}{/if}{:else}<Tray size={12} />Inbox{/if}
						</span>
					{/if}
				</div>
			{/if}
		</div>
	</div>
	{#if unsynced}
		<span
			class="shrink-0 pt-3 text-faint touch:pt-3.5"
			role="img"
			aria-label="Not synced yet"
			data-unsynced
			transition:scale={motion({ start: 0.6, duration: 180, easing: cubicOut })}
		>
			<CloudArrowUp size={14} />
		</span>
	{/if}
	{#if showAdded}
		<span class="shrink-0 pt-3 text-[12px] leading-5 text-faint touch:pt-3.5">{addedAgo(toDateKey(new Date(task.createdAt)), clock.today)}</span>
	{/if}
	{#if canReact || canPostpone || hasReactions || trailing}
		<div class="trailing flex shrink-0 items-start gap-0.5 self-stretch touch:gap-1">
			{#if canReact}
				<!-- Touch has no hover, so it reacts from the row's long-press menu instead. -->
				<div class="react relative mt-1.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100 touch:hidden">
					<button type="button" class="hit-area relative grid size-8 place-items-center rounded-full text-muted hover:bg-ink/5" aria-label={`React to ${task.title}`}>
						<Smiley size={16} />
					</button>
					<div class="picker absolute right-0 bottom-full z-30 pb-1">
						<div class="glass-strong rounded-full p-1">
							<ReactionPicker mine={myReaction} onpick={(emoji) => store.react(task.id, emoji)} />
						</div>
					</div>
				</div>
			{/if}
			{#if canPostpone}
				<div class="mt-1.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100 touch:opacity-100">
					<button
						type="button"
						class="hit-area relative grid size-8 place-items-center rounded-full text-muted hover:bg-ink/5"
						aria-label={`Postpone ${task.title}`}
						onclick={(event) => postponer.openBelow(task, event.currentTarget)}
					>
						<CalendarPlus size={16} />
					</button>
				</div>
			{/if}
			{#if hasReactions}
				<ReactionChips taskId={task.id} groups={reactionGroups!} {editable} />
			{/if}
			{@render trailing?.()}
		</div>
	{/if}
</div>

<style>
	/* A caller may pass a `trailing` snippet that renders nothing, and touch hides `.react`. */
	.trailing:not(:has(*)) {
		display: none;
	}

	@media (max-width: 767px), (pointer: coarse) {
		.trailing:not(:has(> :not(.react))) {
			display: none;
		}
	}

	/* On the last line: the meta sits at the right with the date last. Its own line: it starts at the left, date first. */
	.text:global([data-inline]) .meta {
		justify-content: flex-end;
	}

	.text:global([data-inline]) .due {
		order: 1;
	}

	.text:global([data-inline]) .project {
		margin-left: 0;
	}

	.picker {
		visibility: hidden;
		opacity: 0;
		translate: 0 4px;
		transition:
			opacity 140ms,
			translate 140ms,
			visibility 0s 140ms;
	}

	.react:hover .picker,
	.react:focus-within .picker {
		visibility: visible;
		opacity: 1;
		translate: 0 0;
		transition:
			opacity 140ms,
			translate 140ms;
	}

	.revealed {
		background: color-mix(in srgb, var(--color-accent) 12%, transparent);
	}
</style>
