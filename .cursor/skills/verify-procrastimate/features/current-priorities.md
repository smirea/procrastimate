# Current priorities

Current priorities are up to 3 optional, time-boxed focus topics (1 to 3 words each) with a days-left countdown such as `Learn AI 14/50 days`. When a user has no active priorities, the section stays hidden from Browse and the sidebar. Once added in Settings (or from the `+` button on the section header while 1 or 2 are active), each priority appears under `Current priorities` above `Projects`, tags tasks via `@name` or the Labels picker, displays a flame chip in its color on task rows, and opens a priority list screen where quick add inherits the tag.

## Sub-features

- `priorities-hidden-when-empty` hides the `Current priorities` section completely from the web sidebar and iOS Browse when no active priority exists.
- `priorities-manage` adds, edits, extends (`+7d`, `+14d`, `+30d`), restarts, and removes priorities from `Settings > Current priorities`, enforcing at most 3 active priorities and 1 to 3 words per name.
- `priorities-countdown` shows `<remaining>/<total> days` in Browse, the sidebar, pickers, and the priority screen subtitle, moving expired (`0/<total> days`) priorities out of the active menu into `Labels` and `Settings > Ended`.
- `priorities-tag-and-view` lets users tag tasks with a current priority via `@name` or the `Labels` picker, shows a flame chip on task rows, opens the priority's task list from the menu, and inherits the priority tag when adding a task from that screen.

## How to get to it (user POV)

- Web desktop: `Settings` at the bottom of the sidebar › `Current priorities`, or the `+` button on the `Current priorities` sidebar header once 1–2 priorities exist.
- Web phone: `Open navigation` › `Settings` › `Current priorities`, or the `+` button on `Current priorities` in the drawer.
- Web priority screen: tap any priority under `Current priorities`, then `Priority actions` (`…`) › `Edit priority`.
- iOS: `Browse` › `Settings` › `Current priorities`, or the `+` button on `Browse` › `Current priorities` once 1–2 priorities exist.
- iOS priority screen: tap any priority under `Browse` › `Current priorities`, then `Priority actions` (`…`) › `Edit priority`.

## Driving it with control-ui and the simulator

Preconditions:

- Baseline state with no labels or priorities.
- Unit and vector proof: `bun test shared/priorities.test.ts shared/lists.test.ts shared/list-header.test.ts shared/store.test.ts` and `app-ios/scripts/test`.

- **Hidden when empty.** Open the web sidebar (1280 px and 393 px) and iOS Browse. No `Current priorities` heading appears.
- **Validation and cap.** Open `Settings` › `Current priorities` and click `Add priority`. Enter `Learn AI Every Day` (4 words) and submit; `Use up to 3 words.` appears and nothing is added. Add `Learn AI` for `50` days, `Get fit` for `30` days, and `Ship app` for `14` days. After the 3rd active priority, `Add priority` disappears and `3 of 3 active` shows (and the sidebar `+` button hides).
- **Menu display and countdown.** In the web sidebar (desktop and 393 px drawer) and iOS Browse, `Current priorities` appears above `Projects` listing `Learn AI` with `50/50 days`, `Get fit` with `30/30 days`, and `Ship app` with `14/14 days`, and none of them duplicate under `Labels`.
- **Edit and extend.** Open `Learn AI`, choose `Priority actions` › `Edit priority`, tap `+14d`, and save. The countdown updates to `64/64 days` (or `28/64 days` when days have elapsed) and persists across a reload.
- **Tagging and priority view.** Open Quick Add and type `Read paper @Learn AI`; `Learn AI` matches with a flame icon and saves with a colored flame chip on the task row. Open `Learn AI` from `Current priorities`; `Read paper` appears in the list. Add `Build demo` from Quick Add on that screen and confirm it inherits `Learn AI` automatically.
- **Remove all.** Remove all priorities in `Settings` › `Current priorities`. Any priority with tagged tasks moves to `Labels` (keeping tags on tasks), any unused priority is removed cleanly, and the `Current priorities` section disappears from Browse and the sidebar.

## Gotchas

- Active current priorities are stored as `labels` with a `priority` schedule, so they share the case-insensitive label namespace and cannot share a name with a saved place.
- Removing a priority in Settings keeps its label in `Labels` when tasks carry it, and deletes it when no task carries it; deleting from the priority screen's `…` menu removes the label (with Undo) and leaves tasks untagged.
