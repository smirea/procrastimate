<script lang="ts">
	import { fade } from 'svelte/transition';
	import { feedback } from '@stefan.inc/feedback-engine/svelte';
	import X from 'phosphor-svelte/lib/X';
	import type { Section } from 'shared/model.ts';
	import { cellRole, isInheritedCell, type Person, type PersonAccess } from 'shared/sharing.ts';
	import PersonName from './PersonName.svelte';
	import type { Row } from '../optimistic.svelte.ts';
	import { motion } from '../motion.ts';

	let {
		sections,
		rows,
		emailOf,
		oncycle,
		onremove,
	}: {
		sections: readonly Section[];
		rows: readonly Row<PersonAccess>[];
		emailOf: (person: Person) => string | undefined;
		oncycle: (row: Row<PersonAccess>, sectionId: string | null) => void;
		onremove: (row: Row<PersonAccess>) => void;
	} = $props();

	const columns = $derived([
		{ id: null as string | null, label: 'Whole project' },
		...sections.map((section) => ({ id: section.id as string | null, label: section.name })),
	]);

	// Size desktop diagonal headers to the longest column name without wasting vertical space on short names.
	const longest = $derived(Math.min(20, Math.max(...columns.map((col) => col.label.length))));
	const headerHeight = $derived(Math.round(Math.min(126, Math.max(82, longest * 5.2 + 24))));
	const labelWidth = $derived(Math.round((headerHeight - 14) * Math.SQRT2));
	const rightPad = $derived(Math.max(12, Math.round(labelWidth * Math.SQRT1_2 - 36)));
	let scrolled = $state(false);
</script>

<div
	{@attach feedback()}
	class="matrix-scroll"
	class:scrolled
	style:--header-h="{headerHeight}px"
	style:--label-w="{labelWidth}px"
	style:--right-pad="{rightPad}px"
	onscroll={(event) => (scrolled = event.currentTarget.scrollLeft > 0)}
