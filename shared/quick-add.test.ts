import { expect } from 'bun:test';
import * as quickAdd from './quick-add.ts';
import type { ParseOptions } from './quick-add.ts';
import type { Label } from './task.ts';
import { describe, recorded, test } from './vectors/record.ts';

const parseQuickAdd = recorded('quick-add', quickAdd.parseQuickAdd);

// Wednesday, October 14 2026, 10:00 local time.
const now = new Date(2026, 9, 14, 10, 0);
const projects = [
	{ id: 'p-home', name: 'Home', order: 0, icon: null, createdAt: 0 },
	{ id: 'p-side', name: 'Side Project', order: 0, icon: null, createdAt: 0 },
];
const labels: Label[] = [
	{ id: 'l-calls', name: 'calls', color: 'gray', place: null, priority: null, createdAt: 0 },
	{ id: 'l-waiting', name: 'Waiting', color: 'gray', place: null, priority: null, createdAt: 0 },
	{ id: 'l-deep', name: 'deep work', color: 'gray', place: null, priority: null, createdAt: 0 },
	{ id: 'l-tom', name: 'tom', color: 'gray', place: null, priority: null, createdAt: 0 },
];
const parse = (input: string, options: Partial<ParseOptions> = {}) =>
	parseQuickAdd(input, { now, projects, labels, ...options });

test('token ranges are UTF-16 offsets past accents and emoji', () => {
	const parsed = parse('Café ☕ réunion tomorrow 9am 🎉 p1');
	expect(parsed.title).toBe('Café ☕ réunion 🎉');
	expect(parsed.tokens).toEqual([
		{ kind: 'due', start: 15, end: 27, text: 'tomorrow 9am' },
		{ kind: 'priority', start: 31, end: 33, text: 'p1' },
	]);
});

describe('the example from the brief', () => {
	test('call mom tomorrow 5pm remind me 30m before', () => {
		const parsed = parse('call mom tomorrow 5pm remind me 30m before');
		expect(parsed.title).toBe('call mom');
		expect(parsed.due).toEqual({ date: '2026-10-15', time: '17:00' });
		expect(parsed.reminders).toEqual([{ kind: 'before', minutes: 30 }]);
		expect(parsed.tokens).toEqual([
			{ kind: 'due', start: 9, end: 21, text: 'tomorrow 5pm' },
			{ kind: 'reminder', start: 22, end: 42, text: 'remind me 30m before' },
		]);
	});
});

describe('due dates', () => {
	test.each([
		['Pay rent today', '2026-10-14', null],
		['Pay rent tonight at 9pm', '2026-10-14', '21:00'],
		['Pay rent tomorrow', '2026-10-15', null],
		['Pay rent fri', '2026-10-16', null],
		['Pay rent on monday', '2026-10-19', null],
		['Pay rent next week', '2026-10-19', null],
		['Pay rent next friday', '2026-10-23', null],
		['Pay rent in 3 days', '2026-10-17', null],
		['Pay rent in 2 weeks', '2026-10-28', null],
		['Pay rent oct 20', '2026-10-20', null],
		['Pay rent 3rd november', '2026-11-03', null],
		['Pay rent jan 5', '2027-01-05', null],
		['Pay rent at 5:30pm', '2026-10-14', '17:30'],
		['Pay rent 17:45', '2026-10-14', '17:45'],
		['Pay rent at noon', '2026-10-14', '12:00'],
		['Pay rent 9am fri', '2026-10-16', '09:00'],
		['Pay rent fri at 12am', '2026-10-16', '00:00'],
	])('%s', (input, date, time) => {
		const parsed = parse(input);
		expect(parsed.title).toBe('Pay rent');
		expect<unknown>(parsed.due).toEqual({ date, time });
	});

	test('the last date phrase wins, so a leading date word stays in the title', () => {
		const parsed = parse('Today task today');
		expect(parsed.title).toBe('Today task');
		expect(parsed.due).toEqual({ date: '2026-10-14', time: null });
	});

	test('date words inside other words stay in the title', () => {
		const parsed = parse('Fix monitor and update todays notes');
		expect(parsed.title).toBe('Fix monitor and update todays notes');
		expect(parsed.due).toBe(null);
	});

	test('an impossible date or time stays in the title', () => {
		const parsed = parse('Buy gift feb 30 at 13pm');
		expect(parsed.title).toBe('Buy gift feb 30 at 13pm');
		expect(parsed.due).toBe(null);
	});

	test('feb 29 without a year is the next leap day, and a year under 1000 stays text', () => {
		expect(parse('Leap party feb 29')).toMatchObject({ title: 'Leap party', due: { date: '2028-02-29', time: null } });
		expect(parse('Leap party feb 29', { now: new Date(2028, 2, 1, 10, 0) }).due).toEqual({
			date: '2032-02-29',
			time: null,
		});
		expect(parse('Pay rent 1/2/0050')).toMatchObject({ title: 'Pay rent 1/2/0050', due: null });
	});
});

describe('priority', () => {
	test.each([
		['File taxes p1', 1],
		['File taxes P2', 2],
		['File taxes p3', 3],
		['File taxes p4', 4],
		['File taxes !!!', 1],
		['File taxes !!', 2],
		['File taxes urgent', 1],
		['Urgent file taxes', 1],
		['File taxes important', 2],
	])('%s', (input, priority) => {
		const parsed = parse(input);
		expect<unknown>(parsed.priority).toBe(priority);
		expect(parsed.title.toLowerCase()).toBe('file taxes');
	});

	test('a single bang and p5 are title text', () => {
		const parsed = parse('Ship it ! p5');
		expect(parsed.title).toBe('Ship it ! p5');
		expect(parsed.priority).toBe(null);
	});

	test('bangs attached to a word are title text', () => {
		const parsed = parse('Wow!! nice');
		expect(parsed.title).toBe('Wow!! nice');
		expect(parsed.priority).toBe(null);
	});

	test('the last priority wins and earlier ones stay in the title', () => {
		const parsed = parse('p2 Review deck p1');
		expect(parsed.priority).toBe(1);
		expect(parsed.title).toBe('p2 Review deck');
	});
});

describe('reminders', () => {
	test.each([
		['remind me 1 hour before', 60],
		['remind me 2h before', 120],
		['remind me 45 minutes before', 45],
		['remind me 1 day before', 1440],
		['remind 10 min before', 10],
	])('%s', (phrase, minutes) => {
		const parsed = parse(`Dentist fri 3pm ${phrase}`);
		expect(parsed.title).toBe('Dentist');
		expect(parsed.due).toEqual({ date: '2026-10-16', time: '15:00' });
		expect(parsed.reminders).toEqual([{ kind: 'before', minutes }]);
	});

	test('an absolute reminder time lands on the due date', () => {
		const parsed = parse('Dentist fri 3pm remind me at 1pm');
		expect(parsed.reminders).toEqual([{ kind: 'at', date: '2026-10-16', time: '13:00' }]);
	});

	test('an absolute reminder without a due date lands today', () => {
		const parsed = parse('Water plants remind me at 6pm');
		expect(parsed.title).toBe('Water plants');
		expect(parsed.due).toBe(null);
		expect(parsed.reminders).toEqual([{ kind: 'at', date: '2026-10-14', time: '18:00' }]);
	});

	test('an absolute reminder time lands on a due date set outside the text', () => {
		const parsed = parse('Call mom remind me at 9am', { due: { date: '2026-10-15', time: null } });
		expect(parsed.due).toBe(null);
		expect(parsed.reminders).toEqual([{ kind: 'at', date: '2026-10-15', time: '09:00' }]);
	});

	test('a due date in the text beats the one set outside it', () => {
		const parsed = parse('Call mom fri remind me at 9am', { due: { date: '2026-10-15', time: null } });
		expect(parsed.reminders).toEqual([{ kind: 'at', date: '2026-10-16', time: '09:00' }]);
	});

	test('a reminder date without a time defaults to 9am', () => {
		const parsed = parse('Renew passport remind me next monday');
		expect(parsed.reminders).toEqual([{ kind: 'at', date: '2026-10-19', time: '09:00' }]);
	});

	test('reminder dates do not become the due date', () => {
		const parsed = parse('Book flights remind me tomorrow 9am');
		expect(parsed.due).toBe(null);
		expect(parsed.reminders).toEqual([{ kind: 'at', date: '2026-10-15', time: '09:00' }]);
	});

	test('several reminders are all kept', () => {
		const parsed = parse('Launch oct 20 10am remind me 1 day before remind me 15m before');
		expect(parsed.title).toBe('Launch');
		expect(parsed.reminders).toEqual([
			{ kind: 'before', minutes: 1440 },
			{ kind: 'before', minutes: 15 },
		]);
	});
});

