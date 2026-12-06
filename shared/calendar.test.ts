import { expect } from 'bun:test';
import * as calendar from './calendar.ts';
import type { Task } from './task.ts';
import type { TaskEvent } from './values.ts';
import { describe, recorded, test } from './vectors/record.ts';
import { task as base } from './testing.ts';

const weekStart = recorded('calendar', calendar.weekStart);
const weekStrip = recorded('calendar', calendar.weekStrip);
const calendarDays = recorded('calendar', calendar.calendarDays);
const stepCalendar = recorded('calendar', calendar.stepCalendar);
const calendarRangeTitle = recorded('calendar', calendar.calendarRangeTitle);
const timeToMinutes = recorded('calendar', calendar.timeToMinutes);
const minutesToTime = recorded('calendar', calendar.minutesToTime);
const snapMinutes = recorded('calendar', calendar.snapMinutes);
const floorMinutes = recorded('calendar', calendar.floorMinutes);
const minuteAtOffset = recorded('calendar', calendar.minuteAtOffset);
const slotTimeAtOffset = recorded('calendar', calendar.slotTimeAtOffset);
const canDragCalendarTask = recorded('calendar', calendar.canDragCalendarTask);
const calendarDropDue = recorded('calendar', calendar.calendarDropDue);
const calendarScrollMinute = recorded('calendar', calendar.calendarScrollMinute);
const calendarDayTasks = recorded('calendar', calendar.calendarDayTasks);
const calendarUnscheduled = recorded('calendar', calendar.calendarUnscheduled);
const calendarCandidates = recorded('calendar', calendar.calendarCandidates);
const layoutBlocks = recorded('calendar', calendar.layoutBlocks);

// Wednesday, October 14 2026.
const today = '2026-10-14';
const task = (id: string, fields: Partial<Task> = {}): Task => base(id, fields);

const standup: TaskEvent = {
	id: 'standup',
	title: 'Standup',
	allDay: false,
	series: false,
	edge: 'start',
	minutes: 0,
	// 2026-10-14 14:00:00 UTC = 10:00 America/New_York
	occurrences: [{ start: 1791986400000, end: 1791988200000, original: 1791986400000 }],
};

describe('calendar ranges', () => {
	test('weeks start on Monday across weekdays, Sundays, and month boundaries', () => {
		expect(weekStart('2026-10-14')).toBe('2026-10-12');
		expect(weekStart('2026-10-12')).toBe('2026-10-12');
		expect(weekStart('2026-10-18')).toBe('2026-10-12');
		expect(weekStart('2026-11-01')).toBe('2026-10-26');
		expect(weekStrip('2026-10-14')).toEqual([
			'2026-10-12',
			'2026-10-13',
			'2026-10-14',
			'2026-10-15',
			'2026-10-16',
			'2026-10-17',
			'2026-10-18',
		]);
	});

	test('each calendar span produces its visible day range and steps by its own stride', () => {
		expect(calendarDays(today, 'day')).toEqual(['2026-10-14']);
		expect(calendarDays(today, 'three-days')).toEqual(['2026-10-14', '2026-10-15', '2026-10-16']);
		expect(calendarDays(today, 'week')).toEqual(weekStrip(today));
		expect(stepCalendar(today, 'day', 1)).toBe('2026-10-15');
		expect(stepCalendar(today, 'day', -1)).toBe('2026-10-13');
		expect(stepCalendar(today, 'three-days', 1)).toBe('2026-10-17');
		expect(stepCalendar(today, 'week', -1)).toBe('2026-10-07');
	});

	test('range title names the single month, both months in a year, or both years across New Year', () => {
		expect(calendarRangeTitle(['2026-10-12', '2026-10-18'])).toBe('October 2026');
		expect(calendarRangeTitle(['2026-10-26', '2026-11-01'])).toBe('Oct – Nov 2026');
		expect(calendarRangeTitle(['2026-12-28', '2027-01-03'])).toBe('Dec 2026 – Jan 2027');
	});
});

