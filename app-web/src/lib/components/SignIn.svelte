<script lang="ts">
	import { feedback } from '@stefan.inc/feedback-engine/svelte';
	import { untrack } from 'svelte';
	import { replaceState } from '$app/navigation';
	import { page } from '$app/state';
	import { session } from '../session.svelte.ts';

	let {
		callbackURL = '/inbox',
		note,
		onbeforeoauth,
	}: {
		callbackURL?: string;
		note?: string;
		onbeforeoauth?: () => void | Promise<void>;
	} = $props();

	let name = $state('Mina Park');
	let busy = $state(false);
	const label = $derived.by(() => {
		if (busy) return 'Signing in…';
		if (!session.methods) return session.error ? 'Try again' : 'Connecting…';
		if (session.methods.local) return 'Continue locally';
		return session.chooseAccount ? 'Use another account' : 'Continue with Auth';
	});

	$effect(() => untrack(() => void session.loadMethods()));
	$effect(() => untrack(() => {
		const url = new URL(page.url.href);
		const failure = url.searchParams.get('error');
		if (failure !== 'REGISTRATION_CLOSED' && failure !== 'SIGN_IN_FAILED') return;
		session.chooseAccount = failure === 'REGISTRATION_CLOSED';
		session.error = session.chooseAccount
			? 'This account doesn’t have access to ProcrastiMate yet.'
			: 'Sign-in didn’t finish. Try again.';
		url.searchParams.delete('error');
		url.searchParams.delete('error_description');
		replaceState(url, page.state);
	}));

	async function onsubmit(event: SubmitEvent) {
		event.preventDefault();
		if (busy) return;
		busy = true;
		try {
			if (!session.methods) {
				session.error = '';
				await session.loadMethods();
			} else if (session.methods.local) {
				await session.signInLocally(name);
			} else {
				await onbeforeoauth?.();
				await session.signIn(callbackURL);
				if (!session.error) return;
			}
		} catch {
			session.error = 'Could not start sign-in. Try again.';
		}
		busy = false;
	}
</script>

<svelte:window onpageshow={() => (busy = false)} />

<div
	{@attach feedback(undefined, () => ({ busy, local: session.methods?.local }))}
	class="flex min-h-dvh flex-col items-center justify-center gap-5 px-4"
>
	<img src="/icons/logo.png" alt="" width="160" height="160" class="-mb-3 size-40" {@attach feedback('SignInLogo', () => ({}))} />
	<form
		{@attach feedback('SignInForm', () => ({ busy, error: !!session.error }))}
		class="glass-strong flex w-full max-w-sm flex-col gap-3 rounded-3xl p-6"
		aria-label="Sign in"
		{onsubmit}
	>
		<h1 class="text-[22px] font-semibold tracking-tight text-ink">ProcrastiMate</h1>
		{#if note}
			<p class="-mt-1 text-[14px] text-muted">{note}</p>
		{/if}
		{#if session.methods?.local}
			<label class="flex flex-col gap-1 text-[13px] text-muted">
				Local name
				<input
					required
					maxlength="60"
					autocomplete="name"
					bind:value={name}
					class="h-11 rounded-2xl bg-ink/5 px-3 text-[15px] text-ink outline-none"
				/>
			</label>
		{/if}
		<button
			type="submit"
			class="btn press min-h-11 bg-accent text-on-accent"
			disabled={busy || (!session.methods && !session.error)}
		>{label}</button>
		{#if session.error}
			<p role="alert" class="text-[13px] text-[var(--tone-overdue)]">{session.error}</p>
		{/if}
	</form>
</div>
