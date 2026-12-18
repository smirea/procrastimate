<script lang="ts">
	import { feedback } from '@stefan.inc/feedback-engine/svelte';
	import { onMount } from 'svelte';
	import { fly, slide } from 'svelte/transition';
	import { cubicOut } from 'svelte/easing';
	import ArrowSquareOut from 'phosphor-svelte/lib/ArrowSquareOut';
	import ArrowSquareIn from 'phosphor-svelte/lib/ArrowSquareIn';
	import Desktop from 'phosphor-svelte/lib/Desktop';
	import Moon from 'phosphor-svelte/lib/Moon';
	import Sun from 'phosphor-svelte/lib/Sun';
	import Trash from 'phosphor-svelte/lib/Trash';
	import Warning from 'phosphor-svelte/lib/Warning';
	import { DICTATION_CHOICES } from 'shared/dictation.ts';
	import type { ImportSummary } from 'shared/todoist.ts';
	import AccentPicker from './AccentPicker.svelte';
	import AiAccounts from './AiAccounts.svelte';
	import CurrentPrioritySettings from './CurrentPrioritySettings.svelte';
	import PersonalToken from './PersonalToken.svelte';
	import QuickAddButtonSettings from './QuickAddButtonSettings.svelte';
	import Segmented from './Segmented.svelte';
	import { api } from '../api.ts';
	import { motion } from '../motion.ts';
	import { push } from '../push.svelte.ts';
	import { reportError } from '../sentry.ts';
	import { session } from '../session.svelte.ts';
	import { store } from '../store.svelte.ts';
	import { theme, themeChoices } from '../theme.svelte.ts';
	import { toasts } from '../toasts.svelte.ts';
	import { readBackupZip } from '../todoist-import.ts';

	type Status =
		| { kind: 'idle' }
		| { kind: 'reading' }
		| { kind: 'done'; summary: ImportSummary }
		| { kind: 'failed'; message: string };

	let status = $state<Status>({ kind: 'idle' });
	let confirmingDelete = $state(false);
	let registration = $state<boolean | null>(null);
	let savingRegistration = $state(false);
	let input: HTMLInputElement;

	const notificationLine = $derived(
		push.line === 'needs-permission' ? 'Notifications need permission' : `Notifications: ${push.line === 'on' ? 'On' : 'Off'}`,
	);

	onMount(async () => {
		void session.refreshProfile();
		const result = await api.auth.registration().catch(() => null);
		if (result?.allowed) registration = result.open;
	});

	async function toggleRegistration() {
		if (registration === null || savingRegistration) return;
		const previous = registration;
		const next = !previous;
		registration = next;
		savingRegistration = true;
		try {
			const updated = await api.auth.setRegistration({ open: next });
			registration = updated.open;
		} catch {
			registration = previous;
			toasts.show('Could not update signups');
		} finally {
			savingRegistration = false;
		}
	}

	function deleteAll() {
		store.deleteAll();
		confirmingDelete = false;
	}

	const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

	function signOut() {
		void push.forget();
		void session.signOut();
	}

	async function onchange() {
		const file = input.files?.[0];
		input.value = '';
		if (!file) return;
		status = { kind: 'reading' };
		let backup;
		try {
			backup = await readBackupZip(file, new Date());
		} catch {
			status = { kind: 'failed', message: 'This is not a Todoist backup zip.' };
			return;
		}
		if (backup.projects.length === 0) {
			status = { kind: 'failed', message: 'No Todoist projects in this file.' };
			return;
		}
		try {
			status = { kind: 'done', summary: store.importBackup(backup) };
		} catch (error) {
			reportError(error);
			status = { kind: 'failed', message: 'Could not import this backup.' };
		}
	}
</script>