describe('projects', () => {
	test('a known project is assigned case-insensitively', () => {
		const parsed = parse('Fix sink #home');
		expect(parsed.title).toBe('Fix sink');
		expect(parsed.projectId).toBe('p-home');
		expect(parsed.tokens).toEqual([{ kind: 'project', start: 9, end: 14, text: '#home' }]);
	});

	test('multi-word project names match', () => {
		const parsed = parse('Write docs #Side Project tomorrow');
		expect(parsed.title).toBe('Write docs');
		expect(parsed.projectId).toBe('p-side');
		expect(parsed.due).toEqual({ date: '2026-10-15', time: null });
	});

	test('a project name with regex characters matches literally', () => {
		const car = { id: 'p-car', name: 'Car (2) [old]', order: 0, icon: null, createdAt: 0 };
		const parsed = parse('Fix brakes #car (2) [old] fri', { projects: [...projects, car] });
		expect(parsed.title).toBe('Fix brakes');
		expect(parsed.projectId).toBe('p-car');
		expect(parsed.tokens[0]).toEqual({ kind: 'project', start: 11, end: 25, text: '#car (2) [old]' });
	});

	test('an unknown project stays in the title', () => {
		const parsed = parse('Fix sink #garage');
		expect(parsed.title).toBe('Fix sink #garage');
		expect(parsed.projectId).toBe(null);
	});
});

describe('sections', () => {
	const section = (id: string, name: string, projectId: string) => ({
		id,
		projectId,
		name,
		order: 0,
		counter: 'quiet' as const,
		createdAt: 0,
	});
	const sections = [
		section('s-home-later', 'Later', 'p-home'),
		section('s-home-next', 'Next up', 'p-home'),
		section('s-side-later', 'later', 'p-side'),
	];

	test('`/name` picks a section of the typed project, case-insensitively', () => {
		const parsed = parse('Fix sink #Home /later fri', { sections });
		expect([parsed.title, parsed.projectId, parsed.sectionId]).toEqual(['Fix sink', 'p-home', 's-home-later']);
		expect(parsed.tokens).toEqual([
			{ kind: 'project', start: 9, end: 14, text: '#Home' },
			{ kind: 'section', start: 15, end: 21, text: '/later' },
			{ kind: 'due', start: 22, end: 25, text: 'fri' },
		]);
		expect(parse('Ship /Later #side project', { sections }).sectionId).toBe('s-side-later');
		expect(parse('Plan /next up', { sections, projectId: 'p-home' }).sectionId).toBe('s-home-next');
	});

	test('without a project, a section of the project set outside the text, else none', () => {
		const parsed = parse('Fix sink /next up', { sections, projectId: 'p-home' });
		expect([parsed.title, parsed.projectId, parsed.sectionId]).toEqual(['Fix sink', null, 's-home-next']);
		expect(parse('Fix sink /later', { sections }).title).toBe('Fix sink /later');
	});

	test('a section of another project, a slash inside a word, and a path stay text', () => {
		expect(parse('Fix sink #Home /someday', { sections }).title).toBe('Fix sink /someday');
		expect(parse('Pick and/later tomorrow', { sections, projectId: 'p-home' }).title).toBe('Pick and/later');
		expect(parse('Clean /later/cache', { sections, projectId: 'p-home' }).sectionId).toBe(null);
	});
});

describe('saved places', () => {
	const gym: Label = {
		id: 'l-gym',
		name: 'gym',
		color: 'green',
		place: { address: null, latitude: 52.5, longitude: 13.4, radius: 300 },
		priority: null,
		createdAt: 0,
	};
	const home: Label = { ...gym, id: 'l-home', name: 'Home', place: { ...gym.place!, latitude: 52.6, radius: 500 } };
	const withPlaces = { labels: [...labels, gym, home] };

	test('`@name` of a saved place sets the place, arriving there, not a label', () => {
		const parsed = parse('Water plants @home @calls tomorrow', withPlaces);
		expect(parsed.title).toBe('Water plants');
		expect(parsed.labelIds).toEqual(['l-calls']);
		expect(parsed.location).toEqual({
			name: 'Home',
			address: null,
			latitude: 52.6,
			longitude: 13.4,
			radius: 500,
			trigger: 'arrive',
		});
		expect(parsed.tokens.map(t => [t.kind, t.text])).toEqual([
			['place', '@home'],
			['label', '@calls'],
			['due', 'tomorrow'],
		]);
	});

	test('a task has one place, so the last saved place typed wins, like a project', () => {
		const parsed = parse('Stretch @gym @Home', withPlaces);
		expect(parsed.title).toBe('Stretch @gym');
		expect(parsed.location?.name).toBe('Home');
	});

	test('no saved place leaves the place unset', () => {
		expect(parse('Ping @calls').location).toBeNull();
	});
});

describe('labels', () => {
	test('every known label is assigned, case-insensitively and in any project', () => {
		const parsed = parse('Call plumber @Calls #home @waiting');
		expect(parsed.title).toBe('Call plumber');
		expect(parsed.labelIds).toEqual(['l-calls', 'l-waiting']);
		expect(parsed.projectId).toBe('p-home');
		expect(parsed.tokens).toEqual([
			{ kind: 'label', start: 13, end: 19, text: '@Calls' },
			{ kind: 'project', start: 20, end: 25, text: '#home' },
			{ kind: 'label', start: 26, end: 34, text: '@waiting' },
		]);
	});

	test('a label at the start, a multi-word label, and a repeated label', () => {
		const parsed = parse('@deep work Write spec @calls fri @CALLS');
		expect(parsed.title).toBe('Write spec');
		expect(parsed.labelIds).toEqual(['l-deep', 'l-calls']);
		expect(parsed.due).toEqual({ date: '2026-10-16', time: null });
	});

	test('a label named like a date word is a label, not a date', () => {
		const parsed = parse('Lunch @tom');
		expect(parsed.labelIds).toEqual(['l-tom']);
		expect(parsed.due).toBe(null);
	});

	test.each([
		['Email bob@calls.com', 'Email bob@calls.com'],
		['Ask x@calls', 'Ask x@calls'],
		['Reply @calls.com', 'Reply @calls.com'],
		['Reply to @callsign', 'Reply to @callsign'],
		['Ping @garage', 'Ping @garage'],
		['Thank you@calls', 'Thank you@calls'],
	])('%p stays text', (input, title) => {
		const parsed = parse(input);
		expect(parsed.title).toBe(title);
		expect(parsed.labelIds).toEqual([]);
		expect(parsed.tokens).toEqual([]);
	});

	test.each(['Ask @tomorrow', 'Ping @5pm', 'DM @p1', 'Ping @urgent', 'Meet @fri'].map(input => [input] as const))(
		'a handle in %p never reads as a date or priority',
		input => {
			const parsed = parse(input);
			expect(parsed.title).toBe(input);
			expect(parsed.tokens).toEqual([]);
		},
	);

	test('a trailing comma or period still ends the label', () => {
		expect(parse('Call mom @calls, then dad').labelIds).toEqual(['l-calls']);
		expect(parse('Call mom @calls.').labelIds).toEqual(['l-calls']);
	});

	test('with no labels, @words stay text', () => {
		expect(parse('Call @calls', { labels: [] }).title).toBe('Call @calls');
	});
});