>
	<table class="matrix" aria-label="Section permissions">
		<thead>
			<tr>
				<th scope="col" class="person-col corner">
					<span class="sr-only">Person</span>
				</th>
				{#each columns as col, index (col.id ?? '__whole__')}
					<th scope="col" class="col-head" class:whole-col={index === 0}>
						<span class="col-label" class:whole-label={index === 0} data-tooltip={col.label}>
							{col.label}
						</span>
					</th>
				{/each}
				<th scope="col" class="remove-col">
					<span class="sr-only">Remove</span>
				</th>
			</tr>
		</thead>
		<tbody>
			{#each rows as row (row.key)}
				{@const access = row.value}
				{@const email = emailOf(access.grantee)}
				<tr transition:fade={motion({ duration: 150 })}>
					<th scope="row" class="person-col person-cell">
						<div class="flex min-w-0 flex-col">
							<PersonName person={access.grantee} class="text-[13px] font-medium md:text-[14px]" />
							{#if email}
								<span class="truncate text-[11px] font-normal text-faint md:text-[12px]">{email}</span>
							{/if}
						</div>
					</th>
					{#each columns as col, index (col.id ?? '__whole__')}
						{@const role = cellRole(access, col.id)}
						{@const inherited = isInheritedCell(access, col.id)}
						{@const text = role === 'edit' ? 'Edit' : role === 'view' ? 'View' : ''}
						{@const stateLabel =
							role === 'edit'
								? inherited
									? 'Edit via whole project'
									: 'Edit'
								: role === 'view'
									? inherited
										? 'View via whole project'
										: 'View'
									: 'No access'}
						<td class="cell-col" class:whole-col={index === 0}>
							<button
								type="button"
								class="cell press"
								data-role={role ?? 'none'}
								data-inherited={inherited || undefined}
								aria-label={`${access.grantee.name}, ${col.label}: ${stateLabel}`}
								onclick={() => oncycle(row, col.id)}
							>
								{#if text}
									<span>{text}</span>
								{/if}
							</button>
						</td>
					{/each}
					<td class="remove-col">
						<button
							type="button"
							class="icon-btn size-8 touch:size-11"
							aria-label={`Remove ${access.grantee.name}`}
							onclick={() => onremove(row)}
						>
							<X size={14} />
						</button>
					</td>
				</tr>
			{/each}
		</tbody>
	</table>
</div>

<style>
	.matrix-scroll {
		overflow-x: auto;
		overflow-y: visible;
		-webkit-overflow-scrolling: touch;
		padding-bottom: 0.25rem;
	}

	.matrix {
		border-collapse: separate;
		border-spacing: 0;
		width: max-content;
		min-width: 100%;
	}

	.person-col {
		position: sticky;
		left: 0;
		z-index: 2;
		width: 7.25rem;
		min-width: 7.25rem;
		max-width: 7.25rem;
		padding: 0.375rem 0.5rem 0.375rem 0.375rem;
		text-align: left;
		background: transparent;
		transition:
			background 140ms var(--ease-spring),
			box-shadow 140ms var(--ease-spring);
	}

	.matrix-scroll.scrolled .person-col {
		background: linear-gradient(var(--glass-strong-bg), var(--glass-strong-bg)), var(--canvas);
		box-shadow: inset -1px 0 0 0 var(--glass-edge);
	}

	.corner {
		z-index: 3;
	}

	.col-head {
		width: 5.25rem;
		min-width: 5.25rem;
		max-width: 5.25rem;
		padding: 0.25rem 0.125rem 0.5rem;
		vertical-align: bottom;
		text-align: center;
		font-weight: 500;
	}

	.col-label {
		display: block;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 0.6875rem;
		line-height: 1.3;
		color: var(--color-muted);
	}

	.whole-label {
		color: var(--color-ink);
	}

	td.whole-col {
		border-right: 1px solid var(--glass-edge);
		padding-right: 0.5rem;
	}

	td.whole-col + td,
	th.whole-col + th {
		padding-left: 0.5rem;
	}

	th.whole-col {
		padding-right: 0.5rem;
	}

	.cell-col {
		padding: 0.25rem;
		text-align: center;
		vertical-align: middle;
	}

	.remove-col {
		width: 2.75rem;
		min-width: 2.75rem;
		padding: 0.25rem 0.125rem 0.25rem 0.25rem;
		text-align: center;
		vertical-align: middle;
	}

	tbody tr td,
	tbody tr th {
		border-top: 1px solid var(--glass-edge);
	}

	.cell {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 4.25rem;
		height: 2.75rem;
		border-radius: 0.75rem;
		font-size: 0.75rem;
		font-weight: 600;
		background: transparent;
		color: transparent;
		box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--color-ink) 8%, transparent);
	}

	.cell[data-role='edit'] {
		background: var(--label-green-fill);
		color: var(--label-green);
		box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--label-green) 26%, transparent);
	}

	.cell[data-role='view'] {
		background: var(--label-amber-fill);
		color: var(--label-amber);
		box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--label-amber) 26%, transparent);
	}

	.cell[data-role='edit'][data-inherited='true'] {
		background: color-mix(in srgb, var(--label-green-fill) 45%, transparent);
		box-shadow: none;
		border: 1px dashed color-mix(in srgb, var(--label-green) 34%, transparent);
	}

	.cell[data-role='view'][data-inherited='true'] {
		background: color-mix(in srgb, var(--label-amber-fill) 45%, transparent);
		box-shadow: none;
		border: 1px dashed color-mix(in srgb, var(--label-amber) 34%, transparent);
	}

	@media (hover: hover) {
		.cell[data-role='none']:hover {
			background: color-mix(in srgb, var(--color-ink) 5%, transparent);
			box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--color-ink) 16%, transparent);
		}

		.cell[data-role='edit']:hover {
			background: color-mix(in srgb, var(--label-green-fill), var(--label-green) 10%);
		}

		.cell[data-role='view']:hover {
			background: color-mix(in srgb, var(--label-amber-fill), var(--label-amber) 10%);
		}
	}

	@media (min-width: 768px) {
		.matrix-scroll {
			padding-right: var(--right-pad);
		}

		.person-col {
			width: 13rem;
			min-width: 11.5rem;
			max-width: 14rem;
			padding: 0.4375rem 0.75rem 0.4375rem 0.375rem;
		}

		.col-head {
			position: relative;
			width: 4rem;
			min-width: 4rem;
			max-width: none;
			height: var(--header-h);
			padding: 0;
			text-align: left;
		}

		th.whole-col {
			width: 4.25rem;
			min-width: 4.25rem;
			padding-right: 0.25rem;
		}

		th.whole-col + th {
			width: 4.25rem;
			min-width: 4.25rem;
			padding-left: 0.25rem;
		}

		.col-label {
			display: block;
			-webkit-line-clamp: unset;
			line-clamp: unset;
			position: absolute;
			bottom: 0.5rem;
			left: calc(50% - 0.25rem);
			width: var(--label-w);
			transform: rotate(-45deg);
			transform-origin: bottom left;
			white-space: nowrap;
			overflow: hidden;
			text-overflow: ellipsis;
			font-size: 0.75rem;
			line-height: 1.3;
			word-break: normal;
		}

		.cell-col {
			width: 4rem;
			min-width: 4rem;
			padding: 0.3125rem 0.25rem;
		}

		.cell {
			width: 3.5rem;
			height: 2rem;
			border-radius: 0.625rem;
		}

		.remove-col {
			width: 2.5rem;
			min-width: 2.5rem;
			padding: 0.25rem 0.125rem 0.25rem 0.375rem;
		}
	}

	@media (pointer: coarse) {
		.cell {
			height: 2.75rem;
		}
	}
</style>
