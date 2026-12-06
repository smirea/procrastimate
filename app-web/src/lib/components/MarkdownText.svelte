<script lang="ts">
	import { parseMarkdown, type MarkdownBlock, type MarkdownInline } from 'shared/markdown.ts';
	import LinkAnchor from './LinkAnchor.svelte';

	let { text }: { text: string } = $props();

	const blocks = $derived(parseMarkdown(text));
</script>

{#snippet renderInlines(nodes: readonly MarkdownInline[])}
	{#each nodes as node, i (i)}{#if node.kind === 'text'}{node.text}{:else if node.kind === 'break'}<br
			/>{:else if node.kind === 'code'}<code class="inline-code">{node.text}</code
			>{:else if node.kind === 'bold'}<strong>{@render renderInlines(node.children)}</strong
			>{:else if node.kind === 'italic'}<em>{@render renderInlines(node.children)}</em
			>{:else if node.kind === 'strike'}<s>{@render renderInlines(node.children)}</s
			>{:else if node.kind === 'link'}<LinkAnchor href={node.href}
				>{@render renderInlines(node.children)}</LinkAnchor
			>{/if}{/each}
{/snippet}

{#snippet renderBlocks(list: readonly MarkdownBlock[])}
	{#each list as block, i (i)}
		{#if block.kind === 'paragraph'}
			<p>{@render renderInlines(block.children)}</p>
		{:else if block.kind === 'heading'}
			{#if block.level === 1}
				<h3 class="h1">{@render renderInlines(block.children)}</h3>
			{:else if block.level === 2}
				<h4 class="h2">{@render renderInlines(block.children)}</h4>
			{:else}
				<h5 class="h3">{@render renderInlines(block.children)}</h5>
			{/if}
		{:else if block.kind === 'list'}
			{#if block.ordered}
				<ol start={block.start}>
					{#each block.items as item, j (j)}
						<li>{@render renderBlocks(item)}</li>
					{/each}
				</ol>
			{:else}
				<ul>
					{#each block.items as item, j (j)}
						<li>{@render renderBlocks(item)}</li>
					{/each}
				</ul>
			{/if}
		{:else if block.kind === 'blockquote'}
			<blockquote>{@render renderBlocks(block.blocks)}</blockquote>
		{:else if block.kind === 'code'}
			<pre><code>{block.text}</code></pre>
		{:else if block.kind === 'rule'}
			<hr />
		{/if}
	{/each}
{/snippet}

<div class="md">
	{@render renderBlocks(blocks)}
</div>

<style>
	.md {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
		line-height: 1.45;
		overflow-wrap: anywhere;
	}

	.md p {
		margin: 0;
	}

	.md .h1,
	.md .h2,
	.md .h3 {
		margin: 0.125rem 0 0;
		font-weight: 600;
		line-height: 1.35;
	}

	.md .h1 {
		font-size: 1.08em;
	}

	.md .h2 {
		font-size: 1.02em;
	}

	.md .h3 {
		font-size: 0.96em;
		color: var(--color-muted);
	}

	.md ul,
	.md ol {
		margin: 0;
		padding-left: 1.25rem;
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
	}

	.md ul {
		list-style-type: disc;
	}

	.md ul ul {
		list-style-type: circle;
	}

	.md ol {
		list-style-type: decimal;
	}

	.md li::marker {
		color: var(--color-muted);
	}

	.md li > :not(:first-child) {
		margin-top: 0.25rem;
	}

	.md strong {
		font-weight: 600;
	}

	.md em {
		font-style: italic;
	}

	.md s {
		text-decoration: line-through;
		color: var(--color-muted);
	}

	.md :global(a s) {
		color: inherit;
	}

	.md .inline-code {
		font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
		font-size: 0.875em;
		padding: 0.08em 0.35em;
		border-radius: 0.375rem;
		background: color-mix(in srgb, var(--color-ink) 7%, transparent);
	}

	.md blockquote {
		margin: 0;
		padding: 0.125rem 0 0.125rem 0.75rem;
		border-left: 2.5px solid color-mix(in srgb, var(--color-ink) 22%, transparent);
		color: var(--color-muted);
		display: flex;
		flex-direction: column;
		gap: 0.375rem;
	}

	.md pre {
		margin: 0;
		padding: 0.625rem 0.75rem;
		border-radius: 0.75rem;
		background: color-mix(in srgb, var(--color-ink) 5%, transparent);
		box-shadow: inset 0 0 0 1px var(--glass-edge);
		overflow-x: auto;
	}

	.md pre code {
		display: block;
		font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
		font-size: 0.84em;
		line-height: 1.45;
		white-space: pre;
	}

	.md hr {
		margin: 0.25rem 0;
		border: none;
		border-top: 1px solid var(--glass-edge);
	}
</style>