<div {@attach feedback()} class="flex flex-col gap-4 p-1.5 md:w-76">
	{#if session.profile?.editUrl}
		{@const profile = session.profile}
		<a class="menu-item -mx-1.5 h-auto min-h-12 gap-3 py-1" href={profile.editUrl} target="_blank" rel="noopener noreferrer"
			{@attach feedback('AccountProfile')}>
			{#if profile.picture}
				<img class="size-9 shrink-0 rounded-full" src={profile.picture} alt="" />
			{:else}
				<span class="grid size-9 shrink-0 place-items-center rounded-full bg-accent/10 font-semibold text-accent" aria-hidden="true">{Array.from(profile.name)[0]?.toUpperCase()}</span>
			{/if}
			<span class="flex min-w-0 grow flex-col">
				<span class="truncate font-medium">{profile.name}</span>
				<span class="text-xs text-muted">Edit profile on Auth</span>
			</span>
			<ArrowSquareOut size={16} />
		</a>
	{/if}
	<section class="flex flex-col gap-2">
		<h3 class="heading">Theme</h3>
		<Segmented
			label="Theme"
			choices={themeChoices}
			value={theme.choice}
			options={{ system: { label: 'System', icon: Desktop }, light: { label: 'Light', icon: Sun }, dark: { label: 'Dark', icon: Moon } }}
			onchange={(choice) => theme.choose(choice)}
		/>
	</section>

	<section class="flex flex-col gap-2">
		<h3 class="heading">Theme color</h3>
		<AccentPicker />
	</section>

	<section class="flex flex-col gap-2">
		<h3 class="heading">Dictation</h3>
		<Segmented
			label="Dictation"
			choices={DICTATION_CHOICES}
			value={store.settings.dictation}
			options={{ native: { label: 'Native' }, elevenlabs: { label: 'ElevenLabs' }, gemini: { label: 'Gemini Live' } }}
			onchange={(dictation) => store.setSettings({ dictation })}
		/>
	</section>

	{#if push.line === 'needs-permission'}
		<button type="button" class="menu-item -mx-1.5 -my-1.5 w-auto touch:h-11 touch:text-[15px]" onclick={() => push.request()}>
			{notificationLine}
		</button>
	{:else}
		<p class="px-1.5 text-[13px] text-ink">{notificationLine}</p>
	{/if}

	<section class="flex flex-col gap-2">
		<h3 class="heading">Quick add buttons</h3>
		<QuickAddButtonSettings />
	</section>

	<section class="flex flex-col gap-2">
		<h3 class="heading">Current priorities</h3>
		<CurrentPrioritySettings />
	</section>

	<PersonalToken />

	<AiAccounts />

	<section class="flex flex-col gap-1.5">
		<h3 class="heading">Data</h3>
		<button type="button" class="menu-item -mx-1.5 w-auto touch:h-11 touch:text-[15px]" disabled={status.kind === 'reading'} onclick={() => input.click()}>
			<ArrowSquareIn size={18} class="text-muted" />
			Import from Todoist
		</button>
		<input bind:this={input} type="file" accept=".zip,application/zip" class="sr-only" tabindex="-1" aria-label="Todoist backup file" {onchange} />

		{#if status.kind === 'reading'}
			<p role="status" class="px-1.5 text-[13px] text-muted" in:fly={motion({ y: 6, duration: 220, easing: cubicOut })}>Importing…</p>
		{:else if status.kind === 'done'}
			{@const { summary } = status}
			{#key summary}
				<div role="status" aria-label="Import summary" class="flex flex-col gap-2" in:fly={motion({ y: 6, duration: 220, easing: cubicOut })}>
					<div class="grid grid-cols-3 gap-1.5">
						{#each [plural(summary.projects, 'project'), plural(summary.tasks, 'task'), `${summary.skipped} skipped`] as stat (stat)}
							{@const [count, ...words] = stat.split(' ')}
							<p class="stat"><span class="text-[17px] font-semibold text-ink">{count}</span> <span>{words.join(' ')}</span></p>
						{/each}
					</div>
					{#if summary.sections || summary.labels}
						{@const added = [summary.sections && plural(summary.sections, 'section'), summary.labels && plural(summary.labels, 'label')]}
						<p class="text-[12px] text-muted">{added.filter(Boolean).join(' and ')} added</p>
					{/if}
					{#if summary.warnings.length}
						<div class="flex flex-col gap-1" transition:slide={motion({ duration: 200, easing: cubicOut })}>
							<p class="flex items-center gap-1.5 text-[12px] font-medium text-muted">
								<Warning size={14} />
								{plural(summary.warnings.length, 'warning')}
							</p>
							<ul class="max-h-36 space-y-1 overflow-y-auto overscroll-contain text-[12px] text-muted" aria-label="Import warnings">
								{#each summary.warnings as warning, i (i)}
									<li class="rounded-lg bg-ink/4 px-2 py-1">{warning}</li>
								{/each}
							</ul>
						</div>
					{/if}
				</div>
			{/key}
		{:else if status.kind === 'failed'}
			<p role="alert" class="text-[13px] text-[var(--tone-overdue)]" in:fly={motion({ y: 6, duration: 220, easing: cubicOut })}>{status.message}</p>
		{/if}

		{#if confirmingDelete}
			<p class="px-1.5 text-[13px] text-ink">Delete every task, project, and label on this device and the server?</p>
			<div class="flex gap-2">
				<button type="button" class="btn press bg-[var(--tone-overdue)] text-on-accent" onclick={deleteAll}>Delete all data</button>
				<button type="button" class="btn press" onclick={() => (confirmingDelete = false)}>Cancel</button>
			</div>
		{:else}
			<button type="button" class="menu-item -mx-1.5 w-auto text-[var(--tone-overdue)] touch:h-11 touch:text-[15px]" onclick={() => (confirmingDelete = true)}>
				<Trash size={18} />
				Delete all data
			</button>
		{/if}
	</section>

	<div class="-mt-2.5 flex flex-col gap-0.5 border-t border-ink/[0.07] pt-1.5">
		{#if registration !== null}
			<button
				type="button"
				role="switch"
				aria-checked={registration}
				disabled={savingRegistration}
				class="menu-item -mx-1.5 w-auto justify-between touch:h-11 touch:text-[15px]"
				onclick={toggleRegistration}
			>
				<span>Enable signups</span>
				<span class="switch" data-checked={registration ? 'true' : undefined} aria-hidden="true">
					<span class="switch-thumb"></span>
				</span>
			</button>
		{/if}

		<button type="button" class="menu-item -mx-1.5 w-auto touch:h-11 touch:text-[15px]" onclick={signOut}>
			Sign out
		</button>
	</div>

	<p class="-mt-1 px-1.5 text-center text-[12px] text-faint tabular-nums">Version {__APP_VERSION__}</p>
</div>

<style>
	.heading {
		font-size: 0.75rem;
		font-weight: 500;
		letter-spacing: 0.025em;
		text-transform: uppercase;
		color: var(--color-faint);
	}

	.stat {
		display: flex;
		flex-direction: column;
		align-items: center;
		padding: 0.375rem 0.25rem;
		border-radius: 0.625rem;
		background: color-mix(in srgb, var(--color-ink) 5%, transparent);
		font-size: 0.75rem;
		color: var(--color-muted);
	}

	.switch {
		display: inline-flex;
		align-items: center;
		width: 2.25rem;
		height: 1.3125rem;
		padding: 0.125rem;
		border-radius: 9999px;
		background: color-mix(in srgb, var(--color-ink) 18%, transparent);
		transition: background 180ms var(--ease-spring);
	}

	.switch[data-checked] {
		background: var(--color-accent);
	}

	.switch-thumb {
		width: 1.0625rem;
		height: 1.0625rem;
		border-radius: 9999px;
		background: #fff;
		box-shadow: 0 1px 2px rgb(0 0 0 / 0.2);
		transition:
			transform 200ms var(--ease-spring),
			background 180ms var(--ease-spring);
	}

	.switch[data-checked] .switch-thumb {
		background: var(--color-on-accent);
		transform: translateX(0.9375rem);
	}

	@media (prefers-reduced-motion: reduce) {
		.switch,
		.switch-thumb {
			transition: none;
		}
	}
</style>
