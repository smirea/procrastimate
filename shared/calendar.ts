import { z } from 'zod';
import { filterTasks } from './list-filters.ts';
import { taskSchema } from './model.ts';
import { compareIds } from './order.ts';
import {
	addDays,
	mondayIndex,
	toTimeOfDay,
	weekdayOf,
	type DateKey,
	type Due,
	type Task,
	type TimeOfDay,
} from './task.ts';
import { ancestorsIn, openTasks, scheduledDue } from './triggers.ts';
import { dateKeySchema } from './values.ts';
import { type DueFilter } from './views.ts';

/** Point-in-time tasks render as fixed-length blocks on the hourly timeline, since tasks carry no duration. */
export const CALENDAR_DEFAULT_BLOCK_MINUTES = 30;
/** Dragging a task on the timeline snaps to 15-minute increments. */
export const CALENDAR_SNAP_MINUTES = 15;
/** Tapping an empty timeline slot prefills quick add at the start of its 30-minute slot. */
export const CALENDAR_SLOT_MINUTES = 30;
/** Minimum rendered height in minutes for short calendar events so titles stay legible. */
export const CALENDAR_MIN_EVENT_MINUTES = 15;
/** Default timeline scroll anchor (7:00 AM) when today is not in the visible range. */
export const CALENDAR_DEFAULT_SCROLL_MINUTE = 7 * 60;

const DAY_MINUTES = 24 * 60;

const FULL_MONTHS = [
	'January',
	'February',
	'March',
	'April',
	'May',
	'June',
	'July',
	'August',
	'September',
	'October',
	'November',
	'December',
] as const;

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

export const calendarSpanSchema = z.enum(['day', 'three-days', 'week']).meta({ id: 'CalendarSpan' });
export type CalendarSpan = z.infer<typeof calendarSpanSchema>;

export const calendarBlockInputSchema = z
	.object({
		id: z.string(),
		startMinute: z.number().int(),
		endMinute: z.number().int(),
		rank: z.number().int(),
	})
	.meta({
		id: 'CalendarBlockInput',
		description: 'One timed item on a day timeline before column assignment. Lower `rank` sorts left on ties.',
	});
export type CalendarBlockInput = z.infer<typeof calendarBlockInputSchema>;

export const calendarBlockLayoutSchema = z
	.object({
		id: z.string(),
		startMinute: z.number().int(),
		endMinute: z.number().int(),
		column: z.number().int(),
		columns: z.number().int(),
	})
	.meta({
		id: 'CalendarBlockLayout',
		description: 'Column placement for a timed item on a day timeline.',
	});
export type CalendarBlockLayout = z.infer<typeof calendarBlockLayoutSchema>;

export const calendarDayTasksSchema = z
	.object({
		date: dateKeySchema,
		allDay: z.array(taskSchema),
		timed: z.array(taskSchema),
	})
	.meta({
		id: 'CalendarDayTasks',
		description: 'One day column on the calendar: untimed all-day tasks and timed tasks.',
	});
export type CalendarDayTasks = z.infer<typeof calendarDayTasksSchema>;

export const calendarUnscheduledSchema = z
	.object({
		overdue: z.array(taskSchema),
		noDate: z.array(taskSchema),
	})
	.meta({
		id: 'CalendarUnscheduled',
		description: 'Tasks awaiting scheduling in the calendar Plan tray: overdue tasks and undated top-level tasks.',
	});
export type CalendarUnscheduled = z.infer<typeof calendarUnscheduledSchema>;

/** Monday of the week containing `date`, matching ProcrastiMate's Monday-first weeks. */
export function weekStart(date: DateKey): DateKey {
	return addDays(date, -mondayIndex(weekdayOf(date)));
}

