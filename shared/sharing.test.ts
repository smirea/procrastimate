import { expect } from 'bun:test';
import * as sharing from './sharing.ts';
import type { AccessGrant, Person } from './sharing.ts';
import { describe, recorded, test } from './vectors/record.ts';

const shareSuggestions = recorded('sharing', sharing.shareSuggestions);
const cellRole = recorded('sharing', sharing.cellRole);
const isInheritedCell = recorded('sharing', sharing.isInheritedCell);
const cycleAccess = recorded('sharing', sharing.cycleAccess);
const hasAccess = recorded('sharing', sharing.hasAccess);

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

describe('permission matrix', () => {
	const sections = ['kitchen', 'attic', 'porch'];
	const empty: AccessGrant = { role: null, sections: {} };

	test('tapping a section cell cycles none to edit to view to none independently per section', () => {
		const editKitchen = cycleAccess(empty, 'kitchen', sections);
		expect(editKitchen).toEqual({ role: null, sections: { kitchen: 'edit' } });
		const mixed = cycleAccess(cycleAccess(editKitchen, 'attic', sections), 'attic', sections);
		expect(mixed).toEqual({ role: null, sections: { kitchen: 'edit', attic: 'view' } });
		expect(cellRole(mixed, null)).toBeNull();
		expect(cellRole(mixed, 'kitchen')).toBe('edit');
		expect(cellRole(mixed, 'attic')).toBe('view');
		expect(cellRole(mixed, 'porch')).toBeNull();
		expect(isInheritedCell(mixed, 'kitchen')).toBe(false);
		expect(hasAccess(mixed)).toBe(true);

		const clearedAttic = cycleAccess(mixed, 'attic', sections);
		expect(clearedAttic).toEqual({ role: null, sections: { kitchen: 'edit' } });
		const clearedAll = cycleAccess(cycleAccess(clearedAttic, 'kitchen', sections), 'kitchen', sections);
		expect(clearedAll).toEqual(empty);
		expect(hasAccess(clearedAll)).toBe(false);
	});

	test('tapping whole project cycles none to edit to view to none and clears per-section overrides', () => {
		const wholeEdit = cycleAccess({ role: null, sections: { kitchen: 'view' } }, null, sections);
		expect(wholeEdit).toEqual({ role: 'edit', sections: {} });
		expect(cellRole(wholeEdit, null)).toBe('edit');
		expect(cellRole(wholeEdit, 'kitchen')).toBe('edit');
		expect(isInheritedCell(wholeEdit, null)).toBe(false);
		expect(isInheritedCell(wholeEdit, 'kitchen')).toBe(true);
		expect(hasAccess(wholeEdit)).toBe(true);

		const wholeView = cycleAccess(wholeEdit, null, sections);
		expect(wholeView).toEqual({ role: 'view', sections: {} });
		expect(cellRole(wholeView, 'attic')).toBe('view');
		expect(isInheritedCell(wholeView, 'attic')).toBe(true);

		const cleared = cycleAccess(wholeView, null, sections);
		expect(cleared).toEqual(empty);
		expect(hasAccess(cleared)).toBe(false);
	});

	test('tapping a section under a whole-project share expands the other sections and steps the tapped one', () => {
		const fromWholeEdit = cycleAccess({ role: 'edit', sections: {} }, 'attic', sections);
		expect(fromWholeEdit).toEqual({ role: null, sections: { kitchen: 'edit', attic: 'view', porch: 'edit' } });

		const fromWholeView = cycleAccess({ role: 'view', sections: {} }, 'attic', sections);
		expect(fromWholeView).toEqual({ role: null, sections: { kitchen: 'view', porch: 'view' } });

		const mixedWhole: AccessGrant = { role: 'view', sections: { kitchen: 'edit' } };
		expect(cellRole(mixedWhole, 'kitchen')).toBe('edit');
		expect(isInheritedCell(mixedWhole, 'kitchen')).toBe(false);
		expect(isInheritedCell(mixedWhole, 'attic')).toBe(true);
		expect(cycleAccess(mixedWhole, 'kitchen', sections)).toEqual({
			role: null,
			sections: { kitchen: 'view', attic: 'view', porch: 'view' },
		});
	});

	test('cycling a per-section grant drops sections that are no longer in the project', () => {
		const stale: AccessGrant = { role: null, sections: { kitchen: 'edit', deleted: 'view' } };
		expect(cycleAccess(stale, 'attic', sections)).toEqual({
			role: null,
			sections: { kitchen: 'edit', attic: 'edit' },
		});
	});
});
