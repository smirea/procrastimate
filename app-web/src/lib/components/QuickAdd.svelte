<script lang="ts">
	import { feedback } from '@stefan.inc/feedback-engine/svelte';
	import { fly, scale, slide } from 'svelte/transition';
	import { flip } from 'svelte/animate';
	import { cubicOut } from 'svelte/easing';
	import { tick, untrack } from 'svelte';
	import Bell from 'phosphor-svelte/lib/Bell';
	import CalendarBlank from 'phosphor-svelte/lib/CalendarBlank';
	import ListChecks from 'phosphor-svelte/lib/ListChecks';
	import X from 'phosphor-svelte/lib/X';
	import Microphone from 'phosphor-svelte/lib/Microphone';
	import Plus from 'phosphor-svelte/lib/Plus';
	import ArrowsOutSimple from 'phosphor-svelte/lib/ArrowsOutSimple';
	import Repeat from 'phosphor-svelte/lib/Repeat';
	import MapPin from 'phosphor-svelte/lib/MapPin';
	import CalendarStar from 'phosphor-svelte/lib/CalendarStar';
	import Paperclip from 'phosphor-svelte/lib/Paperclip';
	import TextT from 'phosphor-svelte/lib/TextT';
	import { unknownNames, type UnknownName } from 'shared/name-search.ts';
	import { DEFAULT_PRIORITY } from 'shared/task.ts';
	import Sheet from './Sheet.svelte';
	import SmartInput from './SmartInput.svelte';
	import SubtaskPlainText from './SubtaskPlainText.svelte';
	import DuePicker from './DuePicker.svelte';
	import PriorityPicker from './PriorityPicker.svelte';
	import ReminderPicker from './ReminderPicker.svelte';
	import ProjectPicker from './ProjectPicker.svelte';
	import LabelPicker from './LabelPicker.svelte';
	import RecurrencePicker from './RecurrencePicker.svelte';
	import QuickAddMenu from './QuickAddMenu.svelte';
	import { rowButtons } from 'shared/quick-add-buttons.ts';
	import { WEB_BUTTONS, type WebButton } from '../quick-add-buttons.ts';
	import { store } from '../store.svelte.ts';
	import { labelStyle } from '../label-colors.ts';
	import { labelIcon } from '../label-icon.ts';
	import { clock } from '../clock.svelte.ts';
	import { sheets } from '../sheets.svelte.ts';
	import { mobile, motion } from '../motion.ts';
	import { drawerDrag } from '../drawer-drag.ts';
	import { dueTone, formatDue, formatRecurrence, formatReminder } from 'shared/format.ts';
	import { formatEvent, formatLocation } from 'shared/triggers.ts';
	import { reusedDefaults, type ListDefaults } from 'shared/screens.ts';
	import { PRIORITIES } from '../priorities.ts';
	import { QuickAddDraft } from '../quick-add-draft.svelte.ts';
	import { parseSubtask, subtaskTask } from '../subtask-draft.ts';
	import { NAME_SOURCES } from '../names.ts';
	import AddedTask from './AddedTask.svelte';
	import { attachments, droppedFiles, isImageFile } from '../attachments/attachments.svelte.ts';
	import FileIcon from './FileIcon.svelte';
	import { reuseAdded } from '../screen.ts';

	let { defaults }: { defaults: ListDefaults } = $props();

	const draft = untrack(() => new QuickAddDraft(defaults));
	/** Buttons opened from the `+` menu stay in the row for this draft, so their picker has a chip to hang from. */
	let opened = $state<WebButton[]>([]);
	let picker = $state<WebButton | null>(null);
	let row = $state<HTMLDivElement>();
	let rowReady = false;
	let edges = $state({ start: false, end: false });
	let input: SmartInput;
	let field: HTMLDivElement | undefined;
	let subtaskInput = $state<SmartInput>();
	let subtaskList = $state<HTMLUListElement>();
	/** Each line keeps its text, so its own plain text toggle can re-read it after it is added. */
	let subtasks = $state<{ key: number; text: string; literal: boolean }[]>([]);
	let subtaskText = $state('');
	let subtaskLiteral = $state(false);
	let subtasksOpen = $state(false);
	let subtaskKey = 0;
	let listAt = $state<number | null>(null);
	/**
	 * Attachments wait here until the task exists, then attach through task details' offline upload path. Only an image
	 * gets a preview `url`; anything else shows its icon and name.
	 */
	let drafted = $state<{ key: number; file: File; url: string | null }[]>([]);
	let draftKey = 0;
	const draftedImages = $derived(drafted.filter((d) => d.url));
	const draftedFiles = $derived(drafted.filter((d) => !d.url).map((d) => d.file.name));
	let filePicker = $state<HTMLInputElement>();
	let cameraPicker = $state<HTMLInputElement>();

	const showMic = $derived(!draft.text);
	const subtaskParsed = $derived(parseSubtask(subtaskText, subtaskLiteral));
	const subtaskRows = $derived(
		subtasks.flatMap((subtask) => {
			// A row re-reads its line on every change, so a label created since could leave it no title; it keeps its text then.
			const task =
				subtaskTask(parseSubtask(subtask.text, subtask.literal), subtask.literal) ??
				subtaskTask(parseSubtask(subtask.text, true), true);
			return task ? [{ ...subtask, task }] : [];
		}),
	);
	const parsed = $derived(draft.parsed);
	const { due, recurrence, priority, projectId } = $derived(draft.merged);
	const picked = $derived(draft.picked);
	/** What each attribute holds. One with a value shows in the row even when it is not pinned. */
	const values = $derived<Partial<Record<WebButton, string>>>({
		...(due && { date: formatDue(due, clock.today) }),
		...(priority !== DEFAULT_PRIORITY && { priority: `P${priority}` }),
		...((picked.reminders.length || draft.reminderTokens.length) && {
			reminders: `${picked.reminders.length + draft.reminderTokens.length}`,
		}),
		...(recurrence && { repeat: formatRecurrence(recurrence, due) }),
		...(draft.labelIds.length && { labels: store.labelsOf({ labelIds: draft.labelIds }).map((l) => l.name).join(', ') }),
		...((subtasksOpen || subtasks.length) && { subtasks: subtasks.length ? `${subtasks.length}` : 'Open' }),
		...(drafted.length && { images: `${drafted.length}` }),
	});
	/** An event stands in for the date and the repeat, as in task details. */
	const buttons = $derived(
		(rowButtons(store.settings.quickAddButtons, [...opened, ...WEB_BUTTONS.filter((b) => values[b])], WEB_BUTTONS) as WebButton[]).filter(
			(b) => !picked.event || (b !== 'date' && b !== 'repeat'),
		),
	);
	/** Names to offer creating. The one the suggestion list is open on already offers it there. */
	const unknown = $derived(
		draft.literal ? [] : unknownNames(draft.text, parsed.tokens, store.projects, store.labels).filter((name) => name.start !== listAt),
	);

	function create(name: UnknownName) {
		NAME_SOURCES[name.sigil === '#' ? 'project' : 'label'].create(name.name);
		input.focus();
	}

	function pick(apply: () => void) {
		apply();
		input.focus();
	}

	/** Runs a `+` menu action: the checklist opens its field, and every other button opens its picker in the row. */
	async function run(button: WebButton) {
		if (button === 'subtasks') return openSubtasks();
		if (button === 'images') return filePicker?.click();
		if (!opened.includes(button)) opened.push(button);
		await tick();
		row?.querySelector(`[data-button="${button}"]`)?.scrollIntoView({ inline: 'nearest', block: 'nearest', behavior: 'smooth' });
		picker = button;
	}

	const pickerOpen = (button: WebButton) => ({
		get: () => picker === button,
		set: (open: boolean) => {
			if (open) picker = button;
			else if (picker === button) picker = null;
		},
	});
	const dueOpen = pickerOpen('date');
	const priorityOpen = pickerOpen('priority');
	const remindersOpen = pickerOpen('reminders');
	const repeatOpen = pickerOpen('repeat');
	const labelsOpen = pickerOpen('labels');

	/** A chip that appears after the row first draws, such as one the text just set, scrolls into view. */
	const intoView = (node: HTMLElement) => {
		if (rowReady) node.scrollIntoView({ inline: 'nearest', block: 'nearest', behavior: 'smooth' });
	};

	$effect(() => {
		void tick().then(() => (rowReady = true));
	});

	/** Fades whichever end of the row has more chips past it. */
	function measure() {
		if (!row) return;
		const { scrollLeft, scrollWidth, clientWidth } = row;
		edges = { start: scrollLeft > 1, end: scrollLeft + clientWidth < scrollWidth - 1 };
	}

	$effect(() => {
		if (!row) return;
		void buttons.length;
		void unknown.length;
		const observer = new ResizeObserver(measure);
		observer.observe(row);
		for (const child of row.children) observer.observe(child);
		return () => observer.disconnect();
	});

	function save(options?: { untitled: boolean }) {
		const next = draft.task({ ...options, images: draftedImages.length, files: draftedFiles });
		if (!next) return null;
		const task = store.addTask(next);
		if (!task) return null;
		const typing = subtaskTask(subtaskParsed, subtaskLiteral);
		for (const child of [...subtaskRows.map((s) => s.task), ...(typing ? [typing] : [])]) store.addTask(child, task.id);
		if (drafted.length) void attachments.attach(task.id, drafted.map((d) => d.file));
		reuseAdded(task);
		return task;
	}

	/** Where the title's text sits, which the saved task's card grows out of. */
	function typed() {
		const text = field?.querySelector('textarea, input, [contenteditable]') ?? field;
		if (!text) return null;
		return { rect: text.getBoundingClientRect(), size: parseFloat(getComputedStyle(text).fontSize) };
	}

	/**
	 * Quick add stays open for the next task, which starts where this one went. The saved task shows as a card by quick
	 * add rather than in the list behind it, which stays still.
	 */
	function submit() {
		const from = typed();
		const task = save();
		if (!task) return;
		sheets.added = { id: task.id, from };
		draft.restart(reusedDefaults(task, store.labels, draft.defaults.date));
		opened = [];
		picker = null;
		subtasks = [];
		subtaskText = '';
		subtaskLiteral = false;
		subtasksOpen = false;
		for (const { url } of drafted) if (url) URL.revokeObjectURL(url);
		drafted = [];
		input.focus();
	}

	/** The full editor is task details, so expanding saves the draft, even untitled, closes quick add, and opens it there. */
	function expand() {
		const from = typed();
		const task = save({ untitled: true });
		if (!task) return false;
		sheets.openTask(task.id);
		sheets.added = { id: task.id, from };
		return true;
	}

	function addFiles(files: File[]) {
		drafted.push(...files.map((file) => ({ key: draftKey++, file, url: isImageFile(file) ? URL.createObjectURL(file) : null })));
	}

	function removeDrafted(key: number) {
		const removed = drafted.find((d) => d.key === key);
		if (removed?.url) URL.revokeObjectURL(removed.url);
		drafted = drafted.filter((d) => d.key !== key);
		input.focus();
	}

	$effect(() => () => {
		for (const { url } of untrack(() => drafted)) if (url) URL.revokeObjectURL(url);
	});

	function onpaste(event: ClipboardEvent) {
		const files = droppedFiles(event.clipboardData);
		if (!files.length) return;
		event.preventDefault();
		addFiles(files);
	}

	function ondragover(event: DragEvent) {
		if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
	}

	function ondrop(event: DragEvent) {
		const files = droppedFiles(event.dataTransfer);
		if (!files.length) return;
		event.preventDefault();
		addFiles(files);
	}

	function pickedFiles(event: Event & { currentTarget: HTMLInputElement }) {
		addFiles([...(event.currentTarget.files ?? [])]);
		event.currentTarget.value = '';
		input.focus();
	}

	async function openSubtasks() {
		subtasksOpen = true;
		await tick();
		subtaskInput?.focus();
	}

	async function addSubtask() {
		if (!subtaskText.trim()) return submit();
		if (!subtaskTask(subtaskParsed)) return;
		subtasks.push({ key: subtaskKey++, text: subtaskText, literal: subtaskLiteral });
		subtaskText = '';
		subtaskLiteral = false;
		await tick();
		subtaskList?.scrollTo({ top: subtaskList.scrollHeight, behavior: 'smooth' });
	}

	function removeSubtask(key: number) {
		subtasks = subtasks.filter((s) => s.key !== key);
		if (!subtasks.length && !subtaskText) subtaskInput?.focus();
	}

	function onsubtaskkeydown(event: KeyboardEvent) {
		if (event.key === 'Enter') {
			event.preventDefault();
			void addSubtask();
		} else if (event.key === 'Escape') {
			event.preventDefault();
			sheets.close();
		} else if (event.key === 'Backspace' && !subtaskText && !subtasks.length) {
			event.preventDefault();
			subtasksOpen = false;
			input.focus();
		}
	}

	function onkeydown(event: KeyboardEvent) {
		if (event.key === 'Enter') {
			event.preventDefault();
			submit();
		} else if (event.key === 'Escape') {
			event.preventDefault();
			sheets.close();
		}
	}
