import { expect } from 'bun:test';
import * as screens from './screens.ts';
import type { AccessRow } from './db/schema.ts';
import type { DateKey, Task } from './task.ts';
import type { TaskEvent, TaskLocation } from './values.ts';
import { describe, recorded, test } from './vectors/record.ts';
import { label, project, task as base } from './testing.ts';

const screenDefaults = recorded('screens', screens.screenDefaults);
const screenHolds = recorded('screens', screens.screenHolds);
const canAddTo = recorded('screens', screens.canAddTo);
const landingSection = recorded('screens', screens.landingSection);
const reusedDefaults = recorded('screens', screens.reusedDefaults);
const addedScreen = recorded('screens', screens.addedScreen);
const addedName = recorded('screens', screens.addedName);
const listedScreen = recorded('screens', screens.listedScreen);

const today = '2026-10-14';

/** An `access` row of Ann's space to this user, as the server writes it. */
const granted = (kind: AccessRow['kind'], entityId: string, role: AccessRow['role']): AccessRow => ({
	id: `me:${kind}:${entityId}`,
	grantee: 'me',
	owner: 'ann',
	kind,
	entityId,
	role,
});

let created = 0;
const task = (id: string, fields: Partial<Task> = {}): Task => base(id, { createdAt: ++created, ...fields });

const rewe = (name: string): TaskLocation => ({
	name,
	address: null,
	latitude: 52.5,
	longitude: 13.4,
	radius: 150,
	trigger: 'arrive',
});
const reweKey = '52.5000,13.4000';
const standup = (minutes: number): TaskEvent => ({
	id: 'standup',
	title: 'Standup',
	allDay: false,
	series: true,
	edge: 'before',
	minutes,
	occurrences: [{ start: 1791990000000, end: 1791991800000, original: 1791990000000 }],
});

const none = {
	projectId: null,
	sectionId: null,
	labelIds: [],
	location: null,
	event: null,
	date: null,
	time: null,
};

