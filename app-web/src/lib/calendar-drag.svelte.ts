import { CALENDAR_SNAP_MINUTES, canDragCalendarTask, minuteAtOffset } from 'shared/calendar.ts';
import type { DateKey, Task } from 'shared/task.ts';
import { fingers } from './fingers.ts';

const MOUSE_SLOP = 5;
const LONG_PRESS_MS = 280;
const TOUCH_SLOP = 8;
const EDGE = 56;
const MAX_SCROLL_PER_FRAME = 14;

export type CalendarDragSource = 'timed' | 'all-day' | 'plan';

export type CalendarDropTarget = { kind: 'timed'; date: DateKey; minute: number } | { kind: 'all-day'; date: DateKey };

type Press = {
	task: Task;
	source: CalendarDragSource;
	pointerId: number;
	startX: number;
	startY: number;
	grabOffsetY: number;
	touch: boolean;
	timer?: number;
};

export type ActiveCalendarDrag = {
	task: Task;
	source: CalendarDragSource;
	clientX: number;
	clientY: number;
	target: CalendarDropTarget | null;
};

type Options = {
	hourHeight: () => number;
	onDrop: (task: Task, target: CalendarDropTarget) => void;
};

/**
 * Pointer-based drag-to-schedule and drag-to-reschedule for the calendar. Uses mouse movement slop on desktop and a
 * one-finger hold (or immediate lift on a drag handle) on touch so normal scrolling and multi-finger gestures stay
 * untouched.
 */
export class CalendarDrag {
	active = $state<ActiveCalendarDrag | null>(null);
	#press: Press | null = null;
	#root: HTMLElement | null = null;
	#frame = 0;
	#options: Options;

	constructor(options: Options) {
		this.#options = options;
	}

	get busy() {
		return !!this.#press || !!this.active;
	}

	/** Attach to the calendar root container: `{@attach drag.container}`. */
	container = (element: HTMLElement) => {
		this.#root = element;
		const preventScroll = (event: TouchEvent) => {
			if (this.active) event.preventDefault();
		};
		element.addEventListener('touchmove', preventScroll, { passive: false });
		return () => {
			element.removeEventListener('touchmove', preventScroll);
			this.#release();
			this.#root = null;
		};
	};

	start(
		event: PointerEvent,
		task: Task,
		source: CalendarDragSource,
		options: { handle?: boolean; grabOffsetY?: number } = {},
	) {
		if (event.button !== 0 || !canDragCalendarTask(task) || this.#press || this.active) return;
		const target = event.target as Element | null;
		if (!options.handle && target?.closest('[role="checkbox"], [data-no-drag], a, input')) return;
		const touch = event.pointerType !== 'mouse';
		this.#press = {
			task,
			source,
			pointerId: event.pointerId,
			startX: event.clientX,
			startY: event.clientY,
			grabOffsetY: options.grabOffsetY ?? 0,
			touch,
		};
		window.addEventListener('pointermove', this.#onmove);
		window.addEventListener('pointerup', this.#onup);
		window.addEventListener('pointercancel', this.#oncancel);
		window.addEventListener('keydown', this.#onkeydown);
		if (options.handle) {
			event.preventDefault();
			this.#lift(event.clientX, event.clientY);
		} else if (touch) {
			this.#press.timer = window.setTimeout(() => {
				if (fingers() > 1 || !this.#press) return this.#release();
				this.#lift(this.#press.startX, this.#press.startY);
			}, LONG_PRESS_MS);
		}
	}

	#lift(clientX: number, clientY: number) {
		const press = this.#press;
		if (!press) return;
		this.active = {
			task: press.task,
			source: press.source,
			clientX,
			clientY,
			target: this.#hitTest(clientX, clientY),
		};
		if (press.touch) navigator.vibrate?.(8);
		this.#frame = requestAnimationFrame(this.#autoscroll);
	}

	#onmove = (event: PointerEvent) => {
		const press = this.#press;
		if (!press || event.pointerId !== press.pointerId) return;
		if (!this.active) {
			const distance = Math.hypot(event.clientX - press.startX, event.clientY - press.startY);
			if (press.touch) {
				if (distance > TOUCH_SLOP) this.#release();
				return;
			}
			if (distance < MOUSE_SLOP) return;
			this.#lift(event.clientX, event.clientY);
		}
		if (!this.active) return;
		this.active.clientX = event.clientX;
		this.active.clientY = event.clientY;
		this.active.target = this.#hitTest(event.clientX, event.clientY);
	};

	#onup = (event: PointerEvent) => {
		if (event.pointerId === this.#press?.pointerId) this.#finish(true);
	};

	#oncancel = (event: PointerEvent) => {
		if (event.pointerId === this.#press?.pointerId) this.#finish(false);
	};

	#onkeydown = (event: KeyboardEvent) => {
		if (event.key === 'Escape' && this.active) {
			event.preventDefault();
			event.stopPropagation();
			this.#finish(false);
		}
	};

