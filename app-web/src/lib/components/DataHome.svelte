<script lang="ts">
	import { feedback } from '@stefan.inc/feedback-engine/svelte';
	import { slide } from 'svelte/transition';
	import { cubicOut } from 'svelte/easing';
	import ArrowsClockwise from 'phosphor-svelte/lib/ArrowsClockwise';
	import CloudArrowUp from 'phosphor-svelte/lib/CloudArrowUp';
	import DownloadSimple from 'phosphor-svelte/lib/DownloadSimple';
	import SignOut from 'phosphor-svelte/lib/SignOut';
	import Trash from 'phosphor-svelte/lib/Trash';
	import UsersThree from 'phosphor-svelte/lib/UsersThree';
	import NodePrompt from './NodePrompt.svelte';
	import OwnNodeForm from './OwnNodeForm.svelte';
	import { home } from '../home.svelte.ts';
	import { motion } from '../motion.ts';
	import { toasts } from '../toasts.svelte.ts';

	/** Where the user's tasks live, the way to move them, and whose shared spaces this account follows. */
	type Open = 'none' | 'move' | 'update' | 'back' | 'forget' | { leave: string };
	let open = $state<Open>('none');
	let working = $state(false);

	const current = $derived(home.sources?.home ?? null);
	const address = $derived(current?.url ? new URL(current.url).host : '');
	const reveal = (node: Element) => slide(node, motion({ duration: 200, easing: cubicOut }));

	function toggle(next: Open) {
		home.error = '';
		open = open === next ? 'none' : next;
	}

	async function run(action: () => Promise<boolean>, done: string, failed: string) {
		if (working) return;
		working = true;
		const ok = await action();
		working = false;
		if (ok) open = 'none';
		toasts.show(ok ? done : home.error || failed);
	}

	const moveBack = () =>
		run(() => home.choose({ kind: 'hosted', url: null }), 'Your tasks moved back', 'Could not move your tasks');
</script>