describe('shorthands', () => {
	test.each([
		['5m', '2026-10-14', '10:05'],
		['5min', '2026-10-14', '10:05'],
		['5mins', '2026-10-14', '10:05'],
		['5 mins', '2026-10-14', '10:05'],
		['in 5m', '2026-10-14', '10:05'],
		['in 30', '2026-10-14', '10:30'],
		['in 30 minutes', '2026-10-14', '10:30'],
		['2h', '2026-10-14', '12:00'],
		['2hr', '2026-10-14', '12:00'],
		['2hrs', '2026-10-14', '12:00'],
		['2 hrs', '2026-10-14', '12:00'],
		['in 2 hours', '2026-10-14', '12:00'],
		['in 15h', '2026-10-15', '01:00'],
		['2d', '2026-10-16', null],
		['1w', '2026-10-21', null],
		['2wk', '2026-10-28', null],
		['3mo', '2027-01-14', null],
		['in 3 months', '2027-01-14', null],
		['in 1 year', '2027-10-14', null],
		['2d 5pm', '2026-10-16', '17:00'],
		['tom', '2026-10-15', null],
		['tmr', '2026-10-15', null],
		['tmrw', '2026-10-15', null],
		['tom 9am', '2026-10-15', '09:00'],
		['5p', '2026-10-14', '17:00'],
		['5pm', '2026-10-14', '17:00'],
		['5 pm', '2026-10-14', '17:00'],
		['5:30p', '2026-10-14', '17:30'],
		['11a', '2026-10-14', '11:00'],
		['17:30', '2026-10-14', '17:30'],
		['1730', '2026-10-14', '17:30'],
		['at 2030', '2026-10-14', '20:30'],
		['fri 5p', '2026-10-16', '17:00'],
		['mon', '2026-10-19', null],
		['tue', '2026-10-20', null],
		['wed', '2026-10-14', null],
		['thu', '2026-10-15', null],
		['sat', '2026-10-17', null],
		['sun', '2026-10-18', null],
		['next fri', '2026-10-23', null],
		['nxt fri', '2026-10-23', null],
		['tonight', '2026-10-14', '20:00'],
		['eod', '2026-10-14', '17:00'],
		['eow', '2026-10-16', '17:00'],
		['noon', '2026-10-14', '12:00'],
		['midnight', '2026-10-15', '00:00'],
		['10/15', '2026-10-15', null],
		['15/10', '2026-10-15', null],
		['10/13', '2027-10-13', null],
		['3/4', '2027-03-04', null],
		['10/15/2027', '2027-10-15', null],
		['15 oct', '2026-10-15', null],
		['oct 15', '2026-10-15', null],
		['the 15th', '2026-10-15', null],
		['the 13th', '2026-11-13', null],
		['on the 31st', '2026-10-31', null],
	])('Pay rent %s', (phrase, date, time) => {
		const parsed = parse(`Pay rent ${phrase}`);
		expect(parsed.title).toBe('Pay rent');
		expect<unknown>(parsed.due).toEqual({ date, time });
	});
});

describe('a time with no day', () => {
	test.each([
		['9am', '2026-10-15', '09:00'],
		['9:59am', '2026-10-15', '09:59'],
		['10am', '2026-10-14', '10:00'],
		['10:01am', '2026-10-14', '10:01'],
		['wed 9am', '2026-10-14', '09:00'],
	])('%s lands on the next time it comes around unless a day is typed', (phrase, date, time) => {
		expect<unknown>(parse(`Stretch ${phrase}`).due).toEqual({ date, time });
	});

	test('a time alone keeps the date set outside the text', () => {
		const parsed = parse('Call mom 9am', { due: { date: '2026-10-16', time: null } });
		expect(parsed.due).toEqual({ date: '2026-10-16', time: '09:00' });
	});

	test.each([
		['2026-10-14', '9am', '2026-10-15', '09:00'],
		['2026-10-14', '11am', '2026-10-14', '11:00'],
		['2026-10-10', '9am', '2026-10-15', '09:00'],
		['2026-10-10', '11am', '2026-10-14', '11:00'],
	])('a time alone on the outside date %s never lands in the past: %s', (outside, phrase, date, time) => {
		expect<unknown>(parse(`Call mom ${phrase}`, { due: { date: outside, time: null } }).due).toEqual({ date, time });
	});

	test('a typed day keeps a past time even with a date set outside the text', () => {
		const parsed = parse('Call mom today 9am', { due: { date: '2026-10-14', time: null } });
		expect(parsed.due).toEqual({ date: '2026-10-14', time: '09:00' });
	});

	test('a repeat on the outside date moves past a time that has passed', () => {
		const parsed = parse('Water plants every day 9am', { due: { date: '2026-10-14', time: null } });
		expect(parsed.due).toEqual({ date: '2026-10-15', time: '09:00' });
	});

	test('an absolute reminder time that has passed lands tomorrow', () => {
		const parsed = parse('Water plants remind me at 9am');
		expect(parsed.reminders).toEqual([{ kind: 'at', date: '2026-10-15', time: '09:00' }]);
	});
});

describe('dates with a month name', () => {
	test.each([
		['October 20', '2026-10-20', null],
		['OCT 20', '2026-10-20', null],
		['october 3rd', '2027-10-03', null],
		['Dec. 25', '2026-12-25', null],
		['Sept. 30', '2027-09-30', null],
		['sept 30th', '2027-09-30', null],
		['20th of October', '2026-10-20', null],
		['the 1st of December', '2026-12-01', null],
		['on the 3rd of november', '2026-11-03', null],
		['October the 20th', '2026-10-20', null],
		['20th of October, 2027', '2027-10-20', null],
		['Monday, October 19', '2026-10-19', null],
		['tue oct 20', '2026-10-20', null],
		['Oct 19, 10am', '2026-10-19', '10:00'],
		['October 20th, 2027, 3pm', '2027-10-20', '15:00'],
		['October 2nd at 3pm', '2027-10-02', '15:00'],
		['3pm, Oct 20', '2026-10-20', '15:00'],
	])('Pay rent %s', (phrase, date, time) => {
		const parsed = parse(`Pay rent ${phrase}`);
		expect(parsed.title).toBe('Pay rent');
		expect<unknown>(parsed.due).toEqual({ date, time });
	});

	test('punctuation after a removed date stays on the title', () => {
		expect(parse('Pay rent October 20th.').title).toBe('Pay rent.');
		expect(parse('Call mom tomorrow, then buy milk').title).toBe('Call mom, then buy milk');
	});

	test('a month name that is not a date stays text', () => {
		expect(parse('Book flights for December').due).toBeNull();
		expect(parse('Read chapter 3 of may').title).toBe('Read chapter 3 of may');
	});

	test('a month name date spoken with commas parses', () => {
		const parsed = parse('Dentist on Monday, October 19th, at 3pm.', { spoken: true });
		expect(parsed.title).toBe('Dentist.');
		expect(parsed.due).toEqual({ date: '2026-10-19', time: '15:00' });
	});

	test('a month name date with no such day stays text', () => {
		expect(parse('Party the 30th of february').due).toBeNull();
	});
});

describe('a bare hour after at', () => {
	test.each([
		['Dentist November 3rd at 10', '2026-11-03', '10:00'],
		['Dentist November 3rd at 7', '2026-11-03', '07:00'],
		['Dentist November 3rd at 11', '2026-11-03', '11:00'],
		['Dentist November 3rd at 12', '2026-11-03', '12:00'],
		['Dentist November 3rd at 1', '2026-11-03', '13:00'],
		['Dentist November 3rd at 6', '2026-11-03', '18:00'],
		['Dentist November 3rd at 18', '2026-11-03', '18:00'],
		['Dentist at 10 tomorrow', '2026-10-15', '10:00'],
		['Dentist at 3 on fri', '2026-10-16', '15:00'],
		['Dentist tomorrow at 9', '2026-10-15', '09:00'],
		['Dentist at 3', '2026-10-14', '15:00'],
		['Dentist at 9', '2026-10-15', '09:00'],
		['Dentist at 10 the third of May', '2027-05-03', '10:00'],
		['Dentist at 4 in 2 days', '2026-10-16', '16:00'],
	])('%s', (input, date, time) => {
		const parsed = parse(input);
		expect(parsed.title).toBe('Dentist');
		expect<unknown>(parsed.due).toEqual({ date, time });
	});

	test('a bare hour after at keeps a following phrase', () => {
		const parsed = parse('Dentist at 9, bring forms p1');
		expect(parsed.title).toBe('Dentist, bring forms');
		expect(parsed.due).toEqual({ date: '2026-10-15', time: '09:00' });
		expect(parsed.priority).toBe(1);
	});

	test('a bare hour reads the same when spoken', () => {
		const parsed = parse('Dentist November 3rd at 10.', { spoken: true });
		expect(parsed.title).toBe('Dentist.');
		expect(parsed.due).toEqual({ date: '2026-11-03', time: '10:00' });
	});

	test.each([
		['Look at 3 options', 'Look at 3 options', null],
		['Look at 3 on the list', 'Look at 3 on the list', null],
		['Meet at 3 in the lobby', 'Meet at 3 in the lobby', null],
		['Look at 3 every time', 'Look at 3 every time', null],
		['Arrive at 10 Downing', 'Arrive at 10 Downing', null],
		['Score at 10.5', 'Score at 10.5', null],
		['Sell at 10%', 'Sell at 10%', null],
		['Meet at 24', 'Meet at 24', null],
		['Meet at 0', 'Meet at 0', null],
		['Dentist November 3rd 10', 'Dentist 10', { date: '2026-11-03', time: null }],
	])('%s keeps the number as text', (input, title, due) => {
		const parsed = parse(input);
		expect(parsed.title).toBe(title);
		expect<unknown>(parsed.due).toEqual(due);
	});
});

