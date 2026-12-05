<script lang="ts">
	import { feedback } from '@stefan.inc/feedback-engine/svelte';
	import { fly, slide } from 'svelte/transition';
	import { cubicOut } from 'svelte/easing';
	import Check from 'phosphor-svelte/lib/Check';
	import Robot from 'phosphor-svelte/lib/Robot';
	import { home } from '../home.svelte.ts';
	import { motion } from '../motion.ts';
	import { toasts } from '../toasts.svelte.ts';

	/** The prompt a user hands their AI agent to run their own node, or to update it, with a button that copies it. */
	let { kind, label }: { kind: 'setup' | 'update'; label: string } = $props();

	let copied = $state(false);
	let shown = $state(false);
	const prompt = $derived(home.prompts?.[kind] ?? null);

	$effect(() => void home.loadPrompts());

	async function copy() {
		if (!prompt) return;
		try {
			await navigator.clipboard.writeText(prompt);
			copied = true;
			setTimeout(() => (copied = false), 2000);
		} catch {
			// A browser that refuses the clipboard still lets the user select the text.
			shown = true;
			toasts.show('Couldn’t copy. Select the text instead.');
		}
	}
</script>

<div {@attach feedback()} class="flex flex-col gap-1.5">
	<div class="flex flex-wrap items-center gap-2">
		<button type="button" class="btn press bg-accent text-on-accent" disabled={!prompt} onclick={copy}>
			{#if copied}
				<span class="flex items-center gap-1.5" in:fly={motion({ y: 3, duration: 140 })}><Check size={15} weight="bold" />Copied</span>
			{:else}
				<Robot size={16} />{label}
			{/if}
		</button>
		<button type="button" class="btn btn-quiet press" aria-expanded={shown} disabled={!prompt} onclick={() => (shown = !shown)}>
			{shown ? 'Hide it' : 'Read it'}
		</button>
	</div>
	{#if shown && prompt}
		<pre class="prompt" aria-label="Prompt" transition:slide={motion({ duration: 200, easing: cubicOut })}>{prompt}</pre>
	{/if}
</div>

<style>
	.prompt {
		max-height: 16rem;
		overflow: auto;
		overscroll-behavior: contain;
		padding: 0.625rem 0.75rem;
		border-radius: 0.75rem;
		background: color-mix(in srgb, var(--color-ink) 5%, transparent);
		font-size: 0.75rem;
		line-height: 1.45;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		user-select: all;
		color: var(--color-ink);
	}
</style>
