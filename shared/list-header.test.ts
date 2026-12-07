import { expect } from 'bun:test';
import * as header from './list-header.ts';
import { describe, recorded, test } from './vectors/record.ts';

const listHeader = recorded('list-header', header.listHeader);

describe('listHeader', () => {
	test('an owned project or label leads with share, and projects and labels toggle completed beside it', () => {
		expect(listHeader({ kind: 'project', own: true })).toEqual({
			filters: true,
			showCompleted: true,
			common: ['share'],
			specific: ['add-section', 'rename', 'icon', 'delete'],
		});
		expect(listHeader({ kind: 'label', own: true, place: false })).toEqual({
			filters: true,
			showCompleted: true,
			common: ['share'],
			specific: ['rename', 'color', 'delete'],
		});
	});

	test('a shared project or label has an empty menu, and still toggles completed', () => {
		expect(listHeader({ kind: 'project', own: false })).toEqual({
			filters: true,
			showCompleted: true,
			common: [],
			specific: [],
		});
		expect(listHeader({ kind: 'label', own: false, place: false })).toEqual({
			filters: true,
			showCompleted: true,
			common: [],
			specific: [],
		});
	});

	test('a saved place has no share and edits its spot', () => {
		expect(listHeader({ kind: 'label', own: true, place: true })).toEqual({
			filters: true,
			showCompleted: true,
			common: [],
			specific: ['rename', 'color', 'edit-place', 'delete'],
		});
	});

	test('a current priority keeps share and adds edit priority', () => {
		expect(listHeader({ kind: 'label', own: true, place: false, priority: true })).toEqual({
			filters: true,
			showCompleted: true,
			common: ['share'],
			specific: ['rename', 'color', 'edit-priority', 'delete'],
		});
	});

	test('an unsaved place offers to save it while its tasks name a spot', () => {
		expect(listHeader({ kind: 'place', saveable: true })).toEqual({
			filters: true,
			showCompleted: false,
			common: [],
			specific: ['save-place'],
		});
		expect(listHeader({ kind: 'place', saveable: false })).toEqual({
			filters: true,
			showCompleted: false,
			common: [],
			specific: [],
		});
	});

	test('Inbox, Tomorrow, This week, and events have an empty menu; No date sorts', () => {
		expect(listHeader({ kind: 'inbox' })).toEqual({
			filters: true,
			showCompleted: false,
			common: [],
			specific: [],
		});
		expect(listHeader({ kind: 'event' })).toEqual({
			filters: true,
			showCompleted: false,
			common: [],
			specific: [],
		});
		expect(listHeader({ kind: 'tomorrow' })).toEqual({
			filters: true,
			showCompleted: false,
			common: [],
			specific: [],
		});
		expect(listHeader({ kind: 'this-week' })).toEqual({
			filters: true,
			showCompleted: false,
			common: [],
			specific: [],
		});
		expect(listHeader({ kind: 'calendar' })).toEqual({
			filters: true,
			showCompleted: false,
			common: [],
			specific: [],
		});
		expect(listHeader({ kind: 'no-date' })).toEqual({
			filters: true,
			showCompleted: false,
			common: [],
			specific: ['sort'],
		});
	});

	test('Completed has no filters', () => {
		expect(listHeader({ kind: 'completed' })).toEqual({
			filters: false,
			showCompleted: false,
			common: [],
			specific: [],
		});
	});
});