describe('spelled-out day numbers', () => {
	test.each([
		['October twentieth', '2026-10-20'],
		['October Twentieth', '2026-10-20'],
		['Oct twenty-first', '2026-10-21'],
		['October twenty first', '2026-10-21'],
		['October thirty-first', '2026-10-31'],
		['November the third', '2026-11-03'],
		['the third of May', '2027-05-03'],
		['first of December', '2026-12-01'],
		['the twelfth of November, 2027', '2027-11-12'],
		['October twentieth, 2027', '2027-10-20'],
		['Monday, October nineteenth', '2026-10-19'],
		['May first', '2027-05-01'],
	])('Pay rent %s', (phrase, date) => {
		const parsed = parse(`Pay rent ${phrase}`);
		expect(parsed.title).toBe('Pay rent');
		expect<unknown>(parsed.due).toEqual({ date, time: null });
	});

	test('a spelled-out day takes a time', () => {
		const parsed = parse('Dentist October twentieth at 3pm');
		expect(parsed.title).toBe('Dentist');
		expect(parsed.due).toEqual({ date: '2026-10-20', time: '15:00' });
	});

	test('a spelled-out day reads when spoken', () => {
		const parsed = parse('Dentist on the third of May, 2027, at 10am.', { spoken: true });
		expect(parsed.title).toBe('Dentist.');
		expect(parsed.due).toEqual({ date: '2027-05-03', time: '10:00' });
	});

	test.each([
		['Party February thirtieth', 'Party February thirtieth'],
		['We may first need a plan', 'We may first need a plan'],
		['They march second', 'They march second'],
		['Finish the first May draft', 'Finish the first May draft'],
		['Second May meeting', 'Second May meeting'],
	])('%s stays text', (input, title) => {
		const parsed = parse(input);
		expect(parsed.title).toBe(title);
		expect(parsed.due).toBeNull();
	});
});

describe('the day of this month in words', () => {
	test.each([
		['the fifteenth', '2026-10-15', null],
		['on the twenty-first', '2026-10-21', null],
		['the thirty-first', '2026-10-31', null],
		['the thirteenth', '2026-11-13', null],
		['the fifteenth at 9am', '2026-10-15', '09:00'],
		['the 1st of the month', '2026-11-01', null],
		['the first of the month', '2026-11-01', null],
		['the 20th of the month at 3pm', '2026-10-20', '15:00'],
		['the twentieth of the month', '2026-10-20', null],
		['the fifteenth p1', '2026-10-15', null],
	])('Pay rent %s', (phrase, date, time) => {
		const parsed = parse(`Pay rent ${phrase}`);
		expect(parsed.title).toBe('Pay rent');
		expect<unknown>(parsed.due).toEqual({ date, time });
	});

	test.each([
		['Pick the third option'],
		['Read the fifth chapter'],
		['Take the second left'],
		['Take the first May train'],
	])('an ordinal before an ordinary word stays text: %s', input => {
		const parsed = parse(input);
		expect(parsed.title).toBe(input);
		expect(parsed.due).toBeNull();
	});

	test('it reads when spoken', () => {
		expect(parse('Pay rent on the fifteenth.', { spoken: true }).due).toEqual({ date: '2026-10-15', time: null });
	});
});

describe('bare numeric day-of-month ordinals', () => {
	test.each([
		['1st', '2026-11-01', null],
		['2nd', '2026-11-02', null],
		['3rd', '2026-11-03', null],
		['14th', '2026-10-14', null],
		['15th', '2026-10-15', null],
		['21st', '2026-10-21', null],
		['22nd', '2026-10-22', null],
		['23rd', '2026-10-23', null],
		['25th', '2026-10-25', null],
		['31st', '2026-10-31', null],
		['on 25th', '2026-10-25', null],
		['25th of the month', '2026-10-25', null],
		['on 25th of the month', '2026-10-25', null],
		['25th 10a', '2026-10-25', '10:00'],
		['25th at 10am', '2026-10-25', '10:00'],
		['25th at 10', '2026-10-25', '10:00'],
		['25th @ 3pm', '2026-10-25', '15:00'],
		['25th noon', '2026-10-25', '12:00'],
		['25th, 10a', '2026-10-25', '10:00'],
		['10a 25th', '2026-10-25', '10:00'],
		['at 10 25th', '2026-10-25', '10:00'],
		['at 10 on 25th', '2026-10-25', '10:00'],
		['25th p1', '2026-10-25', null],
		['25th urgent', '2026-10-25', null],
		['25th #Home', '2026-10-25', null],
		['25th @calls', '2026-10-25', null],
		['25th remind me 30m before', '2026-10-25', null],
		['25th r5m', '2026-10-25', null],
		['25th every week', '2026-10-25', null],
		['25th every 2w', '2026-10-25', null],
		['25th every 12 months', '2026-10-25', null],
		['the 25th every 12 months', '2026-10-25', null],
		['25th monthly', '2026-10-25', null],
		['monthly on 25th', '2026-10-25', null],
	])('a bare day-of-month ordinal parses as the next occurrence: Pay rent %s', (phrase, date, time) => {
		const parsed = parse(`Pay rent ${phrase}`);
		expect(parsed.title).toBe('Pay rent');
		expect<unknown>(parsed.due).toEqual({ date, time });
	});

	test('a bare ordinal combines with a trailing time and priority into one due token', () => {
		const onDec5 = parse('Schedule 1k wire for pan 25th 10a p1', { now: new Date(2026, 11, 5, 14, 43) });
		expect(onDec5.title).toBe('Schedule 1k wire for pan');
		expect(onDec5.due).toEqual({ date: '2026-12-25', time: '10:00' });
		expect(onDec5.priority).toBe(1);
		expect(onDec5.tokens).toEqual([
			{ kind: 'due', start: 25, end: 33, text: '25th 10a' },
			{ kind: 'priority', start: 34, end: 36, text: 'p1' },
		]);
		expect(parse('Schedule 1k wire for pan 25th 10a p1', { now: new Date(2026, 11, 25, 14, 0) }).due).toEqual({
			date: '2026-12-25',
			time: '10:00',
		});
		expect(parse('Schedule 1k wire for pan 25th 10a p1', { now: new Date(2026, 11, 28, 14, 0) }).due).toEqual({
			date: '2027-01-25',
			time: '10:00',
		});
	});

	test('a bare ordinal rolls to the next month that has that day, and stays text past 9999', () => {
		expect(parse('Pay rent 30th', { now: new Date(2027, 1, 1, 10, 0) }).due).toEqual({
			date: '2027-03-30',
			time: null,
		});
		expect(parse('Pay rent 29th', { now: new Date(2027, 1, 1, 10, 0) }).due).toEqual({
			date: '2027-03-29',
			time: null,
		});
		expect(parse('Pay rent 29th', { now: new Date(2028, 1, 1, 10, 0) }).due).toEqual({
			date: '2028-02-29',
			time: null,
		});
		expect(parse('Pay rent 31st', { now: new Date(2026, 10, 5, 10, 0) }).due).toEqual({
			date: '2026-12-31',
			time: null,
		});
		expect(parse('Pay rent 1st', { now: new Date(9999, 11, 20, 10, 0) })).toMatchObject({
			title: 'Pay rent 1st',
			due: null,
		});
	});

	test.each([
		['Pay rent 0th'],
		['Pay rent 32nd'],
		['Pay rent 99th'],
		['Pay rent 100th'],
		['Pay rent 1th'],
		['Pay rent 2th'],
		['Pay rent 3th'],
		['Pay rent 11st'],
		['Pay rent 12nd'],
		['Pay rent 13rd'],
		['Pay rent 25st'],
		['Pay rent 05th'],
		['Pay rent the 32nd'],
		['Pay rent the 25st'],
	])('an out-of-range or mismatched ordinal stays text: %s', input => {
		const parsed = parse(input);
		expect(parsed.title).toBe(input);
		expect(parsed.due).toBeNull();
	});

	test('an invalid ordinal never swallows a following time', () => {
		expect(parse('Check 32nd 10a')).toMatchObject({
			title: 'Check 32nd',
			due: { date: '2026-10-14', time: '10:00' },
		});
		expect(parse('Check 25st 10a')).toMatchObject({
			title: 'Check 25st',
			due: { date: '2026-10-14', time: '10:00' },
		});
	});

	test.each([
		['Review 2nd draft'],
		['Win 1st place'],
		['Go to 3rd floor'],
		['Read 5th chapter'],
		['Read the 5th chapter'],
		['Fix the 2nd floor bathroom'],
		['Celebrate 25th anniversary'],
		['Meet on 5th Ave'],
		['Meet on 3rd St'],
		['Try 1st time'],
		['1st of all buy milk'],
		['Win 1st at nationals'],
		['3rd-party API'],
		['Trip 10th-15th'],
		['Compare 1st/2nd'],
		['Read 2nd daily standup'],
		['Buy 1st sun hat'],
		['Meet 1st Tom'],
		['Look at 3 on 2nd floor'],
		['Meet 5th Monday'],
		['Meet 1st Monday'],
		['Party 30th of February!'],
		['Check 1st every 2 apples'],
	])('an ordinal in prose, a compound, or before a bare weekday stays text: %s', input => {
		const parsed = parse(input);
		expect(parsed.title).toBe(input);
		expect(parsed.due).toBeNull();
		expect(parsed.recurrence).toBeNull();
	});

	test('a prose ordinal leaves a trailing bare ordinal date intact', () => {
		const parsed = parse('Review 2nd draft 25th 10a p1', { now: new Date(2026, 11, 5, 14, 43) });
		expect(parsed.title).toBe('Review 2nd draft');
		expect(parsed.due).toEqual({ date: '2026-12-25', time: '10:00' });
		expect(parsed.priority).toBe(1);
	});

	test('a bare ordinal works with leading punctuation, reminders, month dates, repeats, and speech', () => {
		expect(parse('25th, pay rent')).toMatchObject({ title: 'pay rent', due: { date: '2026-10-25', time: null } });
		expect(parse('Pay rent remind me 25th 10am')).toMatchObject({
			title: 'Pay rent',
			due: null,
			reminders: [{ kind: 'at', date: '2026-10-25', time: '10:00' }],
		});
		expect(parse('Flight Dec 25th to NYC')).toMatchObject({
			title: 'Flight to NYC',
			due: { date: '2026-12-25', time: null },
		});
		expect(parse('Pay rent every 3rd noon')).toMatchObject({
			title: 'Pay rent',
			recurrence: { interval: 1, unit: 'month', day: 3 },
			due: { date: '2026-11-03', time: '12:00' },
		});
		expect(parse('Pay rent every 3rd urgent')).toMatchObject({
			title: 'Pay rent',
			recurrence: { interval: 1, unit: 'month', day: 3 },
			priority: 1,
		});
		expect(parse('Every month on the 20th pay rent')).toMatchObject({
			title: 'pay rent',
			recurrence: { interval: 1, unit: 'month', day: 20 },
			due: { date: '2026-10-20', time: null },
		});
		expect(parse('Meet 5th Monday 9am')).toMatchObject({
			title: 'Meet 5th Monday',
			due: { date: '2026-10-15', time: '09:00' },
		});
		expect(parse('Pay rent 25th 10am', { spoken: true })).toMatchObject({
			title: 'Pay rent',
			due: { date: '2026-10-25', time: '10:00' },
		});
		expect(parse('Check 1st urgent email', { spoken: true })).toMatchObject({
			title: 'Check 1st urgent email',
			due: null,
			priority: null,
		});
	});
});