{#if current}
	<section {@attach feedback()} class="flex flex-col gap-1.5" aria-label="Your data">
		<h3 class="heading">Your data</h3>

		{#if current.kind === 'hosted'}
			<p class="note"><UsersThree size={16} class="mt-px shrink-0 text-muted" /><span>Your tasks live with ProcrastiMate, on Stefan’s Cloudflare.</span></p>
			<button type="button" class="menu-item -mx-1.5 w-auto touch:h-11 touch:text-[15px]" aria-expanded={open === 'move'} onclick={() => toggle('move')}>
				<CloudArrowUp size={18} class="text-muted" />
				Move to your own Cloudflare
			</button>
			{#if open === 'move'}
				<div class="panel" transition:reveal>
					<p class="text-[13px] text-muted">Free on Cloudflare, and only you can read it. Paste this into your AI agent, then give its address here. Everything you have moves over.</p>
					<NodePrompt kind="setup" label="Copy the setup prompt" />
					<OwnNodeForm action="Move my tasks there" ondone={() => ((open = 'none'), toasts.show('Your tasks moved to your node'))} />
				</div>
			{/if}
		{:else}
			<p class="note"><CloudArrowUp size={16} class="mt-px shrink-0 text-muted" /><span>Your tasks live on your own Cloudflare, at <span class="break-all text-ink">{address}</span>.</span></p>

			{#if home.behind}
				<div class="panel" role="status" transition:reveal>
					<p class="flex items-center gap-1.5 text-[13px] font-medium text-ink"><ArrowsClockwise size={15} class="text-accent" />Your node needs an update</p>
					<p class="text-[13px] text-muted">This app is newer than your node, so some changes will not save until it catches up. Paste this into your AI agent. It takes a minute and nothing is lost.</p>
					<NodePrompt kind="update" label="Copy the update prompt" />
				</div>
			{:else}
				<button type="button" class="menu-item -mx-1.5 w-auto touch:h-11 touch:text-[15px]" aria-expanded={open === 'update'} onclick={() => toggle('update')}>
					<ArrowsClockwise size={18} class="text-muted" />
					Update your node
				</button>
				{#if open === 'update'}
					<div class="panel" transition:reveal>
						<p class="text-[13px] text-muted">Your node has everything this app needs. To take the newest fixes anyway, paste this into your AI agent.</p>
						<NodePrompt kind="update" label="Copy the update prompt" />
					</div>
				{/if}
			{/if}

			<button type="button" class="menu-item -mx-1.5 w-auto touch:h-11 touch:text-[15px]" aria-expanded={open === 'back'} onclick={() => toggle('back')}>
				<UsersThree size={18} class="text-muted" />
				Move back to ProcrastiMate
			</button>
			{#if open === 'back'}
				<div class="panel" transition:reveal>
					<p class="text-[13px] text-ink">Move everything back to ProcrastiMate’s servers? Your node keeps its copy until you delete it.</p>
					<div class="flex gap-2">
						<button type="button" class="btn press bg-accent text-on-accent" disabled={working} onclick={moveBack}>{working ? 'Moving…' : 'Move back'}</button>
						<button type="button" class="btn press" onclick={() => (open = 'none')}>Cancel</button>
					</div>
				</div>
			{/if}

			{#if home.sources?.leftover}
				<button type="button" class="menu-item -mx-1.5 w-auto text-[var(--tone-overdue)] touch:h-11 touch:text-[15px]" aria-expanded={open === 'forget'} onclick={() => toggle('forget')}>
					<Trash size={18} />
					Delete the copy ProcrastiMate holds
				</button>
				{#if open === 'forget'}
					<div class="panel" transition:reveal>
						<p class="text-[13px] text-ink">ProcrastiMate still has the copy from before you moved. Delete it, with its backups and attachments? Your node is not touched.</p>
						<div class="flex gap-2">
							<button
								type="button"
								class="btn press bg-[var(--tone-overdue)] text-on-accent"
								disabled={working}
								onclick={() => run(() => home.forgetHosted(), 'The old copy is gone', 'Could not delete the copy')}
							>
								Delete the copy
							</button>
							<button type="button" class="btn press" onclick={() => (open = 'none')}>Cancel</button>
						</div>
					</div>
				{/if}
			{/if}
		{/if}

		<button
			type="button"
			class="menu-item -mx-1.5 w-auto touch:h-11 touch:text-[15px]"
			disabled={working}
			onclick={() => run(() => home.download(), 'Your data is in your downloads', 'Could not download your data')}
		>
			<DownloadSimple size={18} class="text-muted" />
			Download everything
		</button>

		{#if home.sharers.length}
			<h4 class="mt-1 px-0 text-[12px] font-medium text-muted">Shared with you</h4>
			<ul class="flex flex-col" aria-label="Shared with you">
				{#each home.sharers as sharer (sharer.id)}
					{@const leaving = typeof open === 'object' && open.leave === sharer.id}
					<li class="flex flex-col">
						<div class="flex min-h-8 items-center justify-between gap-2 touch:min-h-11">
							<span class="truncate text-[14px] text-ink touch:text-[15px]">{sharer.name}</span>
							<button type="button" class="btn btn-quiet press shrink-0 text-[13px]" aria-expanded={leaving} onclick={() => toggle({ leave: sharer.id })}>
								<SignOut size={15} />Leave
							</button>
						</div>
						{#if leaving}
							<div class="panel" transition:reveal>
								<p class="text-[13px] text-ink">Stop seeing everything {sharer.name} shares with you? They can share it again.</p>
								<div class="flex gap-2">
									<button
										type="button"
										class="btn press bg-[var(--tone-overdue)] text-on-accent"
										disabled={working}
										onclick={() => run(() => home.leave(sharer.id), `You left what ${sharer.name} shared`, 'Could not leave')}
									>
										Leave
									</button>
									<button type="button" class="btn press" onclick={() => (open = 'none')}>Cancel</button>
								</div>
							</div>
						{/if}
					</li>
				{/each}
			</ul>
		{/if}
	</section>
{/if}

<style>
	.heading {
		font-size: 0.75rem;
		font-weight: 500;
		letter-spacing: 0.025em;
		text-transform: uppercase;
		color: var(--color-faint);
	}

	.note {
		display: flex;
		gap: 0.5rem;
		font-size: 0.8125rem;
		line-height: 1.4;
		color: var(--color-muted);
	}

	.panel {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
		padding: 0.625rem 0.75rem;
		border-radius: 0.875rem;
		background: color-mix(in srgb, var(--color-ink) 4%, transparent);
	}
</style>