describe('screenDefaults', () => {
	test('an Inbox day heading starts on its day', () => {
		expect(screenDefaults({ kind: 'inbox', date: '2026-10-15' }, [], null, today)).toEqual({
			...none,
			date: '2026-10-15',
		});
	});

	test('Inbox, No date, Completed, and no screen add a bare task', () => {
		expect(screenDefaults({ kind: 'inbox' }, [], null, today)).toEqual(none);
		expect(screenDefaults({ kind: 'no-date' }, [], null, today)).toEqual(none);
		expect(screenDefaults({ kind: 'completed' }, [], null, today)).toEqual(none);
		expect(screenDefaults(null, [], null, today)).toEqual(none);
	});

	test('a project starts in the project, and in the section quick add opened from', () => {
		expect(screenDefaults({ kind: 'project', id: 'home' }, [], null, today)).toEqual({ ...none, projectId: 'home' });
		expect(screenDefaults({ kind: 'project', id: 'home', sectionId: 'kitchen' }, [], null, today)).toEqual({
			...none,
			projectId: 'home',
			sectionId: 'kitchen',
		});
	});

	test('Tomorrow starts tomorrow, This week today or its heading day, and Calendar today or its tapped slot', () => {
		expect(screenDefaults({ kind: 'tomorrow' }, [], null, today)).toEqual({ ...none, date: '2026-10-15' });
		expect(screenDefaults({ kind: 'this-week' }, [], null, today)).toEqual({ ...none, date: today });
		expect(screenDefaults({ kind: 'this-week', date: '2026-10-17' }, [], null, today)).toEqual({
			...none,
			date: '2026-10-17',
		});
		expect(screenDefaults({ kind: 'calendar' }, [], null, today)).toEqual({ ...none, date: today });
		expect(screenDefaults({ kind: 'calendar', date: '2026-10-17' }, [], null, today)).toEqual({
			...none,
			date: '2026-10-17',
		});
		expect(screenDefaults({ kind: 'calendar', date: '2026-10-17', time: '14:30' }, [], null, today)).toEqual({
			...none,
			date: '2026-10-17',
			time: '14:30',
		});
	});

	test('a label starts with the label', () => {
		expect(screenDefaults({ kind: 'label', id: 'errands' }, [], null, today)).toEqual({
			...none,
			labelIds: ['errands'],
		});
	});

	test('a place starts at the place, as its earliest open task names it', () => {
		const tasks = [
			task('done', { location: rewe('Old name'), completedAt: 1 }),
			task('first', { location: rewe('Rewe') }),
			task('second', { location: rewe('Supermarket') }),
		];
		expect(screenDefaults({ kind: 'place', key: reweKey }, tasks, null, today)).toEqual({
			...none,
			location: rewe('Rewe'),
		});
	});

	test('an event starts on the event, as its earliest open task follows it', () => {
		const tasks = [task('first', { event: standup(15) }), task('second', { event: standup(5) })];
		expect(screenDefaults({ kind: 'event', id: 'standup' }, tasks, null, today)).toEqual({
			...none,
			event: standup(15),
		});
	});

	test('a place or event whose tasks are all done keeps the latest done copy', () => {
		const tasks = [
			task('older', { location: rewe('Old name'), event: standup(5), completedAt: 1 }),
			task('newer', { location: rewe('Rewe'), event: standup(0), completedAt: 2 }),
		];
		expect(screenDefaults({ kind: 'place', key: reweKey }, tasks, null, today)).toEqual({
			...none,
			location: rewe('Rewe'),
		});
		expect(screenDefaults({ kind: 'event', id: 'standup' }, tasks, null, today)).toEqual({
			...none,
			event: standup(0),
		});
	});

	test('a place or event no task holds starts bare', () => {
		expect(screenDefaults({ kind: 'place', key: reweKey }, [], null, today)).toEqual(none);
		expect(screenDefaults({ kind: 'event', id: 'standup' }, [], null, today)).toEqual(none);
	});

	test('a shared project or label the user can only view starts bare', () => {
		const space = {
			access: [granted('project', 'garden', 'view'), granted('label', 'weekend', 'view')],
			sections: [],
		};
		expect(screenDefaults({ kind: 'project', id: 'garden', sectionId: 'beds' }, [], space, today)).toEqual(none);
		expect(screenDefaults({ kind: 'label', id: 'weekend' }, [], space, today)).toEqual(none);
	});

	test('a shared project or label the user can edit starts on it', () => {
		const space = {
			access: [granted('project', 'garden', 'edit'), granted('label', 'weekend', 'edit')],
			sections: [],
		};
		expect(screenDefaults({ kind: 'project', id: 'garden' }, [], space, today)).toEqual({
			...none,
			projectId: 'garden',
		});
		expect(screenDefaults({ kind: 'label', id: 'weekend' }, [], space, today)).toEqual({
			...none,
			labelIds: ['weekend'],
		});
	});

	test('a project shared by one section starts in that section, and by several in none until one is picked', () => {
		const space = {
			access: [
				granted('project', 'house', 'view'),
				granted('section', 'kitchen', 'edit'),
				granted('project', 'garden', 'view'),
				granted('section', 'beds', 'edit'),
				granted('section', 'pond', 'edit'),
			],
			sections: [
				{ id: 'kitchen', projectId: 'house' },
				{ id: 'beds', projectId: 'garden' },
				{ id: 'pond', projectId: 'garden' },
			],
		};
		expect(screenDefaults({ kind: 'project', id: 'house' }, [], space, today)).toEqual({
			...none,
			projectId: 'house',
			sectionId: 'kitchen',
		});
		expect(screenDefaults({ kind: 'project', id: 'garden' }, [], space, today)).toEqual({
			...none,
			projectId: 'garden',
		});
	});
});

