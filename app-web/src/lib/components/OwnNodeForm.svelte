<script lang="ts">
	import { feedback } from '@stefan.inc/feedback-engine/svelte';
	import { home } from '../home.svelte.ts';

	/** Where the user pastes the address their agent gave them. The account service asks the node who it serves before it believes it. */
	let { action, ondone }: { action: string; ondone?: () => void } = $props();
	let url = $state('');

	async function onsubmit(event: SubmitEvent) {
		event.preventDefault();
		if (home.busy || !url.trim()) return;
		if (await home.choose({ kind: 'own', url: url.trim() })) ondone?.();
	}
</script>

<form {@attach feedback()} class="flex flex-col gap-2" aria-label="Your node" {onsubmit}>
	<label class="flex flex-col gap-1 text-[13px] text-muted">
		Your node’s address
		<input
			type="url"
			name="node"
			inputmode="url"
			autocapitalize="off"
			autocomplete="off"
			spellcheck="false"
			required
			placeholder="https://procrastimate-node.you.workers.dev"
			bind:value={url}
			class="h-11 rounded-2xl bg-ink/5 px-3 text-[15px] text-ink outline-none"
		/>
	</label>
	{#if home.error}<p role="alert" class="text-[13px] text-[var(--tone-overdue)]">{home.error}</p>{/if}
	<button type="submit" class="btn press bg-accent text-on-accent" disabled={home.busy || !url.trim()}>
		{home.busy ? 'Checking your node…' : action}
	</button>
</form>
