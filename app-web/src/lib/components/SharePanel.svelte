<script lang="ts">
	import { onMount } from 'svelte';
	import { fade, fly, slide } from 'svelte/transition';
	import { flip } from 'svelte/animate';
	import { cubicOut } from 'svelte/easing';
	import X from 'phosphor-svelte/lib/X';
	import Check from 'phosphor-svelte/lib/Check';
	import LinkSimple from 'phosphor-svelte/lib/LinkSimple';
	import UserPlus from 'phosphor-svelte/lib/UserPlus';
	import CaretDown from 'phosphor-svelte/lib/CaretDown';
	import {
		accessSummary,
		shareSuggestions,
		type Person,
		type PersonAccess,
		type ShareTarget,
		type ShareView,
	} from 'shared/sharing.ts';
	import type { Role } from 'shared/values.ts';
	import PersonName from './PersonName.svelte';
	import Popover from './Popover.svelte';
	import Segmented from './Segmented.svelte';
	import SectionScope from './SectionScope.svelte';
	import { api } from '../api.ts';
	import { OptimisticList, type Row } from '../optimistic.svelte.ts';
	import { session } from '../session.svelte.ts';
	import { store } from '../store.svelte.ts';
	import { settled } from '../sync.svelte.ts';
	import { sheets } from '../sheets.svelte.ts';
	import { motion } from '../motion.ts';

	let { target, name }: { target: ShareTarget; name: string } = $props();

	const SEARCH_DELAY = 200;

	const links = new OptimisticList<ShareView>((share) => share.id);
	const granted = new OptimisticList<PersonAccess>((access) => access.grantee.id);
	let loaded = $state(false);
	let error = $state('');
	let copied = $state(false);
	let query = $state('');
	let role = $state<Role>('edit');
	let scope = $state<string[] | null>(null);
	let found = $state<{ q: string; people: Person[] } | null>(null);

	const ROLES = ['edit', 'view'] as const;
	const ROLE_OPTIONS = { edit: { label: 'Can edit' }, view: { label: 'Can view' } };

	/** A project shared by some of its sections offers them; any other target is shared whole. */
	const sections = $derived(target.kind === 'project' ? store.sectionsOf(target.id) : []);
	const link = $derived(links.rows[0]);
	const people = $derived(granted.rows);
	const suggestions = $derived(
		shareSuggestions({
			q: query.trim(),
			me: session.userId,
			known: store.people,
			found,
			granted: people.map((row) => row.value.grantee.id),
		}),
	);
	const searching = $derived(found?.q !== query.trim());

	onMount(async () => {
		const shared = await api.shares.target({ query: target }).catch(() => null);
		loaded = true;
		if (!shared) {
			error = 'Sharing needs a connection';
			return;
		}
		links.load(shared.link ? [shared.link] : []);
		granted.load(shared.people);
		store.rememberPeople(shared.people.map((access) => access.grantee));
	});

	/** An empty query lists everyone, asked at once so the sheet opens with them. An answer for an older query is dropped. */
	$effect(() => {
		const q = query.trim();
		let stale = false;
		const timer = setTimeout(
			async () => {
				const result = await api.people.search({ query: { q } }).catch(() => null);
				if (stale) return;
				if (result) store.rememberPeople(result.people);
				found = { q, people: result?.people ?? [] };
			},
			q ? SEARCH_DELAY : 0,
		);
		return () => {
			stale = true;
			clearTimeout(timer);
		};
	});

	/** The server shares only what it holds, so a project or section made a moment ago has to arrive before its share. */
	async function createLink() {
		await settled();
		return api.shares.create({ target, audience: { kind: 'link' } });
	}

	async function grant(access: PersonAccess) {
		await settled();
		return api.shares.grant({ target, userId: access.grantee.id, role: access.role, sectionIds: access.sectionIds });
	}

	/**
	 * Safari only writes the clipboard inside the tap, so a link the server has not made yet goes in as a promise.
	 * Browsers without promised clipboard items write it once it arrives.
	 */
	async function writeClipboard(url: Promise<string | null>) {
		if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
			const text = url.then((value) => {
				if (value === null) throw new Error('No link');
				return new Blob([value], { type: 'text/plain' });
			});
			// The browser may refuse the write before the link settles, and then nothing else observes this promise.
			text.catch(() => undefined);
			await navigator.clipboard.write([new ClipboardItem({ 'text/plain': text })]).catch(() => undefined);
		} else {
			const value = await url;
			if (value !== null) await navigator.clipboard?.writeText(value).catch(() => undefined);
		}
		return (await url) !== null;
	}

	async function copyLink() {
		const placeholder: ShareView = { id: '', target, grantee: null, role: 'view', createdAt: Date.now(), url: null };
		const row = link ?? links.add(placeholder, createLink, 'Could not create the link');
		const url = row.saved.then((share) => (links.rows.some((r) => r.key === row.key) ? (share?.url ?? null) : null));
		if (!(await writeClipboard(url))) return;
		copied = true;
		setTimeout(() => (copied = false), 1600);
	}

	/** A grantee comes without an email; the people the search returned carry theirs. */
	const emailOf = (person: Person) => person.email ?? store.people.find((known) => known.id === person.id)?.email;

	function add(person: Person) {
		query = '';
		store.rememberPeople([person]);
		const access = { grantee: person, role, sectionIds: scope };
		granted.add(access, () => grant(access), `Could not share with ${person.name}`);
	}

	function change(row: Row<PersonAccess>, next: Partial<PersonAccess>) {
		void granted.update(row, { ...row.value, ...next }, grant, `Could not change ${row.value.grantee.name}’s access`);
	}

	function remove(row: Row<PersonAccess>) {
		void granted.remove(
			row,
			(access) => api.shares.revoke({ query: { ...target, userId: access.grantee.id } }),
			'Could not stop sharing',
		);
	}

	function stopLink(row: Row<ShareView>) {
		void links.remove(row, (share) => api.shares.delete({ query: { id: share.id } }), 'Could not stop sharing');
	}

	function onkeydown(event: KeyboardEvent) {
		if (event.key === 'Enter' && suggestions[0]) {
			event.preventDefault();
			add(suggestions[0]);
		} else if (event.key === 'Escape') {
			event.preventDefault();
			if (query) query = '';
			else sheets.close();
		}
	}