describe('canAddTo', () => {
	// Garden is shared to edit, Shed and the Weekend label to view, and Fence is a task shared to edit on its own, so
	// its project is in view only through it.
	const space = {
		access: [
			granted('project', 'garden', 'edit'),
			granted('section', 'beds', 'edit'),
			granted('project', 'shed', 'view'),
			granted('label', 'weekend', 'view'),
			granted('task', 'fence', 'edit'),
			granted('project', 'fence-project', 'view'),
			granted('project', 'house', 'view'),
			granted('section', 'kitchen', 'edit'),
			granted('section', 'attic', 'view'),
		],
		sections: [
			{ id: 'beds', projectId: 'garden' },
			{ id: 'kitchen', projectId: 'house' },
			{ id: 'attic', projectId: 'house' },
		],
	};

	test('the user’s own lists and the other screens always take a task', () => {
		expect(canAddTo({ kind: 'project', id: 'home' }, null)).toBe(true);
		expect(canAddTo({ kind: 'inbox' }, space)).toBe(true);
		expect(canAddTo(null, space)).toBe(true);
	});

	test('a shared project or label takes a task only when its access row says edit', () => {
		expect(canAddTo({ kind: 'project', id: 'garden' }, space)).toBe(true);
		expect(canAddTo({ kind: 'project', id: 'garden', sectionId: 'beds' }, space)).toBe(true);
		expect(canAddTo({ kind: 'project', id: 'shed' }, space)).toBe(false);
		expect(canAddTo({ kind: 'label', id: 'weekend' }, space)).toBe(false);
		expect(canAddTo({ kind: 'project', id: 'fence-project' }, space)).toBe(false);
	});

	test('a section shared to edit takes a task though its project is view only, and its view-only sibling takes none', () => {
		expect(canAddTo({ kind: 'project', id: 'house', sectionId: 'kitchen' }, space)).toBe(true);
		expect(canAddTo({ kind: 'project', id: 'house', sectionId: 'attic' }, space)).toBe(false);
	});

	test('a project shared by its sections takes a task while one of them is shared to edit', () => {
		expect(canAddTo({ kind: 'project', id: 'house' }, space)).toBe(true);
		const viewOnly = { ...space, access: space.access.filter(row => row.entityId !== 'kitchen') };
		expect(canAddTo({ kind: 'project', id: 'house' }, viewOnly)).toBe(false);
	});

	test('a list the rows do not name takes none', () => {
		expect(canAddTo({ kind: 'project', id: 'unknown' }, space)).toBe(false);
		expect(canAddTo({ kind: 'label', id: 'unknown' }, space)).toBe(false);
	});
});

describe('landingSection', () => {
	const space = {
		access: [
			granted('project', 'garden', 'edit'),
			granted('project', 'house', 'view'),
			granted('section', 'kitchen', 'edit'),
			granted('project', 'shed', 'view'),
			granted('section', 'bench', 'edit'),
			granted('section', 'rack', 'edit'),
			granted('section', 'loft', 'view'),
		],
		sections: [
			{ id: 'kitchen', projectId: 'house' },
			{ id: 'bench', projectId: 'shed' },
			{ id: 'rack', projectId: 'shed' },
			{ id: 'loft', projectId: 'shed' },
		],
	};

	test('a task lands anywhere in the user’s own project and in one shared to edit', () => {
		expect(landingSection('home', null, null)).toEqual({ sectionId: null, missing: false });
		expect(landingSection('garden', null, space)).toEqual({ sectionId: null, missing: false });
		expect(landingSection(null, null, space)).toEqual({ sectionId: null, missing: false });
	});

	test('a task in a project shared by one section lands in it without a pick', () => {
		expect(landingSection('house', null, space)).toEqual({ sectionId: 'kitchen', missing: false });
	});

	test('a task in a project shared by several sections keeps a picked one and needs one picked otherwise', () => {
		expect(landingSection('shed', 'rack', space)).toEqual({ sectionId: 'rack', missing: false });
		expect(landingSection('shed', null, space)).toEqual({ sectionId: null, missing: true });
		expect(landingSection('shed', 'loft', space)).toEqual({ sectionId: null, missing: true });
	});
});

