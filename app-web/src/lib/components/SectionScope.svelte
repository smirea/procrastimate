<script lang="ts">
	import type { Section } from 'shared/model.ts';
	import { toggleSection } from 'shared/sharing.ts';

	/** Which of a project's sections a share reaches: the whole project, or the picked sections. */
	let {
		sections,
		value,
		onchange,
	}: { sections: readonly Section[]; value: readonly string[] | null; onchange: (next: string[] | null) => void } = $props();
</script>

<div class="flex flex-wrap gap-1" role="group" aria-label="Sections">
	<button type="button" class="scope chip h-7 touch:h-11" aria-pressed={value === null} onclick={() => onchange(null)}>Whole project</button>
	{#each sections as section (section.id)}
		<button
			type="button"
			class="scope chip h-7 max-w-40 touch:h-11"
			aria-pressed={!!value?.includes(section.id)}
			onclick={() => onchange(toggleSection(value, section.id))}
		><span class="truncate">{section.name}</span></button>
	{/each}
</div>

<style>
	.scope {
		font-size: 0.75rem;
	}

	.scope[aria-pressed='true'] {
		background: color-mix(in srgb, var(--color-accent) 16%, transparent);
		box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--color-accent) 45%, transparent);
		color: var(--color-ink);
	}
</style>
