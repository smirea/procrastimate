import { z } from 'zod';
import { addDays, daysBetween, type DateKey, type Label } from './task.ts';
import {
	DEFAULT_PRIORITY_DAYS,
	MAX_CURRENT_PRIORITIES,
	MAX_PRIORITY_DAYS,
	MAX_PRIORITY_WORDS,
	MIN_PRIORITY_DAYS,
	PRIORITY_DURATION_PRESETS,
	type CurrentPriority,
} from './values.ts';

export {
	DEFAULT_PRIORITY_DAYS,
	MAX_CURRENT_PRIORITIES,
	MAX_PRIORITY_DAYS,
	MAX_PRIORITY_WORDS,
	MIN_PRIORITY_DAYS,
	PRIORITY_DURATION_PRESETS,
	type CurrentPriority,
};

export const priorityErrorSchema = z
	.enum(['empty', 'too-many-words', 'invalid-days', 'limit-reached', 'is-place', 'name-taken'])
	.meta({ id: 'PriorityError' });
export type PriorityError = z.infer<typeof priorityErrorSchema>;

export function normalizePriorityName(name: string): string {
	return name.trim().replace(/\s+/g, ' ');
}

export function priorityWordCount(name: string): number {
	const normalized = normalizePriorityName(name);
	return normalized ? normalized.split(' ').length : 0;
}

export function isValidPriorityName(name: string): boolean {
	const count = priorityWordCount(name);
	return count >= 1 && count <= MAX_PRIORITY_WORDS;
}

/** First day the priority is no longer active. */
export function priorityEndDate(priority: CurrentPriority): DateKey {
	return addDays(priority.startDate, priority.days);
}

/** Remaining days clamped to `[0, priority.days]`, so clock skew behind `startDate` never exceeds the total. */
export function priorityRemainingDays(priority: CurrentPriority, today: DateKey): number {
	const left = daysBetween(today, priorityEndDate(priority));
	return Math.max(0, Math.min(priority.days, left));
}

export function isActivePriority(label: Pick<Label, 'priority'>, today: DateKey): boolean {
	return label.priority !== null && priorityRemainingDays(label.priority, today) > 0;
}

export function isEndedPriority(label: Pick<Label, 'priority'>, today: DateKey): boolean {
	return label.priority !== null && priorityRemainingDays(label.priority, today) === 0;
}

/** `14/50 days` (or `1/1 day` for a 1-day priority). */
export function formatPriorityCountdown(priority: CurrentPriority, today: DateKey): string {
	const left = priorityRemainingDays(priority, today);
	return `${left}/${priority.days} ${priority.days === 1 ? 'day' : 'days'}`;
}

/**
 * Extends an active priority by `addDaysCount` from its existing start date, or restarts an ended one from `today`
 * for `addDaysCount` days.
 */
export function extendPriority(priority: CurrentPriority, addDaysCount: number, today: DateKey): CurrentPriority {
	const add = Math.max(MIN_PRIORITY_DAYS, Math.trunc(addDaysCount));
	if (priorityRemainingDays(priority, today) > 0) {
		return { startDate: priority.startDate, days: Math.min(MAX_PRIORITY_DAYS, priority.days + add) };
	}
	return { startDate: today, days: Math.min(MAX_PRIORITY_DAYS, add) };
}

const byCreation = (a: Pick<Label, 'createdAt' | 'id'>, b: Pick<Label, 'createdAt' | 'id'>) =>
	a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Active current priorities in stable creation order so extending a duration never shuffles the menu. */
export function activePriorities(labels: readonly Label[], today: DateKey): Label[] {
	return labels.filter(label => isActivePriority(label, today)).toSorted(byCreation);
}

/** Ended priorities, most recently ended first. */
export function endedPriorities(labels: readonly Label[], today: DateKey): Label[] {
	return labels
		.filter(label => isEndedPriority(label, today))
		.toSorted((a, b) => {
			const endA = priorityEndDate(a.priority!);
			const endB = priorityEndDate(b.priority!);
			if (endA !== endB) return endB.localeCompare(endA);
			return b.createdAt - a.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
		});
}

export function priorityErrorMessage(error: PriorityError): string {
	switch (error) {
		case 'empty':
			return 'Enter a priority name.';
		case 'too-many-words':
			return `Use up to ${MAX_PRIORITY_WORDS} words.`;
		case 'invalid-days':
			return `Enter between ${MIN_PRIORITY_DAYS} and ${MAX_PRIORITY_DAYS} days.`;
		case 'limit-reached':
			return `You can have up to ${MAX_CURRENT_PRIORITIES} current priorities.`;
		case 'is-place':
			return 'A saved place already has that name.';
		case 'name-taken':
			return 'Another label already has that name.';
	}
}
