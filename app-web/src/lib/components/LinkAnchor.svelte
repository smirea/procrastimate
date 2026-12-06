<script lang="ts">
	import type { Snippet } from 'svelte';
	import { page } from '$app/state';
	import { taskLinkId } from 'shared/links.ts';
	import { faviconFailed, faviconSrc } from '../link-preview.svelte.ts';
	import { sheets } from '../sheets.svelte.ts';
	import { store } from '../store.svelte.ts';
	import { toasts } from '../toasts.svelte.ts';

	let { href, children }: { href: string; children: Snippet } = $props();

	const icon = $derived(faviconSrc(href));

	/**
	 * The app's own task URL opens that task in place. A modified click, or a public link's page, which has no task
	 * sheet or toasts, still gets a new tab.
	 */
	function open(e: MouseEvent) {
		e.stopPropagation();
		const id = taskLinkId(href, location.origin);
		if (
			id === null ||
			!store.loaded ||
			page.route.id === '/s/[token]' ||
			e.button !== 0 ||
			e.metaKey ||
			e.ctrlKey ||
			e.shiftKey ||
			e.altKey
		)
			return;
		e.preventDefault();
		if (store.task(id)) sheets.openTask(id);
		else toasts.show('Can’t find that task');
	}
</script>

<a
	{href}
	target="_blank"
	rel="noopener noreferrer"
	class="link"
	onclick={open}
	onkeydown={(e) => e.stopPropagation()}
	>{#if icon}<img
			class="favicon"
			src={icon}
			alt=""
			loading="lazy"
			onerror={() => faviconFailed(icon)}
		/>{/if}{@render children()}</a
>

<style>
	.link {
		/* Rows and fields lay this text over their button or input with pointer events off. */
		pointer-events: auto;
		color: var(--color-accent);
		text-decoration: underline;
		text-decoration-color: color-mix(in srgb, var(--color-accent) 40%, transparent);
		text-underline-offset: 2px;
		transition: text-decoration-color 150ms;
	}
	.favicon {
		display: inline-block;
		width: 1em;
		height: 1em;
		margin-right: 0.25em;
		vertical-align: -0.125em;
		border-radius: 0.2em;
		object-fit: contain;
	}
	.link:hover {
		text-decoration-color: currentColor;
	}
</style>