</script>

{#snippet trigger(Icon: typeof MapPin, name: string, kind: string, clear: () => void)}
	<span class="chip shrink-0 pr-1" data-active="true" transition:scale={motion({ start: 0.9, duration: 160 })}>
		<Icon size={15} weight="fill" />
		{name}
		<button
			type="button"
			class="grid size-6 place-items-center rounded-full text-faint transition-colors hover:text-ink touch:-my-2.5 touch:size-11"
			aria-label={`Remove ${kind}`}
			onmousedown={(e) => e.preventDefault()}
			onclick={clear}
		>
			<X size={11} weight="bold" />
		</button>
	</span>
{/snippet}

<Sheet {@attach feedback()} label="Quick add" desktop="scale" {onpaste} {ondragover} {ondrop} class="flex-col md:top-[14vh] md:left-1/2 md:w-[min(640px,calc(100vw-2rem))] md:-translate-x-1/2 md:rounded-panel">
	{#if mobile.current}
		<div
			class="absolute inset-x-0 -top-3 z-10 grid h-11 cursor-grab touch-none place-items-center active:cursor-grabbing"
			data-quick-add-grabber
			aria-hidden="true"
			{@attach drawerDrag({ onexpand: expand, onclose: () => sheets.close(), ontap: expand })}
		>
			<span class="h-[5px] w-9 rounded-full bg-ink/25"></span>
		</div>
	{/if}
	{#if sheets.added}
		<div class={['absolute inset-x-0', mobile.current ? 'bottom-full mb-4' : 'top-full mt-3']}>
			<AddedTask added={sheets.added} placement={mobile.current ? 'above' : 'below'} />
		</div>
	{/if}
	<div class="px-4 pt-8 pb-2 md:pt-4">
		<div class="relative" bind:this={field}>
			<SmartInput
				bind:this={input}
				bind:value={draft.text}
				bind:listAt
				tokens={parsed.tokens}
				suggestNames={!draft.literal}
				{projectId}
				label="Task name"
				placeholder="Call mom tomorrow 5pm p1 remind me 30m before"
				autofocus
				enterkeyhint="send"
				reserve={showMic}
				lines={subtasksOpen || subtasks.length ? 4 : 12}
				class="text-[17px] font-medium"
				{onkeydown}
			/>
			{#if showMic}
				<button
					type="button"
					class="mic hit-area absolute top-1/2 right-0 grid size-9 -translate-y-1/2 place-items-center rounded-full bg-accent text-on-accent transition-transform active:scale-90"
					aria-label="Ramble"
					onmousedown={(e) => e.preventDefault()}
					onclick={() => sheets.openRamble(draft.defaults)}
					transition:scale={motion({ start: 0.6, duration: 160, easing: cubicOut })}
				>
					<Microphone size={16} weight="fill" />
				</button>
			{/if}
		</div>
	</div>
	{#if drafted.length}
		<ul class="flex gap-2 overflow-x-auto px-4 pt-1 pb-2" aria-label="Attachments to add" transition:slide={motion({ duration: 180, easing: cubicOut })}>
			{#each drafted as { key, file, url }, index (key)}
				<li
					class="relative shrink-0"
					animate:flip={motion({ duration: 200, easing: cubicOut })}
					in:scale={motion({ start: 0.85, duration: 200, easing: cubicOut })}
					out:scale={motion({ start: 0.85, duration: 160, easing: cubicOut })}
				>
					{#if url}
						<img src={url} alt={`Attachment ${index + 1} of ${drafted.length}`} class="size-14 rounded-xl object-cover ring-1 ring-ink/10" draggable="false" />
					{:else}
						<div
							class="flex h-14 max-w-40 items-center gap-1.5 rounded-xl bg-ink/5 pr-3 pl-2 ring-1 ring-ink/10"
							role="img"
							aria-label={`Attachment ${index + 1} of ${drafted.length}, ${file.name}`}
							data-tooltip={file.name}
						>
							<FileIcon name={file.name} type={file.type} size={22} />
							<span class="truncate text-[12.5px] font-medium">{file.name}</span>
						</div>
					{/if}
					<button
						type="button"
						class="hit-area absolute -top-1.5 -right-1.5 grid size-5 place-items-center rounded-full bg-ink text-surface shadow-sm"
						aria-label={`Remove attachment ${index + 1}`}
						onmousedown={(e) => e.preventDefault()}
						onclick={() => removeDrafted(key)}
					>
						<X size={10} weight="bold" />
					</button>
				</li>
			{/each}
		</ul>
	{/if}
	{#if subtasksOpen || subtasks.length}
		<div class="mx-4 mb-2 ml-5 border-l border-ink/10 pl-3" transition:slide={motion({ duration: 180, easing: cubicOut })}>
			<ul bind:this={subtaskList} class="max-h-48 overflow-y-auto" aria-label="Subtasks">
				{#each subtaskRows as { key, text, literal, task } (key)}
					<li
						class="flex items-center gap-2.5"
						animate:flip={motion({ duration: 200, easing: cubicOut })}
						in:fly={motion({ y: -6, duration: 180, easing: cubicOut })}
						out:slide={motion({ duration: 160, easing: cubicOut })}
					>
						<span class="size-4 shrink-0 rounded-full border-[1.5px]" style:border-color={PRIORITIES[task.priority ?? DEFAULT_PRIORITY].tone}></span>
						<div class="min-w-0 flex-1 py-1.5">
							<div class="text-[14px] leading-5 [overflow-wrap:anywhere]">{task.title}</div>
							{#if task.due || task.recurrence || task.labelIds.length}
								<div class="flex flex-wrap items-center gap-x-3 text-[12px] leading-4 text-muted">
									{#if task.due}
										<span class="flex items-center gap-1" style={`color: var(--tone-${dueTone(task.due, clock.today)})`}>
											<CalendarBlank size={12} />{formatDue(task.due, clock.today)}
										</span>
									{/if}
									{#if task.recurrence}
										<span class="flex items-center gap-1" style="color: var(--tone-repeat)"><Repeat size={12} />{formatRecurrence(task.recurrence, task.due)}</span>
									{/if}
									{#each store.labelsOf(task) as label (label.id)}
										{@const Icon = labelIcon(label)}
										<span class="flex items-center gap-1" style={labelStyle(label.color)}><Icon size={12} weight="fill" class="text-[var(--label-tone)]" />{label.name}</span>
									{/each}
								</div>
							{/if}
						</div>
						<SubtaskPlainText
							on={literal}
							disabled={literal && !subtaskTask(parseSubtask(text))}
							toggle={() => {
								const subtask = subtasks.find((s) => s.key === key);
								if (subtask) subtask.literal = !subtask.literal;
							}}
						/>
						<button
							type="button"
							class="grid size-8 shrink-0 place-items-center rounded-full text-faint transition-colors hover:text-ink touch:size-11"
							aria-label={`Remove ${task.title}`}
							onmousedown={(e) => e.preventDefault()}
							onclick={() => removeSubtask(key)}
						>
							<X size={13} weight="bold" />
						</button>
					</li>
				{/each}
			</ul>
			<div class="flex items-center gap-2.5">
				<span class="grid size-4 shrink-0 place-items-center text-accent"><Plus size={13} weight="bold" /></span>
				<SmartInput
					bind:this={subtaskInput}
					bind:value={subtaskText}
					tokens={subtaskParsed.tokens}
					label="Add subtask"
					placeholder="Add subtask"
					enterkeyhint="enter"
					suggestProjects={false}
					suggestNames={!subtaskLiteral}
					lines={3}
					class="-ml-1 min-w-0 flex-1 py-1.5 text-[14px]"
					onkeydown={onsubtaskkeydown}
					onblur={() => {
						if (!subtaskText && !subtasks.length) subtasksOpen = false;
					}}
				/>
				<SubtaskPlainText on={subtaskLiteral} toggle={() => (subtaskLiteral = !subtaskLiteral)} />
			</div>
		</div>
	{/if}
	<!-- Takes the room a drag up adds, so the chips and footer stay on the bottom edge while the sheet grows. -->
	<div class="flex-1"></div>
	<div class="flex items-center gap-1.5 px-4 pb-3">
		<div
			bind:this={row}
			class="chip-row -my-1 flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto py-1"
			style:--fade-start={edges.start ? '20px' : '0px'}
			style:--fade-end={edges.end ? '20px' : '0px'}
			onscroll={measure}
			role="group"
			aria-label="Task attributes"
		>
			<button
				type="button"
				class="chip shrink-0 data-[active=true]:bg-accent/15 data-[active=true]:text-accent"
				data-active={draft.literal}
				aria-pressed={draft.literal}
				aria-label="Plain text"
				data-tooltip="Plain text: keep dates, times, and tags in the title"
				onmousedown={(e) => e.preventDefault()}
				onclick={() => (draft.literal = !draft.literal)}
			>
				<TextT size={16} weight={draft.literal ? 'bold' : 'regular'} />
			</button>
			{#if draft.applied.location}
				{@render trigger(MapPin, formatLocation(draft.applied.location), 'place', () => draft.clearPlace())}
			{/if}
			{#if picked.event}
				{@render trigger(CalendarStar, formatEvent(picked.event), 'event', () => (picked.event = null))}
			{/if}
			{#each buttons as button (button)}
				<div class="flex shrink-0 items-center gap-1.5" data-button={button} animate:flip={motion({ duration: 200, easing: cubicOut })} {@attach intoView} transition:scale={motion({ start: 0.9, duration: 160 })}>
					{#if button === 'date'}
						<DuePicker {due} bind:open={dueOpen.get, dueOpen.set} onchange={(value) => pick(() => draft.pickDue(value))} />
					{:else if button === 'priority'}
						<PriorityPicker iconOnly {priority} bind:open={priorityOpen.get, priorityOpen.set} onchange={(value) => pick(() => draft.pickPriority(value))} />
					{:else if button === 'reminders'}
						<ReminderPicker {due} reminders={picked.reminders} bind:open={remindersOpen.get, remindersOpen.set} onchange={(value) => (picked.reminders = value)} />
						{#each draft.reminderTokens as token, i (token.text + token.start)}
							<span class="chip shrink-0" data-active="true" style="color: var(--tone-week)" {@attach intoView} transition:scale={motion({ start: 0.9, duration: 160 })}>
								<Bell size={15} weight="fill" />
								{formatReminder(parsed.reminders[i]!, clock.today)}
							</span>
						{/each}
					{:else if button === 'repeat'}
						<RecurrencePicker {recurrence} {due} bind:open={repeatOpen.get, repeatOpen.set} onchange={(next, start) => pick(() => draft.pickRecurrence(next, start))} />
					{:else if button === 'labels'}
						<LabelPicker labelIds={draft.labelIds} labels={store.dataOf(draft.home).labels} canCreate={draft.home === null} bind:open={labelsOpen.get, labelsOpen.set} onchange={(next) => pick(() => draft.pickLabels(next))} />
					{:else if button === 'subtasks'}
						<button
							type="button"
							class="chip"
							data-active={subtasksOpen || subtasks.length > 0}
							aria-label={subtasks.length ? `Add subtask, ${subtasks.length} added` : 'Add subtask'}
							onmousedown={(e) => e.preventDefault()}
							onclick={openSubtasks}
						>
							<ListChecks size={16} weight={subtasks.length ? 'bold' : 'regular'} />
							{#if subtasks.length}<span class="tabular-nums">{subtasks.length}</span>{/if}
						</button>
					{:else if button === 'images'}
						<button
							type="button"
							class="chip"
							data-active={drafted.length > 0}
							aria-label={drafted.length ? `Add attachment, ${drafted.length} added` : 'Add attachment'}
							data-tooltip="Add images or files, or paste or drop them here"
							onmousedown={(e) => e.preventDefault()}
							onclick={() => filePicker?.click()}
						>
							<Paperclip size={16} weight={drafted.length ? 'bold' : 'regular'} />
							{#if drafted.length}<span class="tabular-nums">{drafted.length}</span>{/if}
						</button>
					{/if}
				</div>
			{/each}
			{#each unknown as name (name.sigil + name.name.toLowerCase())}
				<button
					type="button"
					class="chip shrink-0 text-accent"
					{@attach intoView}
					transition:scale={motion({ start: 0.9, duration: 160 })}
					onmousedown={(e) => e.preventDefault()}
					onclick={() => create(name)}
				>
					<Plus size={15} weight="bold" />
					Create {name.sigil}{name.name}
				</button>
			{/each}
		</div>
		<QuickAddMenu {values} onrun={run} oncamera={() => cameraPicker?.click()} />
	</div>
	<div class="flex items-center justify-between gap-2 border-t border-ink/5 px-3 py-2.5">
		<ProjectPicker {projectId} sectionId={draft.landing.sectionId} missing={draft.landing.missing} projects={draft.projects} sections={draft.sections} onchange={(place) => pick(() => draft.pickPlace(place.projectId, place.sectionId))} />
		<div class="flex items-center gap-1.5">
			<button
				type="button"
				class="icon-btn hit-area"
				aria-label="Open in task details"
				onmousedown={(e) => e.preventDefault()}
				onclick={expand}
			>
				<ArrowsOutSimple size={16} weight="bold" />
			</button>
			<button type="button" class="btn btn-quiet" onclick={() => sheets.close()}>Cancel</button>
			<button type="button" class="btn btn-primary whitespace-nowrap" disabled={(!parsed.title && !drafted.length) || draft.landing.missing} onmousedown={(e) => e.preventDefault()} onclick={submit}>Add task</button>
		</div>
	</div>
	<input bind:this={filePicker} type="file" multiple class="hidden" aria-hidden="true" tabindex="-1" onchange={pickedFiles} />
	<input bind:this={cameraPicker} type="file" accept="image/*" capture="environment" class="hidden" aria-hidden="true" tabindex="-1" onchange={pickedFiles} />
</Sheet>

<style>
	.chip-row {
		scrollbar-width: none;
		overscroll-behavior-x: contain;
		mask-image: linear-gradient(
			to right,
			transparent,
			#000 var(--fade-start),
			#000 calc(100% - var(--fade-end)),
			transparent
		);
	}

	.mic {
		box-shadow:
			inset 0 1px 0 0 rgb(255 255 255 / 0.3),
			0 6px 16px -6px color-mix(in srgb, var(--color-accent) 60%, transparent);
	}
</style>
