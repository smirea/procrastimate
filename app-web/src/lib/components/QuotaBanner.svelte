<script lang="ts">
	import { feedback } from '@stefan.inc/feedback-engine/svelte';
	import { slide } from 'svelte/transition';
	import { cubicOut } from 'svelte/easing';
	import CloudWarning from 'phosphor-svelte/lib/CloudWarning';
	import { motion } from '../motion.ts';
	import { quota } from '../quota.svelte.ts';
	import { toasts } from '../toasts.svelte.ts';

	const reopens = $derived(
		quota.until === null ? '' : new Date(quota.until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }),
	);

	async function reset() {
		const refused = await quota.reset();
		toasts.show(refused ?? 'Quota reset: syncing again');
	}
</script>

{#if quota.until !== null}
	<div class="pb-3 md:pb-5" transition:slide={motion({ duration: 220, easing: cubicOut })}>
		<div {@attach feedback('QuotaBanner', () => ({ until: quota.until }))} role="status" class="glass flex items-center gap-3 rounded-2xl py-2.5 pr-2 pl-3.5">
			<CloudWarning size={22} class="shrink-0 text-(--tone-today)" />
			<div class="flex min-w-0 flex-1 flex-col">
				<span class="text-[14px] font-medium text-ink">Sync paused until {reopens}</span>
				<span class="text-[13px] text-muted">The server hit today’s database limit. Changes stay on this device until then.</span>
			</div>
			<button
				type="button"
				class="btn btn-quiet hit-area relative h-8 shrink-0 px-3.5 whitespace-nowrap text-accent touch:h-9"
				disabled={quota.resetting}
				onclick={reset}
			>
				{quota.resetting ? 'Resetting…' : 'Reset'}
			</button>
		</div>
	</div>
{/if}
