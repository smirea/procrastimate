# Calendar

Calendar lays out dated tasks on an hourly time grid with an All-day strip and a collapsible Plan panel for overdue and undated tasks, so Stefan can schedule time for tasks and reschedule them by dragging. On iOS, read-only Apple Calendar events appear distinctly beside tasks.

## Sub-features

- `calendar-open` opens Calendar from the web sidebar (`/calendar`), iOS Browse, a pinned iOS tab, or the tab swap menu, and allows pinning it in `Settings > Tabs`.
- `calendar-spans` switches between `Day`, `3 Days`, and `Week` on desktop web and wide iPad (defaulting to `Week`), or `Day` and `3 Days` on phone web and compact iPhone (defaulting to `Day`) with a 7-day Monday-first week strip showing busy dots. `<`, `Today`, and `>` step ranges (`[`, `t`, `]` on web).
- `calendar-blocks` shows dated tasks without a time in the pinned All-day strip and timed tasks as 30-minute blocks on the 24-hour grid, placing overlapping items in side-by-side columns with a current-time red indicator line on today.
- `calendar-drag` drags tasks across hours (15-minute snap), across days, from the Plan tray onto a time slot or All-day strip, and between All-day and timed slots, with an Undo toast. Event-anchored tasks stay non-draggable.
- `calendar-plan` toggles the Plan panel/tray listing overdue tasks (oldest first) and undated top-level tasks across Inbox and projects (newest first), with checkboxes, drag scheduling, and quick postpone pickers.
- `calendar-slot-add` clicks or taps an empty 30-minute time slot or the All-day `+` button to open quick add prefilled with that date and time.
- `calendar-actions` checks off tasks with an Undo toast and opens Task Details on click or tap, and filters by creator and priority via `FilterMenu`.
- `calendar-apple-events` (iOS only) displays read-only Apple Calendar events in their calendar color with a dashed border, calendar icon, no checkbox, and a read-only detail popover on tap; prompts for calendar access only when tapping `Show Apple Calendar events` or connecting from the Apple Calendar options sheet. The Calendar header button and `Settings > Apple Calendar` open the Apple Calendar options view to toggle individual calendars (grouped by source, with `Hide all` / `Show all`) and disconnect or reconnect Apple Calendar.

## How to get to it (user POV)

- Web: choose `Calendar` in the sidebar (or `Open navigation` > `Calendar` on a phone), or navigate to `/calendar`.
- iOS: open `Browse` and tap `Calendar`, or pin `Calendar` in `Settings > Tabs` (or via a tab's swap menu) to keep it in the bottom bar.

## Driving it with control-ui and the simulator

Preconditions:

- Baseline state with seeded overdue, undated, all-day, and timed tasks (including two timed tasks at the same hour).
- Shared calendar rules (`calendarDays`, `stepCalendar`, `calendarRangeTitle`, `snapMinutes`, `calendarDayTasks`, `calendarUnscheduled`, `layoutBlocks`) are unit-tested in `shared/calendar.test.ts` and replayed on iOS by `VectorTests`.

- **Web desktop (1280+ px).** Open `/calendar`. Confirm Week view (Monday through Sunday), All-day strip, 24-hour grid scrolled near current time, overlapping tasks side-by-side, and Plan sidebar on the right. Drag a Plan task onto a time slot, drag a timed task across days and hours, drag an All-day task onto a timed slot, and drag a timed task back onto All-day; confirm each shows a `Moved` toast with `Undo` and persists after reload. Click an empty slot and confirm Quick Add opens prefilled with that day and time. Click a task to open Task Details; check off a timed task and click `Undo`. Switch between `Day`, `3 Days`, and `Week`, and verify dark mode.
- **Web phone (393 px).** Open navigation drawer and tap `Calendar`. Confirm Day view with the 7-day week strip, `Day` / `3 Days` toggle, collapsible `Plan` tray, and that 11 PM scrolls clear of the floating `+` button.
- **iOS simulator.** Run `./sim test` with `PROCRASTIMATE_DEMO=calendar` and reset. Open `Browse` > `Calendar` (and also verify pinned as a tab root via `PROCRASTIMATE_DEMO="calendar pincalendar"`). Confirm ProcrastiMate all-day and timed tasks appear alongside distinctly styled read-only Apple Calendar events across multiple calendars (`Work`: `Design Offsite`, `1:1 with Alex`, `Product Roadmap`; `Personal`: `Gym Session`; `Holidays`: `Company Holiday`, `Holiday Kickoff`, `Long Weekend` on `+2d`). Tap `Product Roadmap` and verify the read-only Apple Calendar popover. Open the Apple Calendar options sheet from the Calendar header (and from `Settings > Apple Calendar`): toggle `Holidays` off and confirm `Company Holiday`, `Holiday Kickoff`, and `+2d`'s busy dot disappear immediately while `Work` and `Personal` events stay visible and the choice persists across relaunch; tap `Disconnect Apple Calendar` and confirm all Apple Calendar events and event-only busy dots disappear and stay disconnected across relaunch; tap `Reconnect Apple Calendar` and confirm events from the selected calendars immediately reappear. Open `Plan` and confirm overdue and undated tasks appear. Switch to `3 Days` and back to `Day`. Long-press and drag a timed task vertically to a new hour and verify its due time updates. Tap an empty slot and confirm Quick Add prefills that date and time; tap a task to open Task Details. Verify light mode, dark mode, and Dynamic Type `XXL`.

## Gotchas

- Event-anchored tasks cannot be dragged because their time comes from their linked calendar event.
- Apple Calendar events require EventKit access (`app-ios/scripts/run` grants `calendar` privacy on the simulator automatically); without access, iOS shows an optional `Show Apple Calendar events` connect pill rather than prompting on launch.
