<script lang="ts">
	import { feedback } from '@stefan.inc/feedback-engine/svelte';
	import { home } from '../home.svelte.ts';
	import { session } from '../session.svelte.ts';
	import { store } from '../store.svelte.ts';
	import { toasts } from '../toasts.svelte.ts';

	/** The name the people the user shares with see on their tasks and comments. Sign-up guesses it from the email. */
	let draft = $state<string | null>(null);
	let saving = $state(false);

	async function save() {
		const name = draft?.trim() ?? '';
		draft = null;
		const id = session.userId;
		if (!id || !name || name === session.name || saving) return;
		saving = true;
		const ok = await session.rename(name);
		saving = false;
		if (!ok) return void toasts.show('Could not change your name');
		store.rememberPeople([{ id, name, kind: 'human', ownerId: null }]);
		void home.renamed();
	}

	function onkeydown(event: KeyboardEvent) {
		const input = event.currentTarget as HTMLInputElement;
		if (event.key === 'Enter') input.blur();
		else if (event.key === 'Escape') {
			event.stopPropagation();
			draft = null;
			input.blur();
		}
	}
</script>

{#if session.name}
	<label {@attach feedback()} class="flex flex-col gap-2">
		<span class="heading">Your name</span>
		<input
			name="name"
			autocomplete="name"
			maxlength="60"
			class="field h-9 touch:h-11 touch:text-[15px]"
			value={draft ?? session.name}
			disabled={saving}
			oninput={(event) => (draft = event.currentTarget.value)}
			onblur={save}
			{onkeydown}
		/>
	</label>
{/if}

<style>
	.heading {
		font-size: 0.75rem;
		font-weight: 500;
		letter-spacing: 0.025em;
		text-transform: uppercase;
		color: var(--color-faint);
	}
</style>