describe('the nth weekday of a month', () => {
	test.each([
		['the 1st Monday', '2026-11-02', null],
		['the first Monday', '2026-11-02', null],
		['the 2nd Wednesday', '2026-10-14', null],
		['the 3rd Mon', '2026-10-19', null],
		['the fourth thursday', '2026-10-22', null],
		['the last Friday', '2026-10-30', null],
		['on the last Friday', '2026-10-30', null],
		['the first Monday of the month', '2026-11-02', null],
		['the first Monday of November', '2026-11-02', null],
		['the 1st Monday of October', '2027-10-04', null],
		['the last Friday of December', '2026-12-25', null],
		['the 1st Monday at 3pm', '2026-11-02', '15:00'],
		['the last fri p1', '2026-10-30', null],
	])('Meet %s', (phrase, date, time) => {
		const parsed = parse(`Meet ${phrase}`);
		expect(parsed.title).toBe('Meet');
		expect<unknown>(parsed.due).toEqual({ date, time });
		expect(parsed.recurrence).toBeNull();
	});

	test.each([
		['Meet the 5th Monday'],
		['Meet the fifth Friday'],
		['Plan the first Monday meeting'],
		['Swap the last Friday shift'],
	])('stays text: %s', input => {
		const parsed = parse(input);
		expect(parsed.title).toBe(input);
		expect(parsed.due).toBeNull();
	});

	test('a date that would land after 9999 stays text', () => {
		const parsed = parse('Meet the 1st Monday', { now: new Date(9999, 11, 20, 10, 0) });
		expect(parsed.title).toBe('Meet the 1st Monday');
		expect(parsed.due).toBeNull();
	});
});

describe('@ before a time means at', () => {
	test.each([
		['Meet Oct 2 @ 3pm', '2027-10-02', '15:00'],
		['Meet tomorrow @ 3pm', '2026-10-15', '15:00'],
		['Meet @ 3pm tomorrow', '2026-10-15', '15:00'],
		['Meet @ 3pm', '2026-10-14', '15:00'],
		['Meet Oct 2 @ 3', '2027-10-02', '15:00'],
		['Meet fri @ 2030', '2026-10-16', '20:30'],
	])('%s', (input, date, time) => {
		const parsed = parse(input);
		expect(parsed.title).toBe('Meet');
		expect<unknown>(parsed.due).toEqual({ date, time });
	});

	test('a weekday list @ a time repeats', () => {
		const parsed = parse('Gym mon wed fri @ 7am');
		expect(parsed.title).toBe('Gym');
		expect(parsed.recurrence).toEqual({ interval: 1, unit: 'week', days: [1, 3, 5] });
		expect(parsed.due).toEqual({ date: '2026-10-16', time: '07:00' });
	});

	test('@ before a word is still a label', () => {
		const parsed = parse('Meet @calls Oct 2 @ 3pm');
		expect(parsed.title).toBe('Meet');
		expect(parsed.labelIds).toEqual(['l-calls']);
		expect(parsed.due).toEqual({ date: '2027-10-02', time: '15:00' });
	});

	test('@ with no time after it stays text', () => {
		expect(parse('Meet @ the park').title).toBe('Meet @ the park');
		expect(parse('Meet @3pm').title).toBe('Meet @3pm');
	});
});

describe('dates with a year', () => {
	test.each([
		['Jun 21 2027', '2027-06-21'],
		['May 23, 2027', '2027-05-23'],
		['21 june 2027', '2027-06-21'],
		['15th october, 2028', '2028-10-15'],
		['Dec 4', '2026-12-04'],
		['Oct 22', '2026-10-22'],
		['Oct 13', '2027-10-13'],
	])('Renew passport %s', (phrase, date) => {
		const parsed = parse(`Renew passport ${phrase}`);
		expect(parsed.title).toBe('Renew passport');
		expect<unknown>(parsed.due).toEqual({ date, time: null });
	});

	test('a year and a time both apply', () => {
		expect(parse('Flight Jun 21 2027 11am').due).toEqual({ date: '2027-06-21', time: '11:00' });
	});

	test('a time after at still reads as a time, not a year', () => {
		expect(parse('Dinner oct 15 at 2030').due).toEqual({ date: '2026-10-15', time: '20:30' });
	});

	test('a year without a month and day stays text', () => {
		const parsed = parse('Order 2027 calendars');
		expect(parsed.due).toBeNull();
		expect(parsed.title).toBe('Order 2027 calendars');
	});

	test('the last day of 9999 still reads as a date', () => {
		expect(parse('Far off 2912156d').due).toEqual({ date: '9999-12-31', time: null });
	});

	test.each([
		['Nudged task 2912157d'],
		['Nudged task 3929284d'],
		['Nudged task 99999999999999999999d'],
		['Nudged task in 8000 years'],
		['Nudged task 99999999999999w'],
		['Nudged task 9999999999h'],
		['Nudged task remind me in 99999999999999999999 days'],
	])('a date past the year 9999 stays text: %s', input => {
		const parsed = parse(input);
		expect(parsed.title).toBe(input);
		expect(parsed.due).toBeNull();
		expect(parsed.reminders).toEqual([]);
	});
});

