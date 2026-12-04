<script lang="ts">
	import { feedback } from '@stefan.inc/feedback-engine/svelte';
	import type { ShareTarget } from 'shared/sharing.ts';
	import { store } from '../store.svelte.ts';
	import SharePanel from './SharePanel.svelte';
	import Sheet from './Sheet.svelte';

	let { target, name }: { target: ShareTarget; name: string } = $props();
	const matrix = $derived(target.kind === 'project' && store.sectionsOf(target.id).length > 0);
</script>

<!-- Reopened for another list during its outro, the sheet slides back instead of remounting, so only the panel starts over. -->
<Sheet
	{@attach feedback()}
	label="Share"
	desktop="fly"
	class="flex-col gap-4 overflow-y-auto overscroll-contain p-3 md:left-1/2 md:-translate-x-1/2 md:rounded-panel {matrix
		? 'md:top-[8vh] md:max-h-[84vh] md:w-fit md:min-w-[34rem] md:max-w-[min(68rem,calc(100vw-3rem))] md:p-4'
		: 'md:top-[14vh] md:max-h-[76vh] md:w-96'}"
>
	{#key `${target.kind}:${target.id}`}
		<SharePanel {target} {name} />
	{/key}
</Sheet>
