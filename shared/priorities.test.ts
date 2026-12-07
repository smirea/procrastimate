import { expect } from 'bun:test';
import * as priorities from './priorities.ts';
import { describe, recorded, test } from './vectors/record.ts';
import { label } from './testing.ts';

const normalizePriorityName = recorded('priorities', priorities.normalizePriorityName);
const priorityWordCount = recorded('priorities', priorities.priorityWordCount);
const isValidPriorityName = recorded('priorities', priorities.isValidPriorityName);
const priorityEndDate = recorded('priorities', priorities.priorityEndDate);
const priorityRemainingDays = recorded('priorities', priorities.priorityRemainingDays);
const formatPriorityCountdown = recorded('priorities', priorities.formatPriorityCountdown);
const extendPriority = recorded('priorities', priorities.extendPriority);
const activePriorities = recorded('priorities', priorities.activePriorities);
const endedPriorities = recorded('priorities', priorities.endedPriorities);

describe('priorities', () => {
	test('names normalize whitespace and allow 1 to 3 words', () => {
		expect(normalizePriorityName('  Learn   AI  ')).toBe('Learn AI');
		expect(priorityWordCount('')).toBe(0);
		expect(priorityWordCount('  Learn   AI  ')).toBe(2);
		expect(priorityWordCount('Build Ship Launch')).toBe(3);
		expect(priorityWordCount('One Two Three Four')).toBe(4);
		expect(isValidPriorityName('')).toBe(false);
		expect(isValidPriorityName('Learn AI')).toBe(true);
		expect(isValidPriorityName('Build Ship Launch')).toBe(true);
		expect(isValidPriorityName('One Two Three Four')).toBe(false);
	});

	test('countdown computes days left across DST and clamps to 0 and total days', () => {
		const ai = { startDate: '2026-10-01' as const, days: 50 };
		expect(priorityEndDate(ai)).toBe('2026-11-20');
		expect(priorityRemainingDays(ai, '2026-09-30')).toBe(50);
		expect(priorityRemainingDays(ai, '2026-10-01')).toBe(50);
		expect(priorityRemainingDays(ai, '2026-11-06')).toBe(14);
		expect(priorityRemainingDays(ai, '2026-11-19')).toBe(1);
		expect(priorityRemainingDays(ai, '2026-11-20')).toBe(0);
		expect(priorityRemainingDays(ai, '2026-12-01')).toBe(0);
		expect(formatPriorityCountdown(ai, '2026-11-06')).toBe('14/50 days');
		expect(formatPriorityCountdown({ startDate: '2026-10-14', days: 1 }, '2026-10-14')).toBe('1/1 day');
	});

	test('extending adds days to an active priority and restarts an ended one from today', () => {
		expect(extendPriority({ startDate: '2026-10-01', days: 50 }, 10, '2026-11-06')).toEqual({
			startDate: '2026-10-01',
			days: 60,
		});
		expect(extendPriority({ startDate: '2026-09-01', days: 14 }, 30, '2026-10-14')).toEqual({
			startDate: '2026-10-14',
			days: 30,
		});
	});

	test('active and ended priorities partition labels and keep deterministic order', () => {
		const labels = [
			label('plain', { name: 'calls', createdAt: 1 }),
			label('second', { name: 'Get fit', priority: { startDate: '2026-10-10', days: 30 }, createdAt: 3 }),
			label('first', { name: 'Learn AI', priority: { startDate: '2026-10-01', days: 50 }, createdAt: 2 }),
			label('ended-old', { name: 'Old', priority: { startDate: '2026-08-01', days: 10 }, createdAt: 4 }),
			label('ended-new', { name: 'Recent', priority: { startDate: '2026-10-01', days: 10 }, createdAt: 5 }),
		];
		expect(activePriorities(labels, '2026-10-14').map(l => l.id)).toEqual(['first', 'second']);
		expect(endedPriorities(labels, '2026-10-14').map(l => l.id)).toEqual(['ended-new', 'ended-old']);
	});
});
