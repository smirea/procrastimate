import type { Task } from './task.ts';

export type RowToggle = 'complete' | 'reopen';

export type RowActions = { toggle: RowToggle | null; postpone: boolean; delete: boolean; react: boolean };

/**
 * What a task row offers on every list and client: Complete or Reopen, Postpone while it is open and not on an event,
 * Delete, and React. A task the user may only view offers nothing, and neither does a repeating task's past completion in
 * Completed (`rolled`), since the task itself is still open. Pass `completedAt` as `completedAtIn` reads
 * it, so a task left open under a completed parent offers Reopen.
 */
export function rowActions(task: Pick<Task, 'completedAt' | 'event'>, readOnly: boolean, rolled = false): RowActions {
	const editable = !readOnly && !rolled;
	const done = task.completedAt !== null;
	return {
		toggle: editable ? (done ? 'reopen' : 'complete') : null,
		postpone: editable && !done && task.event === null,
		delete: editable,
		react: editable,
	};
}

/** A row that offers nothing has no menu. */
export const offersAny = (actions: RowActions) =>
	actions.toggle !== null || actions.postpone || actions.delete || actions.react;
