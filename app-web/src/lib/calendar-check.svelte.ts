import type { Task } from 'shared/task.ts';
import { CHECK_PLAY_MS, completeTask } from './completion.ts';
import { rowMenu } from './row-menu.svelte.ts';

/** A calendar view's checkboxes and row menu: the check plays, then the task completes and leaves the view. */
export function calendarChecks() {
	const checking = $state<Record<string, boolean>>({});

	function check(task: Task) {
		if (checking[task.id]) return;
		checking[task.id] = true;
		setTimeout(() => {
			completeTask(task);
			delete checking[task.id];
		}, CHECK_PLAY_MS);
	}

	function openMenu(event: MouseEvent, task: Task) {
		event.preventDefault();
		rowMenu.open({ task, toggle: () => check(task) }, event.clientX, event.clientY);
	}

	return { checking, check, openMenu };
}