	#hitTest(clientX: number, clientY: number): CalendarDropTarget | null {
		if (!this.#root) return null;
		for (const zone of this.#root.querySelectorAll<HTMLElement>('[data-calendar-allday]')) {
			const rect = zone.getBoundingClientRect();
			if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) {
				const date = zone.dataset.calendarAllday as DateKey | undefined;
				if (date) return { kind: 'all-day', date };
			}
		}
		const scroller = this.#root.querySelector<HTMLElement>('[data-calendar-scroller]');
		if (!scroller) return null;
		const scrollerRect = scroller.getBoundingClientRect();
		if (clientY < scrollerRect.top - 12 || clientY > scrollerRect.bottom + 12) return null;
		for (const col of this.#root.querySelectorAll<HTMLElement>('[data-calendar-day]')) {
			const rect = col.getBoundingClientRect();
			if (clientX >= rect.left && clientX <= rect.right) {
				const date = col.dataset.calendarDay as DateKey | undefined;
				if (!date) continue;
				const offsetY = clientY - rect.top - (this.#press?.grabOffsetY ?? 0);
				const minute = minuteAtOffset(offsetY, this.#options.hourHeight(), CALENDAR_SNAP_MINUTES);
				return { kind: 'timed', date, minute };
			}
		}
		return null;
	}

	#autoscroll = () => {
		const drag = this.active;
		if (!drag || !this.#root) return;
		const scroller = this.#root.querySelector<HTMLElement>('[data-calendar-scroller]');
		if (scroller) {
			const rect = scroller.getBoundingClientRect();
			const speed = (depth: number) => Math.ceil(MAX_SCROLL_PER_FRAME * Math.min(1, depth / EDGE) ** 2);
			let delta = 0;
			if (drag.clientY >= rect.top - 24 && drag.clientY < rect.top + EDGE) {
				delta = -speed(rect.top + EDGE - drag.clientY);
			} else if (drag.clientY <= rect.bottom + 24 && drag.clientY > rect.bottom - EDGE) {
				delta = speed(drag.clientY - (rect.bottom - EDGE));
			}
			if (delta) {
				const before = scroller.scrollTop;
				scroller.scrollTop = before + delta;
				if (scroller.scrollTop !== before) {
					drag.target = this.#hitTest(drag.clientX, drag.clientY);
				}
			}
		}
		this.#frame = requestAnimationFrame(this.#autoscroll);
	};

	#release() {
		window.clearTimeout(this.#press?.timer);
		cancelAnimationFrame(this.#frame);
		this.#press = null;
		window.removeEventListener('pointermove', this.#onmove);
		window.removeEventListener('pointerup', this.#onup);
		window.removeEventListener('pointercancel', this.#oncancel);
		window.removeEventListener('keydown', this.#onkeydown);
	}

	#finish(commit: boolean) {
		const ended = this.active;
		this.#release();
		this.active = null;
		if (!ended) return;
		swallowClick();
		if (commit && ended.target) this.#options.onDrop(ended.task, ended.target);
	}
}

function preventClick(event: Event) {
	event.preventDefault();
	event.stopPropagation();
}

function swallowClick() {
	window.addEventListener('click', preventClick, { capture: true, once: true });
	setTimeout(() => window.removeEventListener('click', preventClick, { capture: true }));
}