describe('recurrence', () => {
	test.each([
		['every day', 1, 'day', '2026-10-14', null],
		['daily', 1, 'day', '2026-10-14', null],
		['weekly', 1, 'week', '2026-10-14', null],
		['monthly', 1, 'month', '2026-10-14', null],
		['yearly', 1, 'year', '2026-10-14', null],
		['every week', 1, 'week', '2026-10-14', null],
		['every mon', 1, 'week', '2026-10-19', null],
		['every monday', 1, 'week', '2026-10-19', null],
		['every 2d', 2, 'day', '2026-10-14', null],
		['every 2 weeks', 2, 'week', '2026-10-14', null],
		['every 3mo', 3, 'month', '2026-10-14', null],
		['every other week', 2, 'week', '2026-10-14', null],
		['every other Tuesday', 2, 'week', '2026-10-20', null],
		['every other wed', 2, 'week', '2026-10-14', null],
		['every other tue 9am', 2, 'week', '2026-10-20', '09:00'],
		['every day 5pm', 1, 'day', '2026-10-14', '17:00'],
		['every day 9am', 1, 'day', '2026-10-15', '09:00'],
		['every 2d at 9am', 2, 'day', '2026-10-16', '09:00'],
		['every wed 9am', 1, 'week', '2026-10-21', '09:00'],
		['9am every mon', 1, 'week', '2026-10-19', '09:00'],
		['every fri oct 30', 1, 'week', '2026-10-30', null],
		['every weekday', 1, 'weekday', '2026-10-14', null],
		['every workday', 1, 'weekday', '2026-10-14', null],
		['weekdays', 1, 'weekday', '2026-10-14', null],
		['every weekday 9am', 1, 'weekday', '2026-10-15', '09:00'],
		['every March 2nd 11 am', 1, 'year', '2027-03-02', '11:00'],
		['every May 13 11 am', 1, 'year', '2027-05-13', '11:00'],
		['every 2nd march', 1, 'year', '2027-03-02', null],
		['every March second', 1, 'year', '2027-03-02', null],
		['every march second', 1, 'year', '2027-03-02', null],
		['every October twenty-first 9am', 1, 'year', '2026-10-21', '09:00'],
		['every Dec the twenty fifth', 1, 'year', '2026-12-25', null],
		['every third of May', 1, 'year', '2027-05-03', null],
		['every 1st of December', 1, 'year', '2026-12-01', null],
		['every oct 14', 1, 'year', '2026-10-14', null],
		['every oct 14 9am', 1, 'year', '2027-10-14', '09:00'],
		['every dec 25', 1, 'year', '2026-12-25', null],
	])('Water plants %s', (phrase, interval, unit, date, time) => {
		const parsed = parse(`Water plants ${phrase}`);
		expect(parsed.title).toBe('Water plants');
		expect<unknown>(parsed.recurrence).toEqual({ interval, unit });
		expect<unknown>(parsed.due).toEqual({ date, time });
	});

	test('an earlier repeat stays in the title and the last one sets the first date', () => {
		const parsed = parse('Water every mon every fri');
		expect(parsed.title).toBe('Water every mon');
		expect(parsed.recurrence).toEqual({ interval: 1, unit: 'week' });
		expect(parsed.due).toEqual({ date: '2026-10-16', time: null });
	});

	test('a repeat without a weekday starts on the date set outside the text', () => {
		const parsed = parse('Water plants every week', { due: { date: '2026-10-20', time: '08:00' } });
		expect(parsed.due).toEqual({ date: '2026-10-20', time: '08:00' });
	});

	test('a weekday repeat keeps its weekday over the date set outside the text', () => {
		const parsed = parse('Water plants every mon', { due: { date: '2026-10-14', time: null } });
		expect(parsed.due).toEqual({ date: '2026-10-19', time: null });
	});

	test('a weekday repeat typed on a weekend starts on Monday', () => {
		const parsed = parse('Standup every weekday 9am', { now: new Date(2026, 9, 17, 8, 0) });
		expect(parsed.recurrence).toEqual({ interval: 1, unit: 'weekday' });
		expect(parsed.due).toEqual({ date: '2026-10-19', time: '09:00' });
	});

	test('a weekday repeat at a passed time on a Friday moves to Monday', () => {
		expect(parse('Standup every weekday 9am', { now: new Date(2026, 9, 16, 10, 0) }).due).toEqual({
			date: '2026-10-19',
			time: '09:00',
		});
	});

	test.each([
		['gym mon wed fri 7am', [1, 3, 5], '2026-10-16', '07:00'],
		['gym 7am mon wed fri', [1, 3, 5], '2026-10-16', '07:00'],
		['gym mon wed fri at 11am', [1, 3, 5], '2026-10-14', '11:00'],
		['gym every mon, wed', [1, 3], '2026-10-14', null],
		['gym every mon and fri', [1, 5], '2026-10-16', null],
		['gym every mon, wed, and fri', [1, 3, 5], '2026-10-14', null],
		['gym every Mon & Thu', [1, 4], '2026-10-15', null],
		['gym every monday, wednesday, friday 7am', [1, 3, 5], '2026-10-16', '07:00'],
		['gym every fri mon', [1, 5], '2026-10-16', null],
		['gym tue/thu', [2, 4], '2026-10-15', null],
		['gym tue / thu 6pm', [2, 4], '2026-10-15', '18:00'],
		['gym sat sun 9am', [6, 0], '2026-10-17', '09:00'],
		['gym every sat and sun', [6, 0], '2026-10-17', null],
		['gym mon, wed and fri at 6pm', [1, 3, 5], '2026-10-14', '18:00'],
	] as const)('%s repeats on a weekday set', (input, days, date, time) => {
		const parsed = parse(input);
		expect(parsed.title).toBe('gym');
		expect<unknown>(parsed.recurrence).toEqual({ interval: 1, unit: 'week', days });
		expect<unknown>(parsed.due).toEqual({ date, time });
	});

	test.each([
		['gym every other mon and fri 7am', '07:00'],
		['gym every other mon and fri', null],
	])('%s repeats every two weeks', (input, time) => {
		const parsed = parse(input);
		expect(parsed.title).toBe('gym');
		expect<unknown>(parsed.recurrence).toEqual({ interval: 2, unit: 'week', days: [1, 5] });
		expect<unknown>(parsed.due).toEqual({ date: '2026-10-16', time });
	});

	test('each other before a weekday is reciprocal, not a repeat', () => {
		const parsed = parse('Call each other Tuesday');
		expect(parsed.title).toBe('Call each other');
		expect(parsed.recurrence).toBeNull();
		expect(parsed.due).toEqual({ date: '2026-10-20', time: null });
	});

	test.each([
		['every mon wed workout', [1, 3]],
		['7am mon wed workout', [1, 3]],
		['tue/wed workout', [2, 3]],
		['every fri, sat workout', [5, 6]],
	] as const)('%s keeps its last weekday before an ordinary word', (input, days) => {
		const parsed = parse(input);
		expect(parsed.title).toBe('workout');
		expect<unknown>(parsed.recurrence).toEqual({ interval: 1, unit: 'week', days });
	});

	test('a weekday list that names one day is a plain weekly repeat', () => {
		expect(parse('gym every mon, monday').recurrence).toEqual({ interval: 1, unit: 'week' });
	});

	test('a typed date moves to the first listed weekday on or after it', () => {
		expect(parse('gym every mon, wed oct 20').due).toEqual({ date: '2026-10-21', time: null });
	});

	test('a weekday set keeps its first day over the date set outside the text', () => {
		const parsed = parse('gym tue/thu', { due: { date: '2026-10-14', time: '08:00' } });
		expect(parsed.due).toEqual({ date: '2026-10-15', time: null });
	});

	test('a weekday set and its time are separate tokens', () => {
		expect(parse('gym mon wed fri 7am').tokens).toEqual([
			{ kind: 'recurrence', start: 4, end: 15, text: 'mon wed fri' },
			{ kind: 'due', start: 16, end: 19, text: '7am' },
		]);
	});

	test.each(
		[
			'Discuss mon wed plan',
			'Discuss mon wed',
			'mon wed fri',
			'Compare sat, sun options',
			'Swap tue and thu shifts',
		].map(input => [input] as const),
	)('a bare weekday list without a time, every, or a slash stays text: %s', input => {
		const parsed = parse(input);
		expect(parsed.title).toBe(input);
		expect(parsed.due).toBe(null);
		expect(parsed.recurrence).toBe(null);
		expect(parsed.tokens).toEqual([]);
	});

	test('a single weekday next to a time is still a due date, not a repeat', () => {
		const parsed = parse('Lunch fri 12pm');
		expect(parsed.due).toEqual({ date: '2026-10-16', time: '12:00' });
		expect(parsed.recurrence).toBe(null);
	});

	test.each([['Party every feb 30'], ['Party every February thirtieth'], ['Party every thirty-first of April']])(
		'a yearly repeat on a day that does not exist stays text: %s',
		input => {
			const parsed = parse(input);
			expect(parsed.recurrence).toBeNull();
			expect(parsed.title).toBe(input);
		},
	);

	test('a capitalized every still reads a lowercase month', () => {
		const parsed = parse('Every march second water plants');
		expect(parsed.title).toBe('water plants');
		expect(parsed.recurrence).toEqual({ interval: 1, unit: 'year' });
		expect(parsed.due).toEqual({ date: '2027-03-02', time: null });
	});

	test('a spelled-out day before the month needs of', () => {
		const parsed = parse('Trip every second March');
		expect(parsed.recurrence).toBeNull();
		expect(parsed.title).toBe('Trip every second March');
	});

	test('the recurrence phrase is its own token', () => {
		expect(parse('Water plants every day 9am').tokens).toEqual([
			{ kind: 'recurrence', start: 13, end: 22, text: 'every day' },
			{ kind: 'due', start: 23, end: 26, text: '9am' },
		]);
	});
});