describe('screenHolds', () => {
	test('Inbox and Calendar hold dated tasks from any project', () => {
		expect(
			screenHolds({ kind: 'inbox' }, task('a', { due: { date: today, time: null }, projectId: 'home' }), today),
		).toBe(true);
		expect(screenHolds({ kind: 'inbox' }, task('b'), today)).toBe(false);
		expect(
			screenHolds({ kind: 'calendar' }, task('a', { due: { date: today, time: '10:00' }, projectId: 'home' }), today),
		).toBe(true);
		expect(screenHolds({ kind: 'calendar' }, task('b'), today)).toBe(false);
	});

	test('Tomorrow holds tomorrow, and This week every day through Sunday', () => {
		const on = (date: DateKey) => task(date, { due: { date, time: null } });
		expect(screenHolds({ kind: 'tomorrow' }, on('2026-10-15'), today)).toBe(true);
		expect(screenHolds({ kind: 'tomorrow' }, on(today), today)).toBe(false);
		expect(screenHolds({ kind: 'this-week' }, on('2026-10-01'), today)).toBe(true);
		expect(screenHolds({ kind: 'this-week' }, on('2026-10-18'), today)).toBe(true);
		expect(screenHolds({ kind: 'this-week' }, on('2026-10-19'), today)).toBe(false);
		expect(screenHolds({ kind: 'this-week' }, task('undated'), today)).toBe(false);
	});

	test('No date holds undated tasks in no project', () => {
		expect(screenHolds({ kind: 'no-date' }, task('a'), today)).toBe(true);
		expect(screenHolds({ kind: 'no-date' }, task('b', { projectId: 'home' }), today)).toBe(false);
		expect(screenHolds({ kind: 'no-date' }, task('c', { due: { date: today, time: null } }), today)).toBe(false);
	});

	test('a project, label, place, or event holds the tasks it lists', () => {
		const t = task('a', { projectId: 'home', labelIds: ['errands'], location: rewe('Rewe'), event: standup(0) });
		expect(screenHolds({ kind: 'project', id: 'home' }, t, today)).toBe(true);
		expect(screenHolds({ kind: 'project', id: 'work' }, t, today)).toBe(false);
		expect(screenHolds({ kind: 'label', id: 'errands' }, t, today)).toBe(true);
		expect(screenHolds({ kind: 'place', key: reweKey }, t, today)).toBe(true);
		expect(screenHolds({ kind: 'place', key: '0.0000,0.0000' }, t, today)).toBe(false);
		expect(screenHolds({ kind: 'event', id: 'standup' }, t, today)).toBe(true);
	});

	test('Completed and no screen hold no new task', () => {
		expect(screenHolds({ kind: 'completed' }, task('a'), today)).toBe(false);
		expect(screenHolds(null, task('a'), today)).toBe(false);
	});
});

describe('reusedDefaults', () => {
	test('keeps where the task went and drops its date and priority', () => {
		const saved = task('a', {
			projectId: 'home',
			sectionId: 'kitchen',
			labelIds: ['errands', 'calls'],
			location: rewe('Rewe'),
			due: { date: today, time: '09:00' },
			priority: 1,
		});
		expect(reusedDefaults(saved, [], null)).toEqual({
			projectId: 'home',
			sectionId: 'kitchen',
			labelIds: ['errands', 'calls'],
			location: rewe('Rewe'),
			event: null,
			date: null,
			time: null,
		});
	});

	test('a saved place goes back among the labels', () => {
		const place = label('l-rewe', { place: { address: null, latitude: 52.5, longitude: 13.4, radius: 150 } });
		const saved = task('a', { labelIds: ['errands'], location: rewe('rewe') });
		expect(reusedDefaults(saved, [place], null).labelIds).toEqual(['errands', 'l-rewe']);
	});

	test('keeps the event', () => {
		expect(reusedDefaults(task('a', { event: standup(0) }), [], null).event).toEqual(standup(0));
	});

	test('takes the date of the sheet or screen, not the task', () => {
		const saved = task('a', { projectId: 'home', due: { date: '2026-10-20', time: null } });
		expect(reusedDefaults(saved, [], '2026-10-15').date).toBe('2026-10-15');
	});
});

