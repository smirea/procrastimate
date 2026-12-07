<script lang="ts">
	import { feedback } from '@stefan.inc/feedback-engine/svelte';
	import { slide } from 'svelte/transition';
	import { cubicOut } from 'svelte/easing';
	import ArrowCounterClockwise from 'phosphor-svelte/lib/ArrowCounterClockwise';
	import Flame from 'phosphor-svelte/lib/Flame';
	import PencilSimple from 'phosphor-svelte/lib/PencilSimple';
	import Plus from 'phosphor-svelte/lib/Plus';
	import X from 'phosphor-svelte/lib/X';
	import {
		activePriorities,
		endedPriorities,
		formatPriorityCountdown,
		MAX_CURRENT_PRIORITIES,
	} from 'shared/priorities.ts';
	import { clock } from '../clock.svelte.ts';
	import { labelStyle } from '../label-colors.ts';
	import { motion } from '../motion.ts';
	import { store } from '../store.svelte.ts';
	import PriorityForm from './PriorityForm.svelte';

	const active = $derived(activePriorities(store.own.labels, clock.today));
	const ended = $derived(endedPriorities(store.own.labels, clock.today));
	const canAdd = $derived(active.length < MAX_CURRENT_PRIORITIES);

	let adding = $state(false);
	let editingId = $state<string | null>(null);
</script>

<div {@attach feedback()} class="flex flex-col gap-1.5">
	{#if active.length}
		<ul class="-mx-1.5 flex flex-col gap-0.5" aria-label="Active current priorities">
			{#each active as item (item.id)}
				<li transition:slide={motion({ duration: 180, easing: cubicOut })}>
					{#if editingId === item.id}
						<div class="rounded-xl bg-ink/[0.04] p-2.5">
							<PriorityForm
								label={item}
								ondone={() => (editingId = null)}
								oncancel={() => (editingId = null)}
								onremove={() => (editingId = null)}
							/>
						</div>
					{:else}
						<div class="flex items-center gap-1.5 rounded-xl px-2 py-1.5 hover:bg-ink/[0.04]">
							<Flame
								size={16}
								weight="fill"
								class="shrink-0 text-[var(--label-tone)]"
								style={labelStyle(item.color)}
							/>
							<span class="min-w-0 flex-1 truncate text-[13px] font-medium text-ink">{item.name}</span>
							{#if item.priority}
								<span class="shrink-0 text-[12px] text-faint tabular-nums">
									{formatPriorityCountdown(item.priority, clock.today)}
								</span>
							{/if}
							<button
								type="button"
								class="icon-btn size-7 shrink-0 touch:size-11"
								aria-label={`Edit ${item.name}`}
								onclick={() => {
									adding = false;
									editingId = item.id;
								}}
							>
								<PencilSimple size={14} />
							</button>
							<button
								type="button"
								class="icon-btn size-7 shrink-0 touch:size-11"
								aria-label={`Remove ${item.name}`}
								onclick={() => store.removeCurrentPriority(item.id)}
							>
								<X size={14} />
							</button>
						</div>
					{/if}
				</li>
			{/each}
		</ul>
	{/if}

	{#if adding}
		<div class="rounded-xl bg-ink/[0.04] p-2.5" transition:slide={motion({ duration: 180, easing: cubicOut })}>
			<PriorityForm ondone={() => (adding = false)} oncancel={() => (adding = false)} />
		</div>
	{:else if canAdd}
		<button
			type="button"
			class="menu-item -mx-1.5 w-auto text-accent touch:h-11 touch:text-[15px]"
			onclick={() => {
				editingId = null;
				adding = true;
			}}
		>
			<Plus size={16} weight="bold" />
			Add priority
		</button>
	{:else}
		<p class="px-1.5 text-[12px] text-faint">{active.length} of {MAX_CURRENT_PRIORITIES} active</p>
	{/if}

	{#if ended.length}
		<div class="mt-1 flex flex-col gap-0.5">
			<p class="px-1.5 text-[11px] font-medium tracking-wide text-faint uppercase">Ended</p>
			<ul class="-mx-1.5 flex flex-col gap-0.5" aria-label="Ended priorities">
				{#each ended as item (item.id)}
					<li class="flex items-center gap-1.5 rounded-xl px-2 py-1" transition:slide={motion({ duration: 180, easing: cubicOut })}>
						<span class="min-w-0 flex-1 truncate text-[13px] text-muted">{item.name}</span>
						{#if item.priority}
							<span class="shrink-0 text-[12px] text-faint tabular-nums">
								{formatPriorityCountdown(item.priority, clock.today)}
							</span>
						{/if}
						<button
							type="button"
							class="icon-btn size-7 shrink-0 touch:size-11"
							disabled={!canAdd}
							aria-label={`Restart ${item.name}`}
							onclick={() => {
								if (item.priority) store.setCurrentPriority(item.name, item.priority.days, clock.today);
							}}
						>
							<ArrowCounterClockwise size={14} />
						</button>
						<button
							type="button"
							class="icon-btn size-7 shrink-0 touch:size-11"
							aria-label={`Dismiss ${item.name}`}
							onclick={() => store.removeCurrentPriority(item.id)}
						>
							<X size={14} />
						</button>
					</li>
				{/each}
			</ul>
		</div>
	{/if}
</div>