describe('monthly repeats on a day', () => {
	test.each([
		['every 3rd', 1, 3, '2026-11-03', null],
		['every 14th', 1, 14, '2026-10-14', null],
		['every 14th 9am', 1, 14, '2026-11-14', '09:00'],
		['every 31st', 1, 31, '2026-10-31', null],
		['every 15th of the month', 1, 15, '2026-10-15', null],
		['every fifteenth of the month', 1, 15, '2026-10-15', null],
		['every month on the 20th', 1, 20, '2026-10-20', null],
		['every month on the twentieth', 1, 20, '2026-10-20', null],
		['every month the 20th at 9am', 1, 20, '2026-10-20', '09:00'],
		['each month on the 1st', 1, 1, '2026-11-01', null],
		['monthly on the 5th', 1, 5, '2026-11-05', null],
		['every 2 months on the 31st', 2, 31, '2026-10-31', null],
		['every other month on the 1st', 2, 1, '2026-11-01', null],
		['every 3rd p1', 1, 3, '2026-11-03', null],
	])('Pay rent %s', (phrase, interval, day, date, time) => {
		const parsed = parse(`Pay rent ${phrase}`);
		expect(parsed.title).toBe('Pay rent');
		expect<unknown>(parsed.recurrence).toEqual({ interval, unit: 'month', day });
		expect<unknown>(parsed.due).toEqual({ date, time });
	});

	test('a day this month lacks starts on its last day', () => {
		const parsed = parse('Pay rent every 30th', { now: new Date(2027, 1, 10, 10, 0) });
		expect(parsed.recurrence).toEqual({ interval: 1, unit: 'month', day: 30 });
		expect(parsed.due).toEqual({ date: '2027-02-28', time: null });
	});

	test('a typed date moves to the next day of the repeat', () => {
		expect(parse('Pay rent every 3rd 10/20').due).toEqual({ date: '2026-11-03', time: null });
	});

	test('the day wins over the date set outside the text', () => {
		const parsed = parse('Pay rent every 3rd', { due: { date: '2026-10-20', time: '08:00' } });
		expect(parsed.due).toEqual({ date: '2026-11-03', time: null });
	});

	test.each([
		['Water plants every 3rd day'],
		['Rotate every 2nd week'],
		['Every second counts'],
		['Read every third chapter'],
		['Pay rent every 32nd'],
		['Pay rent every month on the 32nd'],
	])('%s does not repeat on a day of the month', input => {
		const parsed = parse(input);
		expect(parsed.recurrence).toBeNull();
		expect(parsed.title).toBe(input);
	});

	test.each([
		['Call every 5th Monday'],
		['Call every fifth Monday'],
		['Call every month on the 5th Monday'],
		['Call every 5th Monday 9am'],
	])('a 5th weekday stays text with no date: %s', input => {
		const parsed = parse(input);
		expect(parsed.recurrence).toBeNull();
		expect(parsed.title).toBe(input.replace(/ 9am$/, ''));
		expect(parsed.due).toEqual(input.endsWith('9am') ? { date: '2026-10-15', time: '09:00' } : null);
	});
});

describe('monthly repeats on the nth weekday', () => {
	test.each([
		['every 1st Monday', 1, 1, 1, '2026-11-02', null],
		['every 3rd Mon', 1, 3, 1, '2026-10-19', null],
		['every 2nd Wednesday', 1, 2, 3, '2026-10-14', null],
		['every 4th thu', 1, 4, 4, '2026-10-22', null],
		['every last Friday', 1, -1, 5, '2026-10-30', null],
		['every last fri 9am', 1, -1, 5, '2026-10-30', '09:00'],
		['every first Monday', 1, 1, 1, '2026-11-02', null],
		['every second Tuesday', 1, 2, 2, '2026-11-10', null],
		['every first Monday of the month', 1, 1, 1, '2026-11-02', null],
		['every last Friday of the month', 1, -1, 5, '2026-10-30', null],
		['every month on the 3rd Monday', 1, 3, 1, '2026-10-19', null],
		['every month on the last Friday', 1, -1, 5, '2026-10-30', null],
		['monthly on the first Monday', 1, 1, 1, '2026-11-02', null],
		['every 2 months on the 1st Monday', 2, 1, 1, '2026-11-02', null],
		['every other month on the last Sunday', 2, -1, 0, '2026-10-25', null],
		['every 3rd Monday p1', 1, 3, 1, '2026-10-19', null],
	])('Review budget %s', (phrase, interval, week, weekday, date, time) => {
		const parsed = parse(`Review budget ${phrase}`);
		expect(parsed.title).toBe('Review budget');
		expect<unknown>(parsed.recurrence).toEqual({ interval, unit: 'month', nth: { week, weekday } });
		expect<unknown>(parsed.due).toEqual({ date, time });
	});

	test('a typed date moves to the next such weekday', () => {
		expect(parse('Review budget every 3rd Monday 10/20').due).toEqual({ date: '2026-11-16', time: null });
	});

	test('a passed time today moves to next month', () => {
		const parsed = parse('Review budget every 2nd Wednesday 9am');
		expect(parsed.due).toEqual({ date: '2026-11-11', time: '09:00' });
	});
});

describe('a repeat never saves an invalid due date', () => {
	test('a huge monthly interval with a passed time stays text', () => {
		const parsed = parse('x every 99999999mo 9am');
		expect(parsed.title).toBe('x every 99999999mo');
		expect(parsed.recurrence).toBeNull();
		expect(parsed.due).toEqual({ date: '2026-10-15', time: '09:00' });
	});

	test.each([
		['Stretch every 1000 days'],
		['Stretch every 99999999mo'],
		['Stretch every 999999999999999999w'],
		['Stretch every 99999999999999999999 days'],
	])('an interval over the maximum stays text: %s', input => {
		const parsed = parse(input);
		expect(parsed.title).toBe(input);
		expect(parsed.recurrence).toBeNull();
		expect(parsed.due).toBeNull();
	});

	test('the largest interval repeats', () => {
		const parsed = parse('Stretch every 999 years 9am');
		expect(parsed.recurrence).toEqual({ interval: 999, unit: 'year' });
		expect(parsed.due).toEqual({ date: '3025-10-14', time: '09:00' });
	});

	test.each([
		['Renew every 15th', { interval: 1, unit: 'month', day: 15 }, { date: '9999-12-20', time: null }],
		[
			'Renew every 1st Monday',
			{ interval: 1, unit: 'month', nth: { week: 1, weekday: 1 } },
			{ date: '9999-12-20', time: null },
		],
		['Renew every year 9am', { interval: 1, unit: 'year' }, { date: '9999-12-20', time: '09:00' }],
	])('a repeat with no occurrence before 10000 starts today: %s', (input, recurrence, due) => {
		const parsed = parse(input, { now: new Date(9999, 11, 20, 10, 0) });
		expect<unknown>(parsed.recurrence).toEqual(recurrence);
		expect<unknown>(parsed.due).toEqual(due);
	});
});

