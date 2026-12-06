<script lang="ts">
	import { linkify } from 'shared/links.ts';
	import type { Range } from 'shared/search.ts';
	import Highlighted from './Highlighted.svelte';
	import LinkAnchor from './LinkAnchor.svelte';

	let { text, ranges = [] }: { text: string; ranges?: readonly Range[] } = $props();

	const segments = $derived(linkify(text, ranges));
</script>

{#each segments as segment, i (i)}{#if segment.href}<LinkAnchor href={segment.href}
			><Highlighted highlight={{ text: segment.text, ranges: segment.marks }} /></LinkAnchor
		>{:else}<Highlighted highlight={{ text: segment.text, ranges: segment.marks }} />{/if}{/each}