</script>

<header class="flex items-center justify-between gap-2 pl-1.5">
	<div class="min-w-0">
		<h2 class="text-[17px] font-semibold">Share</h2>
		<p class="truncate text-[13px] text-muted">{name}</p>
	</div>
	<button type="button" class="icon-btn" aria-label="Close share" onclick={() => sheets.close()}>
		<X size={18} weight="bold" />
	</button>
</header>

<button type="button" class="btn btn-primary press w-full touch:h-11" disabled={!loaded} onclick={copyLink}>
	{#if copied}
		<span class="flex items-center gap-1.5" in:fly={motion({ y: 4, duration: 160 })}><Check size={15} weight="bold" />Link copied</span>
	{:else}
		<span class="flex items-center gap-1.5"><LinkSimple size={15} weight="bold" />Copy link</span>
	{/if}
</button>

<section class="flex flex-col gap-1.5" aria-label="Add people">
	<div class="flex items-center gap-1.5">
		<input
			class="field min-w-0 flex-1 touch:h-11 touch:text-base"
			enterkeyhint="done"
			aria-label="Email or name"
			placeholder="Add by email or name"
			autocomplete="off"
			autocapitalize="off"
			spellcheck="false"
			bind:value={query}
			{onkeydown}
		/>
		<div class="role flex shrink-0 rounded-full p-0.5" role="radiogroup" aria-label="Access">
			{#each [['edit', 'Can edit'], ['view', 'Can view']] as const as [value, text] (value)}
				<button type="button" role="radio" aria-checked={role === value} class="role-option" onclick={() => (role = value)}>{text}</button>
			{/each}
		</div>
	</div>
	{#if sections.length}
		<SectionScope {sections} value={scope} onchange={(next) => (scope = next)} />
	{/if}
	{#if query.trim() || suggestions.length}
		<ul class="flex max-h-60 flex-col overflow-y-auto" aria-label="People found" transition:slide={motion({ duration: 160, easing: cubicOut })}>
			{#each suggestions as person (person.id)}
				<li>
					<button type="button" class="menu-item h-auto min-h-8 py-1.5 touch:min-h-11" onclick={() => add(person)}>
						<UserPlus size={15} class="shrink-0 text-muted" />
						<span class="flex min-w-0 flex-1 flex-col items-start leading-tight">
							<PersonName {person} class="max-w-full" />
							{#if emailOf(person)}<span class="max-w-full truncate text-[12px] text-faint">{emailOf(person)}</span>{/if}
						</span>
						<span class="text-[12px] text-faint">Add</span>
					</button>
				</li>
			{:else}
				<li class="px-2 py-1.5 text-[13px] text-muted">{searching ? 'Looking…' : 'No one by that name or email uses ProcrastiMate yet.'}</li>
			{/each}
		</ul>
	{/if}
</section>

{#if people.length || link}
	<section class="flex flex-col gap-1" aria-label="People with access" transition:slide={motion({ duration: 180, easing: cubicOut })}>
		<h3 class="heading px-1.5">Who has access</h3>
		<ul class="flex flex-col">
			{#each people as row (row.key)}
				{@const access = row.value}
				<li class="flex items-center gap-2 rounded-xl px-1.5 py-1" animate:flip={motion({ duration: 200 })} transition:slide={motion({ duration: 180, easing: cubicOut })}>
					<span class="flex min-w-0 flex-1 flex-col">
						<PersonName person={access.grantee} class="text-[14px]" />
						{#if emailOf(access.grantee)}<span class="truncate text-[12px] text-faint">{emailOf(access.grantee)}</span>{/if}
					</span>
					<div class="flex max-w-[55%] shrink-0 justify-end">
					<Popover label={`${access.grantee.name}’s access`} align="end">
						{#snippet trigger({ open, toggle })}
							<button
								type="button"
								class="press flex max-w-full items-center gap-1 rounded-md text-[12px] text-faint hover:text-ink touch:min-h-11"
								aria-haspopup="dialog"
								aria-expanded={open}
								aria-label={`${access.grantee.name}: ${accessSummary(access, sections)}`}
								onclick={toggle}
							>
								<span class="truncate">{accessSummary(access, sections)}</span>
								<CaretDown size={11} class="shrink-0" />
							</button>
						{/snippet}
						{#snippet children()}
							<div class="flex w-72 max-w-[calc(100vw-2rem)] flex-col gap-2 p-1.5">
								<Segmented label="Access" choices={ROLES} value={access.role} options={ROLE_OPTIONS} onchange={(next) => change(row, { role: next })} />
								{#if sections.length}
									<SectionScope {sections} value={access.sectionIds} onchange={(next) => change(row, { sectionIds: next })} />
								{/if}
							</div>
						{/snippet}
					</Popover>
					</div>
					<button type="button" class="icon-btn size-8 touch:size-11" aria-label={`Remove ${access.grantee.name}`} onclick={() => remove(row)}>
						<X size={14} />
					</button>
				</li>
			{/each}
			{#if link}
				<li class="flex items-center gap-2 rounded-xl px-1.5 py-1" transition:slide={motion({ duration: 180, easing: cubicOut })}>
					<LinkSimple size={15} class="shrink-0 text-muted" />
					<span class="min-w-0 flex-1">
						<span class="block text-[14px]">Anyone with the link</span>
						{#if link.value.url}
							<span class="block truncate text-[12px] text-faint" aria-label="Link" in:fade={motion({ duration: 140 })}>{link.value.url}</span>
						{:else}
							<span class="pending-value mt-1 h-3 w-40" role="status" aria-label="Making the link"></span>
						{/if}
					</span>
					<button type="button" class="btn btn-quiet h-8 px-3 text-[12px] touch:h-11" onclick={() => stopLink(link)}>Stop sharing</button>
				</li>
			{/if}
		</ul>
	</section>
{/if}

{#if error}
	<p role="alert" class="px-1.5 text-[13px] text-[var(--tone-overdue)]" in:fly={motion({ y: 4, duration: 160 })}>{error}</p>
{/if}

<style>
	.heading {
		font-size: 0.75rem;
		font-weight: 500;
		letter-spacing: 0.025em;
		text-transform: uppercase;
		color: var(--color-faint);
	}

	.role {
		background: color-mix(in srgb, var(--color-ink) 6%, transparent);
	}

	.role-option {
		height: 2rem;
		padding: 0 0.625rem;
		border-radius: 9999px;
		font-size: 0.75rem;
		color: var(--color-muted);
		transition:
			background 160ms var(--ease-spring),
			color 160ms var(--ease-spring);
	}

	.role-option[aria-checked='true'] {
		background: var(--color-surface);
		color: var(--color-ink);
		box-shadow: 0 1px 3px color-mix(in srgb, var(--glass-shadow) 50%, transparent);
	}

	@media (max-width: 767px), (pointer: coarse) {
		.role-option {
			height: 2.75rem;
		}
	}
</style>