describe('reminder shorthands', () => {
	test.each([
		['r5m', 5],
		['r30m', 30],
		['r1h', 60],
		['r2d', 2880],
		['r1w', 10_080],
		['remind 5m before', 5],
		['remind me 5 mins before', 5],
	])('%s', (phrase, minutes) => {
		const parsed = parse(`Dentist fri 3pm ${phrase}`);
		expect(parsed.title).toBe('Dentist');
		expect(parsed.due).toEqual({ date: '2026-10-16', time: '15:00' });
		expect(parsed.reminders).toEqual([{ kind: 'before', minutes }]);
	});
});

describe('ordinary words stay in the title', () => {
	test.each(
		[
			'Call Tom',
			'Call tom',
			'Tom birthday gift',
			'Email the report to tom',
			'Watch tom hanks movie',
			'Squeeze lemon',
			'Buy lemons and salmon',
			'Buy sun hat',
			'Fix the chair I sat on',
			'Get wed invitations printed',
			'Apt 5p buzzer is broken',
			'Deliver to 5p Baker St',
			'Room 1730 projector',
			'Pay $1730 deposit',
			'File taxes 2026',
			'2026 budget review',
			'Buy 50p coins',
			'Daily standup notes',
			'Weekly review',
			'Weekdays only gym',
			'Monopoly night',
			'Read 2.5h audiobook',
			'Momentum check',
			'Try ratio 15/14',
			'I sat and waited',
			'Sat and sun bathed',
			'Plan mon wed fri rota',
			'Read https://example.com/5m#Home',
			'Watch https://youtu.be/x?t=10m',
			'See https://x.com/@calls/status/1',
			'Check www.site.com/docs/monday-1pm',
			'Read [p1 notes](https://blog.dev/p1/every-day)',
		].map(input => [input] as const),
	)('%s', input => {
		const parsed = parse(input);
		expect(parsed.title).toBe(input);
		expect(parsed.due).toBe(null);
		expect(parsed.recurrence).toBe(null);
		expect(parsed.tokens).toEqual([]);
	});

	test('a name keeps its case while a later date still parses', () => {
		const parsed = parse('Lunch with Tom tom');
		expect(parsed.title).toBe('Lunch with Tom');
		expect(parsed.due).toEqual({ date: '2026-10-15', time: null });
	});

	test('phrases around a link still parse', () => {
		const parsed = parse('Read https://a.com/5pm #Home fri 9am');
		expect(parsed.title).toBe('Read https://a.com/5pm');
		expect(parsed.due).toEqual({ date: '2026-10-16', time: '09:00' });
		expect(parsed.projectId).toBe('p-home');
	});

	test('months never read as minutes', () => {
		expect(parse('Renew 3mo').due).toEqual({ date: '2027-01-14', time: null });
		expect(parse('Renew 3m').due).toEqual({ date: '2026-10-14', time: '10:03' });
	});
});

test('everything at once', () => {
	const parsed = parse('Submit report #Home fri 4pm p1 remind me 1h before');
	expect(parsed).toEqual({
		title: 'Submit report',
		due: { date: '2026-10-16', time: '16:00' },
		recurrence: null,
		priority: 1,
		reminders: [{ kind: 'before', minutes: 60 }],
		projectId: 'p-home',
		sectionId: null,
		labelIds: [],
		location: null,
		tokens: [
			{ kind: 'project', start: 14, end: 19, text: '#Home' },
			{ kind: 'due', start: 20, end: 27, text: 'fri 4pm' },
			{ kind: 'priority', start: 28, end: 30, text: 'p1' },
			{ kind: 'reminder', start: 31, end: 50, text: 'remind me 1h before' },
		],
	});
});

describe('spoken', () => {
	const spoken = (input: string) => parse(input, { spoken: true });

	test.each([
		['This is urgent call the bank', 'This is urgent call the bank'],
		['Important call the bank', 'Important call the bank'],
		['Call the bank !!!', 'Call the bank !!!'],
		['Call the bank !!', 'Call the bank !!'],
	])('priority words stay text: %s', (input, title) => {
		const parsed = spoken(input);
		expect(parsed.title).toBe(title);
		expect(parsed.priority).toBe(null);
	});

	test('a priority level still counts', () => {
		expect(spoken('Call the bank p2').priority).toBe(2);
	});

	test.each([['Call 1800 flowers'], ['Order 1730 widgets'], ['Call 1800 flowers tomorrow']])(
		'a bare four-digit number is not a time: %s',
		input => {
			const parsed = spoken(input);
			expect(parsed.due?.time ?? null).toBe(null);
		},
	);

	test('a four-digit time after at still counts', () => {
		expect(spoken('Leave at 1730').due).toEqual({ date: '2026-10-14', time: '17:30' });
	});

	test('a year after a date still counts', () => {
		expect(spoken('Meet June 21, 2027').due).toEqual({ date: '2027-06-21', time: null });
	});

	test.each([
		['Order 5M screws'],
		['Run 5m'],
		['Plank 2h'],
		['Rest 2d'],
		['Wait 1w'],
		['Plan 3mo'],
		['Study 5 mins'],
		['Split in 2 groups'],
		['Call mom r5m'],
		['Call mom remind me 30m before'],
	])('compact units do not apply: %s', input => {
		const parsed = spoken(input);
		expect(parsed.title).toBe(input);
		expect(parsed.due).toBe(null);
		expect(parsed.reminders).toEqual([]);
	});

	test.each([
		['in 10 minutes', { date: '2026-10-14', time: '10:10' }],
		['in 2 hours', { date: '2026-10-14', time: '12:00' }],
		['in 5 mins', { date: '2026-10-14', time: '10:05' }],
		['in 2 weeks', { date: '2026-10-28', time: null }],
	])('spelled-out units still count: %s', (phrase, due) => {
		expect(spoken(`Call mom ${phrase}`).due).toEqual(due);
	});

	test('reminders with spelled-out units still count', () => {
		expect(spoken('Call mom tomorrow 5pm remind me 30 minutes before').reminders).toEqual([
			{ kind: 'before', minutes: 30 },
		]);
	});

	test.each([
		["Review Tuesday's notes"],
		['Review Tuesday’s notes'],
		["Prep today's agenda"],
		["Read tomorrow's brief"],
	])('a day with apostrophe s stays text: %s', input => {
		const parsed = spoken(input);
		expect(parsed.title).toBe(input);
		expect(parsed.due).toBe(null);
	});

	test('an ordinal before a word is not a date', () => {
		const parsed = spoken('Read the 5th chapter');
		expect(parsed.title).toBe('Read the 5th chapter');
		expect(parsed.due).toBe(null);
	});

	test('an ordinal at the end is still a date', () => {
		expect(spoken('Pay rent on the 15th').due).toEqual({ date: '2026-10-15', time: null });
	});

	test('typed quick add keeps its shorthands', () => {
		const parsed = parse("Review Tuesday's notes urgent 5m");
		expect(parsed.priority).toBe(1);
		expect(parsed.due).toEqual({ date: '2026-10-14', time: '10:05' });
	});
});

describe('plain text', () => {
	test('reads no phrase, so the whole text is the title', () => {
		const parsed = parse('Standup  at 9am tomorrow #Home /Garden @calls p1 every mon remind me 5m before', {
			literal: true,
			sections: [{ id: 's-garden', projectId: 'p-home', name: 'Garden', order: 0, counter: 'quiet', createdAt: 0 }],
		});
		expect(parsed).toEqual({
			title: 'Standup at 9am tomorrow #Home /Garden @calls p1 every mon remind me 5m before',
			due: null,
			recurrence: null,
			priority: null,
			reminders: [],
			projectId: null,
			sectionId: null,
			labelIds: [],
			location: null,
			tokens: [],
		});
	});
});

describe('subtask lines', () => {
	const parseSubtask = recorded('quick-add', quickAdd.parseSubtask);

	test('read phrases but never a project', () => {
		const parsed = parseSubtask('Buy milk tomorrow p2 @calls #Home', { now, labels });
		expect(parsed.title).toBe('Buy milk #Home');
		expect(parsed.due).toEqual({ date: '2026-10-15', time: null });
		expect(parsed.priority).toBe(2);
		expect(parsed.labelIds).toEqual(['l-calls']);
		expect(parsed.projectId).toBeNull();
	});

	test('with their own plain text toggle on, keep the line as typed', () => {
		const parsed = parseSubtask('Buy milk  tomorrow p2 @calls', { now, labels, literal: true });
		expect(parsed).toEqual({
			title: 'Buy milk tomorrow p2 @calls',
			due: null,
			recurrence: null,
			priority: null,
			reminders: [],
			projectId: null,
			sectionId: null,
			labelIds: [],
			location: null,
			tokens: [],
		});
	});
});