/** Seven consecutive days Monday through Sunday for the week containing `anchor`. */
export function weekStrip(anchor: DateKey): DateKey[] {
	const start = weekStart(anchor);
	return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

/** Visible days for `span` anchored at `anchor`: 1 day, 3 consecutive days, or the Monday–Sunday week. */
export function calendarDays(anchor: DateKey, span: CalendarSpan): DateKey[] {
	switch (span) {
		case 'day':
			return [anchor];
		case 'three-days':
			return [anchor, addDays(anchor, 1), addDays(anchor, 2)];
		case 'week':
			return weekStrip(anchor);
		default: {
			const never: never = span;
			return never;
		}
	}
}

/** Moves `anchor` forward or back by `delta` pages for `span`. */
export function stepCalendar(anchor: DateKey, span: CalendarSpan, delta: number): DateKey {
	switch (span) {
		case 'day':
			return addDays(anchor, delta);
		case 'three-days':
			return addDays(anchor, delta * 3);
		case 'week':
			return addDays(anchor, delta * 7);
		default: {
			const never: never = span;
			return never;
		}
	}
}

/** Header title for the visible range: `October 2026`, `Oct – Nov 2026`, or `Dec 2026 – Jan 2027`. */
export function calendarRangeTitle(days: readonly DateKey[]): string {
	const first = days[0];
	const last = days.at(-1);
	if (!first || !last) return '';
	const [y1, m1] = first.split('-').map(Number) as [number, number];
	const [y2, m2] = last.split('-').map(Number) as [number, number];
	if (y1 === y2 && m1 === m2) return `${FULL_MONTHS[m1 - 1]} ${y1}`;
	if (y1 === y2) return `${SHORT_MONTHS[m1 - 1]} – ${SHORT_MONTHS[m2 - 1]} ${y1}`;
	return `${SHORT_MONTHS[m1 - 1]} ${y1} – ${SHORT_MONTHS[m2 - 1]} ${y2}`;
}

export function timeToMinutes(time: TimeOfDay): number {
	const [h, m] = time.split(':').map(Number) as [number, number];
	return h * 60 + m;
}

export function minutesToTime(minutes: number): TimeOfDay {
	const clamped = Math.max(0, Math.min(DAY_MINUTES - 1, Math.trunc(minutes)));
	return toTimeOfDay(Math.floor(clamped / 60), clamped % 60);
}

/** Rounds minutes to the nearest `step`, clamped so a dropped block stays inside the day. */
export function snapMinutes(rawMinutes: number, step = CALENDAR_SNAP_MINUTES): number {
	const snapped = Math.round(rawMinutes / step) * step;
	return Math.max(0, Math.min(DAY_MINUTES - step, snapped));
}

/** Floors minutes to the start of its `step`-minute slot, clamped inside the day. */
export function floorMinutes(rawMinutes: number, step = CALENDAR_SLOT_MINUTES): number {
	const floored = Math.floor(rawMinutes / step) * step;
	return Math.max(0, Math.min(DAY_MINUTES - step, floored));
}

export function minuteAtOffset(offsetY: number, hourHeight: number, step = CALENDAR_SNAP_MINUTES): number {
	if (hourHeight <= 0) return 0;
	return snapMinutes((offsetY / hourHeight) * 60, step);
}

export function slotTimeAtOffset(offsetY: number, hourHeight: number, step = CALENDAR_SLOT_MINUTES): TimeOfDay {
	if (hourHeight <= 0) return '00:00';
	return minutesToTime(floorMinutes((offsetY / hourHeight) * 60, step));
}

/** Event-anchored tasks follow their calendar event rather than an editable due date, so they cannot be dragged. */
export function canDragCalendarTask(task: Pick<Task, 'event'>): boolean {
	return task.event === null;
}

/** The `Due` written when a task drops on `date` at `minute` (or null for the all-day strip). */
export function calendarDropDue(date: DateKey, minute: number | null): Due {
	return { date, time: minute === null ? null : minutesToTime(snapMinutes(minute)) };
}

/** Initial vertical scroll anchor in minutes: 1 hour before now when viewing today, else 7:00 AM. */
export function calendarScrollMinute(viewingToday: boolean, nowMinutes: number): number {
	if (!viewingToday) return CALENDAR_DEFAULT_SCROLL_MINUTE;
	const hour = Math.floor((nowMinutes - 60) / 60);
	return Math.max(0, Math.min(18 * 60, hour * 60));
}

/**
 * Buckets open tasks into all-day and timed lists for each visible day. Every open task whose effective scheduled day
 * falls on a visible day shows there, subtasks included, so timed subtasks are never hidden behind an all-day parent.
 */
export function calendarDayTasks(
	tasks: readonly Task[],
	days: readonly DateKey[],
	today: DateKey,
	filtered?: DueFilter,
	zone?: string,
): CalendarDayTasks[] {
	const open = openTasks(tasks);
	const visible = filtered ? filterTasks(open, filtered.filter, filtered.me) : open;
	const byDay = new Map<DateKey, { allDay: Task[]; timed: { task: Task; minutes: number }[] }>();
	for (const date of days) byDay.set(date, { allDay: [], timed: [] });

	for (const task of visible) {
		const due = scheduledDue(task, today, zone);
		if (!due) continue;
		const bucket = byDay.get(due.date);
		if (!bucket) continue;
		if (due.time === null) bucket.allDay.push(task);
		else bucket.timed.push({ task, minutes: timeToMinutes(due.time) });
	}

	return days.map(date => {
		const bucket = byDay.get(date)!;
		return {
			date,
			allDay: bucket.allDay.toSorted(
				(a, b) => a.priority - b.priority || a.createdAt - b.createdAt || compareIds(a.id, b.id),
			),
			timed: bucket.timed
				.toSorted(
					(a, b) =>
						a.minutes - b.minutes ||
						a.task.priority - b.task.priority ||
						a.task.createdAt - b.task.createdAt ||
						compareIds(a.task.id, b.task.id),
				)
				.map(entry => entry.task),
		};
	});
}

/**
 * Tasks for the Plan / Unscheduled panel: overdue tasks (oldest first, subtasks hidden when an ancestor is already
 * overdue) and all undated top-level open tasks across Inbox and projects (newest first).
 */
export function calendarUnscheduled(
	tasks: readonly Task[],
	today: DateKey,
	filtered?: DueFilter,
	zone?: string,
): CalendarUnscheduled {
	const open = openTasks(tasks);
	const visible = filtered ? filterTasks(open, filtered.filter, filtered.me) : open;
	const byId = new Map(open.map(t => [t.id, t]));
	const overdueDues = new Map<string, Due>();
	for (const task of visible) {
		const due = scheduledDue(task, today, zone);
		if (due && due.date < today) overdueDues.set(task.id, due);
	}
	const overdue = visible
		.filter(task => overdueDues.has(task.id) && !ancestorsIn(byId, task).some(parent => overdueDues.has(parent.id)))
		.toSorted((a, b) => {
			const ad = overdueDues.get(a.id)!;
			const bd = overdueDues.get(b.id)!;
			const aKey = `${ad.date} ${ad.time ?? '99:99'}`;
			const bKey = `${bd.date} ${bd.time ?? '99:99'}`;
			if (aKey !== bKey) return aKey < bKey ? -1 : 1;
			return a.priority - b.priority || a.createdAt - b.createdAt || compareIds(a.id, b.id);
		});
	const noDate = visible
		.filter(task => task.parentId === null && scheduledDue(task, today, zone) === null)
		.toSorted((a, b) => b.createdAt - a.createdAt || compareIds(a.id, b.id));
	return { overdue, noDate };
}

/** Open tasks relevant to the calendar filter menu: tasks on visible days, overdue tasks, and undated top-level tasks. */
export function calendarCandidates(
	tasks: readonly Task[],
	days: readonly DateKey[],
	today: DateKey,
	zone?: string,
): Task[] {
	const daySet = new Set(days);
	return openTasks(tasks).filter(task => {
		const due = scheduledDue(task, today, zone);
		if (!due) return task.parentId === null;
		return due.date < today || daySet.has(due.date);
	});
}

/**
 * Assigns side-by-side columns to overlapping timed blocks using connected overlap clusters. Adjacent blocks touching
 * at an endpoint do not overlap. Longer blocks take earlier columns on ties so short tasks sit neatly beside longer
 * calendar events.
 */
export function layoutBlocks(items: readonly CalendarBlockInput[]): CalendarBlockLayout[] {
	if (!items.length) return [];
	const normalized = items
		.map(item => {
			const startMinute = Math.max(0, Math.min(DAY_MINUTES - 1, item.startMinute));
			const endMinute = Math.max(startMinute + 1, Math.min(DAY_MINUTES, item.endMinute));
			return { id: item.id, startMinute, endMinute, rank: item.rank };
		})
		.toSorted(
			(a, b) => a.startMinute - b.startMinute || b.endMinute - a.endMinute || a.rank - b.rank || compareIds(a.id, b.id),
		);

	const out: CalendarBlockLayout[] = [];
	let cluster: typeof normalized = [];
	let clusterEnd = -1;

	const flush = () => {
		if (!cluster.length) return;
		const columnEnds: number[] = [];
		const placed: { item: (typeof normalized)[number]; column: number }[] = [];
		for (const item of cluster) {
			let col = columnEnds.findIndex(end => end <= item.startMinute);
			if (col === -1) {
				col = columnEnds.length;
				columnEnds.push(item.endMinute);
			} else {
				columnEnds[col] = item.endMinute;
			}
			placed.push({ item, column: col });
		}
		const columns = columnEnds.length;
		for (const { item, column } of placed) {
			out.push({
				id: item.id,
				startMinute: item.startMinute,
				endMinute: item.endMinute,
				column,
				columns,
			});
		}
		cluster = [];
		clusterEnd = -1;
	};

	for (const item of normalized) {
		if (cluster.length && item.startMinute >= clusterEnd) flush();
		cluster.push(item);
		clusterEnd = Math.max(clusterEnd, item.endMinute);
	}
	flush();
	return out;
}
