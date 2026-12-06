# Settings

A `Settings` row with a gear sits at the bottom of the sidebar, which is also the bottom of the phone drawer. On desktop it opens a small glass popover above the row. On a phone it closes the drawer and opens a bottom sheet. Both hold the `Theme` switch, the `Theme color` swatches with a `Custom` row, one `Dictation` line (`Native`, `ElevenLabs`, or `Gemini Live`), one notifications line (directly under `Dictation` on the web, after `Quick add buttons` on iOS), `Quick add buttons`, `Personal token` (inline header controls on the web), `AI accounts`, `Import from Todoist`, `Delete all data`, `Enable signups` (owner-only on the web), `Sign out`, and the version line.

## Sub-features

- `settings-popover` opens the settings popover from the desktop sidebar and closes it with Escape or a click outside.
- `settings-sheet` opens the settings bottom sheet from the phone drawer and closes it with `Close settings` or a tap on the scrim.
- `settings-theme` holds the `Theme` switch, the `Theme color` swatches, and the `Custom` color row. See [Theme](./theme.md).
- `settings-dictation` holds `Dictation`: `Native`, `ElevenLabs`, or `Gemini Live`. `Native` is selected until changed, and the choice is kept across a reload. Offline voice still uses native. See [Ramble](./ramble.md). Ramble's `Smart` / `Commands` mode syncs with these settings but is toggled only in the Ramble drawer.
- `settings-quick-add-buttons` toggles which buttons quick add's chip row shows and orders them. The shown ones come first in row order and drag to reorder (a `Reorder <name>` handle, or the arrow keys on it, on the web, a long press on iOS); the hidden ones follow in the default order. It is synced, and the `+` menu's pins change the same list. See [Add a task](./add-task.md).
- `settings-name` is `Your name` at the top; see [Where your data lives](./data-home.md).
- `settings-data` is `Your data`: where the tasks live, moving them, the node's update prompt, `Download everything`, and `Shared with you`. See [Where your data lives](./data-home.md).
- `settings-notifications` on iOS is one line: `Notifications: On`, `Notifications: Off`, or `Notifications need permission`, a button. On the web it is a `Notifications` switch, off until turned on, or the button `Notifications need permission` when the browser blocked them. It sits directly under `Dictation`, above `Quick add buttons`. See [Push notifications](./push-notifications.md).
- `settings-personal-token` (web) places `Generate token` (and the revoke trash icon / `Revoke all` + `Cancel` controls when tokens exist) inline and right-aligned on the `Personal token` heading row, revealing a new token below it.
- `settings-delete` is `Delete all data` (with a trash icon on the web). Confirming wipes tasks, projects, labels, and the user's own comments on this device and the server, and the server then deletes guests' comments on the gone tasks and drops the history from its log. No upload is refused: a guest's comment is left to the server's purge. See [Offline and sync](./offline-sync.md).
- `settings-import` holds `Import from Todoist`. It reads `Importing…` while the zip is read. See [Todoist import](./todoist-import.md).
- `settings-signups` (web, `OWNER_USER_ID` only) is the `Enable signups` switch grouped with `Sign out` under a subtle divider below `Data`, flipping `server_config.public_registration` live via `GET`/`PUT /api/auth/registration`. Hidden for all other accounts, which the server also refuses with `403`. Covered by `server/src/registration.test.ts`.
- `settings-account` holds `Sign out`, which is instant (grouped under a subtle divider below `Data` with no `Account` heading on the web). `Send feedback` sits above it on both clients and opens the Feedback editor; on the web it closes Settings and counts down first, so the screen the feedback is about can be opened. See [Give feedback](./feedback.md). A refused web sign-out signs back in with the toast `Could not sign out`. On iOS it closes the Settings sheet and shows the sign-in screen. There is no `Delete account`.
- `settings-version` is the last line, `Version <commit count>.<yyyyMMdd>`, such as `Version 465.20261017`, the same on the web and iOS for one commit.

## How to get to it (user POV)

- Web desktop: `Settings` at the bottom of the sidebar.
- Web phone: tap `Open navigation`, then `Settings` at the bottom of the drawer.
- iOS: tap `Settings` in the Browse tab.

## Driving it with control-ui and the simulator

Preconditions:

- The baseline state.

- **Desktop popover.** Before opening, the page has no `Theme` radio group. Click `Settings`. The `Settings` dialog shows `Theme`, `Dictation`, a notifications line, `Import from Todoist`, and `Delete all data`. It does not show `Sync`. Choose `Dark`, then press Escape. The dialog closes and the page stays dark.
- **Dictation.** Open `Settings`. `Native` is checked. Choose `ElevenLabs`, close, and reload. `ElevenLabs` is still checked. Choose `Native` again.
- **Quick add buttons.** Open `Settings`. The `Quick add buttons` group shows `Date`, `Priority`, `Reminders`, and `Subtasks` pressed and `Repeat` and `Labels` not. Click `Labels`; it reads pressed and moves to the end of the shown rows. Drag the `Reorder Subtasks` handle above `Date`; open quick add and the row starts with the checklist. On iOS the section lists the same toggles plus `Location` and `Event`, and a long press on `Subtasks` drags it.
- **Phone sheet.** Open the drawer and tap `Settings`. The drawer closes and the `Settings` sheet docks to the bottom of the screen, with each theme option at least 44 px tall. `Close settings` dismisses it.
- **Manual.** A theme choice surviving a reload, dictation and the `Labels` quick add button reaching a new device before it writes its own, the sheet's inset at 393 px, and the dragged button order.
- **Delete all.** Open `Settings`, choose `Delete all data`, and confirm `Delete every task, project, and label on this device and the server?`. The list is empty. `Cancel` leaves the list as it was. Driven in [Offline and sync](./offline-sync.md).
- **iOS.** `Settings` in Browse opens a sheet with the `Theme` segmented control (`System`, `Light`, `Dark`), the `Theme color` swatch grid and `Custom` row, the `Dictation` segmented control (`Native`, `ElevenLabs`, `Gemini Live`), a `Tabs` row (see `views-pinned-tabs` in task-views), the notifications line, `Import from Todoist`, `Delete all data`, `Sign out`, and `Version …` under it. There is no `Set up sync`. `Done` closes it. Tapping `Sign out` after a real email sign-in closes the sheet and shows the sign-in form.

## Gotchas

- The sidebar is hidden below 768 px, so the desktop popover only exists from 768 px up, and the sheet only below it.
- The popover renders only while open, so locate the `Theme` radio group after opening `Settings`.