describe('addedScreen', () => {
	const tomorrow = { date: '2026-10-15' as DateKey, time: null };

	test('nothing moves when the open screen shows the new task', () => {
		expect(addedScreen({ kind: 'inbox' }, task('a', { due: tomorrow }), [], today)).toBeNull();
		expect(addedScreen({ kind: 'project', id: 'home' }, task('a', { projectId: 'home' }), [], today)).toBeNull();
	});

	test('a saved place’s label screen shows the tasks at the place', () => {
		const place = label('l-rewe', { place: { address: null, latitude: 52.5, longitude: 13.4, radius: 150 } });
		const atPlace = task('a', { location: rewe('Rewe') });
		expect(addedScreen({ kind: 'label', id: 'l-rewe' }, atPlace, [place], today)).toBeNull();
		expect(addedScreen({ kind: 'label', id: 'l-rewe' }, atPlace, [], today)).toEqual({ kind: 'no-date' });
	});

	test('elsewhere the task shows in its project, else Inbox with a day or No date without one', () => {
		expect(addedScreen({ kind: 'no-date' }, task('a', { projectId: 'home', due: tomorrow }), [], today)).toEqual({
			kind: 'project',
			id: 'home',
		});
		expect(addedScreen({ kind: 'no-date' }, task('a', { due: tomorrow }), [], today)).toEqual({ kind: 'inbox' });
		expect(addedScreen({ kind: 'inbox' }, task('a'), [], today)).toEqual({ kind: 'no-date' });
		expect(addedScreen(null, task('a'), [], today)).toEqual({ kind: 'no-date' });
	});
});

describe('addedName', () => {
	test('names a project, or the fixed list', () => {
		expect(addedName({ kind: 'project', id: 'home' }, [project('home', { name: 'Home' })])).toBe('Home');
		expect(addedName({ kind: 'project', id: 'gone' }, [])).toBe('its project');
		expect(addedName({ kind: 'inbox' }, [])).toBe('Inbox');
		expect(addedName({ kind: 'no-date' }, [])).toBe('No date');
	});
});

describe('screen paths', () => {
	const every: screens.Screen[] = [
		{ kind: 'inbox' },
		{ kind: 'tomorrow' },
		{ kind: 'this-week' },
		{ kind: 'calendar' },
		{ kind: 'no-date' },
		{ kind: 'completed' },
		{ kind: 'project', id: 'p1' },
		{ kind: 'label', id: 'l1' },
		{ kind: 'place', key: '52.5000,13.4000' },
		{ kind: 'event', id: 'ev/1 2' },
	];

	test('every screen’s path parses back to it', () => {
		for (const screen of every) expect(screens.screenOfPath(screens.screenPath(screen))).toEqual(screen);
	});

	test('paths that list no tasks are no screen', () => {
		for (const path of ['/', '/s/abc', '/projects', '/projects/', '/projects/a/b', '/settings'])
			expect(screens.screenOfPath(path)).toBeNull();
	});

	test('a notification opens its list, or its task over Inbox', () => {
		expect(screens.notificationHref(null)).toBe('/inbox');
		expect(screens.notificationHref({ kind: 'task', id: 't 1' })).toBe('/inbox?task=t%201');
		expect(screens.notificationHref({ kind: 'place', id: '52.5,13.4' })).toBe('/places/52.5%2C13.4');
		expect(screens.notificationHref({ kind: 'project', id: 'p1' })).toBe('/projects/p1');
	});
});

describe('listedScreen', () => {
	test('a saved place’s label screen lists the place, and any other screen itself', () => {
		const place = label('l-rewe', { place: { address: null, latitude: 52.5, longitude: 13.4, radius: 150 } });
		expect(listedScreen({ kind: 'label', id: 'l-rewe' }, [place])).toEqual({ kind: 'place', key: reweKey });
		expect(listedScreen({ kind: 'label', id: 'calls' }, [place, label('calls')])).toEqual({
			kind: 'label',
			id: 'calls',
		});
		expect(listedScreen({ kind: 'inbox' }, [place])).toEqual({ kind: 'inbox' });
		expect(listedScreen(null, [place])).toBeNull();
	});
});