describe('time math and snapping', () => {
	test('converts between TimeOfDay and minutes and clamps out-of-range values inside the day', () => {
		expect(timeToMinutes('00:00')).toBe(0);
		expect(timeToMinutes('14:30')).toBe(870);
		expect(timeToMinutes('23:59')).toBe(1439);
		expect(minutesToTime(0)).toBe('00:00');
		expect(minutesToTime(870)).toBe('14:30');
		expect(minutesToTime(-30)).toBe('00:00');
		expect(minutesToTime(1500)).toBe('23:59');
	});

	test('dragging snaps to 15-minute marks and tapping a slot floors to its 30-minute start', () => {
		expect(snapMinutes(52, 15)).toBe(45);
		expect(snapMinutes(53, 15)).toBe(60);
		expect(snapMinutes(-10, 15)).toBe(0);
		expect(snapMinutes(1439, 15)).toBe(1425);
		expect(floorMinutes(869, 30)).toBe(840);
		expect(floorMinutes(870, 30)).toBe(870);
		expect(floorMinutes(1439, 30)).toBe(1410);
		expect(minuteAtOffset(90, 60, 15)).toBe(90);
		expect(minuteAtOffset(98, 60, 15)).toBe(105);
		expect(slotTimeAtOffset(89, 60, 30)).toBe('01:00');
		expect(slotTimeAtOffset(90, 60, 30)).toBe('01:30');
	});

	test('drops on a time slot set a snapped time and drops on all-day clear the time', () => {
		expect(calendarDropDue('2026-10-15', 850)).toEqual({ date: '2026-10-15', time: '14:15' });
		expect(calendarDropDue('2026-10-15', null)).toEqual({ date: '2026-10-15', time: null });
	});

	test('event-anchored tasks cannot be dragged to reschedule while normal tasks can', () => {
		expect(canDragCalendarTask(task('plain'))).toBe(true);
		expect(canDragCalendarTask(task('ev', { event: standup }))).toBe(false);
	});

	test('scroll anchor lands one hour before now when viewing today and 7am otherwise', () => {
		expect(calendarScrollMinute(false, 840)).toBe(420);
		expect(calendarScrollMinute(true, 630)).toBe(540);
		expect(calendarScrollMinute(true, 30)).toBe(0);
		expect(calendarScrollMinute(true, 1380)).toBe(1080);
	});
});

