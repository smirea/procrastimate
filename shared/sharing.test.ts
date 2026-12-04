import { expect } from 'bun:test';
import * as sharing from './sharing.ts';
import type { Person } from './sharing.ts';
import { describe, recorded, test } from './vectors/record.ts';

const shareSuggestions = recorded('sharing', sharing.shareSuggestions);
const toggleSection = recorded('sharing', sharing.toggleSection);

const person = (id: string, name: string): Person => ({ id, name, kind: 'human', ownerId: null });
const robo: Person = { ...person('robo', 'Robo'), kind: 'ai', ownerId: 'me' };
const known = [person('me', 'Rosa'), robo, person('ann', 'Ann')];
const names = (people: Person[]) => people.map(p => p.name);

describe('shareSuggestions', () => {
	test('people the space has met match before the server answers, and never this user', () => {
		expect(names(shareSuggestions({ q: 'Ro', me: 'me', known, found: null, granted: [] }))).toEqual(['Robo']);
		expect(names(shareSuggestions({ q: 'ro', me: 'me', known, found: { q: 'r', people: [] }, granted: [] }))).toEqual([
			'Robo',
		]);
	});

	test('the server’s answer for the same query joins them once, and people with access already drop out', () => {
		const found = { q: 'Ro', people: [robo, person('ron', 'Ron')] };
		expect(names(shareSuggestions({ q: 'Ro', me: 'me', known, found, granted: [] }))).toEqual(['Robo', 'Ron']);
		expect(names(shareSuggestions({ q: 'Ro', me: 'me', known, found, granted: ['robo'] }))).toEqual(['Ron']);
	});

	test('someone else’s AI account is never offered, the caller’s own is', () => {
		const theirs: Person = { ...person('bot', 'Bot'), kind: 'ai', ownerId: 'ann' };
		const found = { q: '', people: [theirs, robo] };
		expect(names(shareSuggestions({ q: '', me: 'me', known: [theirs], found, granted: [] }))).toEqual(['Robo']);
	});

	test('an empty query offers everyone, an email prefix matches, and the server’s copy brings the email', () => {
		const ann = { ...person('ann', 'Ann'), email: 'ann@example.com' };
		const found = { q: '', people: [ann, person('me', 'Rosa'), person('zed', 'Zed')] };
		expect(names(shareSuggestions({ q: '', me: 'me', known, found, granted: ['zed'] }))).toEqual(['Robo', 'Ann']);
		expect(shareSuggestions({ q: '', me: 'me', known, found, granted: [] })[1]).toEqual(ann);
		expect(names(shareSuggestions({ q: 'ann@', me: 'me', known: [ann], found: null, granted: [] }))).toEqual(['Ann']);
	});
});

describe('toggleSection', () => {
	test('a share reaches the whole project or the picked sections, and dropping the last one goes back to the whole project', () => {
		expect(toggleSection(null, 'kitchen')).toEqual(['kitchen']);
		expect(toggleSection(['kitchen'], 'attic')).toEqual(['kitchen', 'attic']);
		expect(toggleSection(['kitchen', 'attic'], 'kitchen')).toEqual(['attic']);
		expect(toggleSection(['attic'], 'attic')).toBeNull();
	});
});
