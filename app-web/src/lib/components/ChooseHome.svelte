<script lang="ts">
	import { feedback } from '@stefan.inc/feedback-engine/svelte';
	import { fly } from 'svelte/transition';
	import { cubicOut } from 'svelte/easing';
	import ArrowLeft from 'phosphor-svelte/lib/ArrowLeft';
	import CloudArrowUp from 'phosphor-svelte/lib/CloudArrowUp';
	import UsersThree from 'phosphor-svelte/lib/UsersThree';
	import NodePrompt from './NodePrompt.svelte';
	import OwnNodeForm from './OwnNodeForm.svelte';
	import { home } from '../home.svelte.ts';
	import { motion } from '../motion.ts';
	import { session } from '../session.svelte.ts';

	/**
	 * The first screen of a new account: where its data lives. Nothing syncs until it is answered, so the answer is
	 * never a default someone did not notice.
	 */
	type Step = 'pick' | 'shared' | 'own';
	let step = $state<Step>('pick');
	const enter = (node: Element) => fly(node, motion({ y: 8, duration: 220, easing: cubicOut }));
</script>

<main {@attach feedback()} class="flex min-h-dvh flex-col items-center justify-center px-4 py-8">
	<div class="glass-strong flex w-full max-w-md flex-col gap-4 rounded-3xl p-6">
		{#if step === 'pick'}
			<div class="flex flex-col gap-4" in:enter>
				<div class="flex flex-col gap-1">
					<h1 class="text-[22px] font-semibold tracking-tight text-ink">Where should your tasks live?</h1>
					<p class="text-[14px] text-muted">Your account is here either way. This is about the tasks themselves, and you can move them later.</p>
				</div>

				<button type="button" class="choice press" onclick={() => (step = 'shared')}>
					<span class="flex items-center gap-2 text-[16px] font-semibold text-ink"><UsersThree size={20} class="text-accent" />Keep them with ProcrastiMate</span>
					<ul class="facts">
						<li>Nothing to set up. You are in right away.</li>
						<li>Your tasks sit on Stefan’s Cloudflare account, so he could read them.</li>
						<li>Sharing, sync, and updates all just work.</li>
					</ul>
				</button>

				<button type="button" class="choice press" onclick={() => (step = 'own')}>
					<span class="flex items-center gap-2 text-[16px] font-semibold text-ink"><CloudArrowUp size={20} class="text-accent" />Keep them on your own Cloudflare</span>
					<ul class="facts">
						<li>Your tasks live in an account only you control. Nobody else can read them.</li>
						<li>It all runs on Cloudflare’s free plan.</li>
						<li>About five minutes: you paste one prompt into your AI agent and it does the setup.</li>
						<li>Updates are another pasted prompt, when the app tells you there is one.</li>
					</ul>
				</button>

				<button type="button" class="self-center text-[13px] text-muted underline-offset-2 hover:underline" onclick={() => void session.signOut()}>Sign out</button>
			</div>
		{:else if step === 'shared'}
			<div class="flex flex-col gap-4" in:enter>
				<button type="button" class="back press" onclick={() => (step = 'pick')}><ArrowLeft size={16} />Back</button>
				<div class="flex flex-col gap-1">
					<h1 class="text-[20px] font-semibold tracking-tight text-ink">Keep them with ProcrastiMate</h1>
					<p class="text-[14px] text-muted">You can move to your own Cloudflare whenever you like, in Settings under “Your data”. Everything moves with you. This is the prompt that does it, if you want a look now:</p>
				</div>
				<NodePrompt kind="setup" label="Copy the setup prompt" />
				{#if home.error}<p role="alert" class="text-[13px] text-[var(--tone-overdue)]">{home.error}</p>{/if}
				<button type="button" class="btn press bg-accent text-on-accent" disabled={home.busy} onclick={() => void home.choose({ kind: 'hosted', url: null })}>
					{home.busy ? 'Setting up…' : 'Continue'}
				</button>
			</div>
		{:else}
			<div class="flex flex-col gap-4" in:enter>
				<button type="button" class="back press" onclick={() => (step = 'pick')}><ArrowLeft size={16} />Back</button>
				<div class="flex flex-col gap-1">
					<h1 class="text-[20px] font-semibold tracking-tight text-ink">Your own Cloudflare</h1>
					<p class="text-[14px] text-muted">Paste this into an AI agent that can run commands on your computer, such as Claude Code or Codex. It sets up your node and gives you its address.</p>
				</div>
				<NodePrompt kind="setup" label="Copy the setup prompt" />
				<OwnNodeForm action="Use this node" />
			</div>
		{/if}
	</div>
</main>

<style>
	.choice {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
		padding: 0.875rem 1rem;
		border-radius: 1.125rem;
		background: color-mix(in srgb, var(--color-ink) 5%, transparent);
		text-align: left;
		transition: background 160ms ease;
	}

	.choice:hover {
		background: color-mix(in srgb, var(--color-accent) 10%, transparent);
	}

	.facts {
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
		padding-left: 1.125rem;
		list-style: disc;
		font-size: 0.8125rem;
		line-height: 1.4;
		color: var(--color-muted);
	}

	.back {
		display: inline-flex;
		align-items: center;
		gap: 0.375rem;
		align-self: flex-start;
		font-size: 0.8125rem;
		color: var(--color-muted);
	}
</style>