describe('calendar task bucketing and plan tray', () => {
	const list: Task[] = [
		task('overdue-a', { due: { date: '2026-10-12', time: null }, priority: 2, createdAt: 1 }),
		task('overdue-b', { due: { date: '2026-10-13', time: '09:00' }, priority: 1, createdAt: 2 }),
		task('overdue-child', { parentId: 'overdue-a', due: { date: '2026-10-12', time: null }, createdAt: 3 }),
		task('all-day-p2', { due: { date: today, time: null }, priority: 2, createdAt: 4 }),
		task('all-day-p1', { due: { date: today, time: null }, priority: 1, createdAt: 5 }),
		task('timed-late', { due: { date: today, time: '15:00' }, priority: 4, createdAt: 6 }),
		task('timed-early', { due: { date: today, time: '09:00' }, priority: 2, createdAt: 7 }),
		task('timed-subtask', { parentId: 'all-day-p1', due: { date: today, time: '11:30' }, priority: 3, createdAt: 8 }),
		task('event-task', { event: standup, priority: 4, createdAt: 9 }),
		task('tomorrow-task', { due: { date: '2026-10-15', time: '10:00' }, priority: 4, createdAt: 10 }),
		task('undated-inbox', { createdAt: 11 }),
		task('undated-proj', { projectId: 'work', createdAt: 12 }),
		task('undated-subtask', { parentId: 'undated-inbox', createdAt: 13 }),
		task('done-today', { due: { date: today, time: '08:00' }, completedAt: 100, createdAt: 14 }),
	];

	test('buckets all-day and timed tasks per day including timed subtasks and event tasks', () => {
		const days = calendarDayTasks(list, [today, '2026-10-15'], today);
		expect(days.map(d => [d.date, d.allDay.map(t => t.id), d.timed.map(t => t.id)])).toEqual([
			[today, ['all-day-p1', 'all-day-p2'], ['timed-early', 'event-task', 'timed-subtask', 'timed-late']],
			['2026-10-15', [], ['tomorrow-task']],
		]);
	});

	test('filters calendar day buckets by priority and creator when a filter is active', () => {
		const days = calendarDayTasks(list, [today], today, {
			filter: { people: null, priorities: [1, 2] },
			me: 'me',
		});
		expect(days[0]!.allDay.map(t => t.id)).toEqual(['all-day-p1', 'all-day-p2']);
		expect(days[0]!.timed.map(t => t.id)).toEqual(['timed-early']);
	});

	test('Plan tray lists overdue tasks oldest first and all undated top-level tasks newest first', () => {
		const plan = calendarUnscheduled(list, today);
		expect(plan.overdue.map(t => t.id)).toEqual(['overdue-a', 'overdue-b']);
		expect(plan.noDate.map(t => t.id)).toEqual(['undated-proj', 'undated-inbox']);
	});

	test('candidates include visible-day tasks, overdue tasks, and undated top-level tasks only', () => {
		const candidates = calendarCandidates(list, [today], today);
		expect(candidates.map(t => t.id)).toEqual([
			'overdue-a',
			'overdue-b',
			'overdue-child',
			'all-day-p2',
			'all-day-p1',
			'timed-late',
			'timed-early',
			'timed-subtask',
			'event-task',
			'undated-inbox',
			'undated-proj',
		]);
	});
});

describe('layoutBlocks', () => {
	test('adjacent blocks touching at an endpoint do not share columns', () => {
		expect(
			layoutBlocks([
				{ id: 'a', startMinute: 540, endMinute: 570, rank: 4 },
				{ id: 'b', startMinute: 570, endMinute: 600, rank: 4 },
			]),
		).toEqual([
			{ id: 'a', startMinute: 540, endMinute: 570, column: 0, columns: 1 },
			{ id: 'b', startMinute: 570, endMinute: 600, column: 0, columns: 1 },
		]);
	});

	test('overlapping blocks split into side-by-side columns with longer events placed left', () => {
		expect(
			layoutBlocks([
				{ id: 'task-1', startMinute: 600, endMinute: 630, rank: 4 },
				{ id: 'event-1', startMinute: 600, endMinute: 720, rank: 0 },
				{ id: 'task-2', startMinute: 630, endMinute: 660, rank: 4 },
				{ id: 'task-3', startMinute: 615, endMinute: 645, rank: 1 },
			]),
		).toEqual([
			{ id: 'event-1', startMinute: 600, endMinute: 720, column: 0, columns: 3 },
			{ id: 'task-1', startMinute: 600, endMinute: 630, column: 1, columns: 3 },
			{ id: 'task-3', startMinute: 615, endMinute: 645, column: 2, columns: 3 },
			{ id: 'task-2', startMinute: 630, endMinute: 660, column: 1, columns: 3 },
		]);
	});

	test('separate overlap clusters size their column counts independently', () => {
		expect(
			layoutBlocks([
				{ id: 'm1', startMinute: 540, endMinute: 600, rank: 0 },
				{ id: 'm2', startMinute: 555, endMinute: 585, rank: 4 },
				{ id: 'pm', startMinute: 840, endMinute: 870, rank: 4 },
			]),
		).toEqual([
			{ id: 'm1', startMinute: 540, endMinute: 600, column: 0, columns: 2 },
			{ id: 'm2', startMinute: 555, endMinute: 585, column: 1, columns: 2 },
			{ id: 'pm', startMinute: 840, endMinute: 870, column: 0, columns: 1 },
		]);
	});
});
