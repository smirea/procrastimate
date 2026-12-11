# Give feedback

Feedback freezes the screen into an editor, in every build on both clients. Stefan taps a component on the frozen screenshot, writes what should change, and repeats for as many items as he needs. Share exports an annotated image, a JSON report naming each component's source file and line and the data it showed, or both in a ZIP. The `ProcrastiMate` share target posts the feedback as a task in a picked project, with the image and `feedback.json` attached, using the app's own session.

## Sub-features

- `shake-open` (iOS) drops an `Add Feedback` pill on a shake; tapping it within 5 s opens the editor over the current screen, with the whole scrolling list captured at full length.
- `click-open` (web) opens the editor on Alt+Meta+click, with the clicked element selected and the app never getting the click.
- `hold-open` (web) is the package's three-finger hold: 100 ms in, a capsule grows at the top center, and at 700 ms the screen is captured and the editor opens. A quicker three-finger tap, or fingers that slide, open nothing, and a finger that landed on a row first opens no row menu.
- `tap-select` selects the smallest tagged component or accessibility element under a tap, and shows its parent, its `file:line`, and its data under the screenshot.
- `export` shares the annotated image, the JSON report, or both in a ZIP. The JSON's `context` lists `Session`, `Sync`, `Navigation`, and `Store`.
- `post-to-procrastimate` adds a task named after the screen followed by `Feedback` to the one project and section the app names (`Feedback` / `ProcrastiMate` here), such as `Inbox Feedback: 2 changes`, with the image and `feedback.json` attached. There is no picker: the sheet shows the name and where it goes. On iOS, apps in Stefan's team hand off directly through the shared `group.com.stefan.shared` App Group (`procrastimate-feedback/catalog.json` + `inbox/<uuid>/`) without reading ProcrastiMate's session token or calling the network; ProcrastiMate ingests `inbox/<uuid>/` locally offline (creating the section locally if needed) and syncs tasks and attachments through its normal sync engine. On the web it opens `/feedback?nonce=…` on this origin and posts with the session cookie. A web or iOS app's own files (`setupFeedbackEngine({ files })` / `Feedback.files`, such as a saved game) arrive in the draft and are attached beside `feedback.json`, each in parts when over 16 MB on the web.
- `name-from-items` renames a task posted under that generated name to the count, the subject, and Gemini's few-word summary of the items, such as `2 Inbox Feedback: bigger titles, remove the share button`. Posting never waits for it. On iOS, ProcrastiMate queues the virgin rename in `Application Support/procrastimate/feedback-names/<taskId>.json` and calls `POST /api/feedback/name` once the task row has synced to the server. A name edited before posting, or after posting (including offline before sync) but before the summary lands, stays. The server needs `GEMINI_API_KEY`; without it (`503`), or when Gemini fails, the generated name stays. `server/src/feedback-title.test.ts` covers the rename and the rules.
- `post-from-external-site` (web) opens `/feedback?nonce=…` as a popup from another origin's `@stefan.inc/feedback-engine` editor, receives the draft via `postMessage`, finds the app's `project` and `section` among the signed-in user's own and edit-shared projects via `GET /api/feedback/projects`, which lists a project shared by its sections with only those sections (showing sign-in first if signed out, and allowing account switching), shows the destination or why the user cannot post there, uploads attachments and creates the task as that user (into the shared project's space when shared), posts `feedback:posted` back to the opener, and closes.
- `post-failure` (web) keeps the `/feedback` popup open and shows the failure above the project list. On iOS, writing to the local App Group container does not touch the network; if ProcrastiMate is signed out or the target project is missing, the sheet explains it inline with `Add` disabled.
- `post-to-github` (Stefan's account only) is the Share menu's `GitHub Issue`: it files the feedback as an issue labeled `feedback` in `smirea/procrastimate`, opened by `smirea-ai`, and the toast `Sent to GitHub Issue` links to it. Any other account has no such entry, and the server refuses its post.
- `post-to-stefan` (every account but Stefan's) is the Share menu's first entry, `Send to Stefan`: it files the feedback as a task in Stefan's own `Feedback` project, section `ProcrastiMate`, with `From <name> (<email>)` in its notes and the screenshot and report attached, and the sender gets no access to it. Stefan's account has no such entry and keeps `ProcrastiMate`. Unit tests in `server/src/feedback-intake.test.ts`.
- `feedback-from-settings` is `Send feedback` in Settings on both clients. On the web it closes Settings and counts down before capturing; on iOS it closes the sheet and opens the editor on the screen under it.
- `discard-prompt` asks before closing the editor with items never shared.

## How to get to it (user POV)

- iOS: shake the iPhone on any screen, then tap `Add Feedback`. In the simulator, use **Device › Shake**.
- Web: Option+Command+click anything. On a phone, hold three fingers on the screen.

`__feedbackEngine.present()` opens the editor without a click, and `__feedbackEngine.lastExport` holds the last export's files.

On a phone, hold three fingers on any list for a moment and the editor opens over it.

## Driving it with agent-device and simctl (iOS)

Preconditions:

- The app built for the worktree's simulator with `./sim --no-watch`, ad hoc signed so `group.com.stefan.shared` and the shared keychain group count.
- For `post-to-procrastimate` across two apps locally (including offline/blackhole fault injection), use `../feedback-engine/scripts/test-procrastimate-local.ts`.
- For a long list without a server, launch with `SIMCTL_CHILD_PROCRASTIMATE_RESET=1 SIMCTL_CHILD_PROCRASTIMATE_SIGNED_IN=1 SIMCTL_CHILD_PROCRASTIMATE_OFFLINE=1 SIMCTL_CHILD_PROCRASTIMATE_PERF=<path> SIMCTL_CHILD_PROCRASTIMATE_DEMO=bulk:300 xcrun simctl launch <udid> com.stefan.procrastimate`.

- **Shake.** `xcrun simctl notify_post <udid> com.apple.UIKit.SimulatorShake`, then press `Add Feedback`. After about 3 s on a long list, a snapshot shows `Close`, `Feedback`, `Feedback list, 0 items`, and the `Feedback text` field.
- **Tap select.** Press a point on a task row in the screenshot with a plain coordinate press (no `--settle`). The selection reads the row's combined button, with `Select parent, TaskRow` and `App/TaskRow.swift` with a line number, and the task's data starting `task: Task(id: …`.
- **Export.** Type a note, press `Add feedback`, then `Share` and `JSON`. Read `"$(xcrun simctl get_app_container <udid> com.stefan.procrastimate data)/tmp/feedback.json"`; its `context` has the four entries above. Replay its taps with Feedback's `skills/feedback-accessibility/scripts/taps.py`: on the seeded Inbox about a quarter of the grid falls through, all of it in the gaps between rows.
- **Post to ProcrastiMate.** Tap the pinned `ProcrastiMate` button (or `Share` → `ProcrastiMate`). The sheet `Add to ProcrastiMate` opens immediately from `catalog.json` and shows the name and `Adds to Feedback / ProcrastiMate`; the account needs a `Feedback` project. Press `Add`. The post lands in `procrastimate-feedback/inbox/<uuid>/` and ProcrastiMate ingests it locally (even while offline) with the image and `feedback.json` attached, and the project's screen in the app shows it with `2` beside the paperclip. Once online and synced, leave the name as generated and within a few seconds `POST /api/feedback/name` renames the task to start with the item count and end in a summary (`name-from-items`).

## Filing a GitHub issue (both clients)

A local run has no entry until the server names the signed-in account. Sign up, then restart the server with `FEEDBACK_GITHUB_TOKEN="$(gh auth token --user smirea-ai)" OWNER_USER_ID=<the account's id from the sign-up response> bun src/index.ts` in `server/`. Share then lists `GitHub Issue` after `ProcrastiMate`; choosing it shows `Sent to GitHub Issue` and a real issue lands in `smirea/procrastimate`, so close it afterwards. A second account signed in to the same server lists no `GitHub Issue`. `server/src/feedback-issues.test.ts` covers the gate and the issue's body against a fake GitHub.

## Gotchas

- agent-device refuses to press `Add Feedback` by label, calling it covered by the navigation bar. Press the pill at `201 94` about a second after the shake, then check the snapshot starts with `Close` and `Feedback`: a press that misses lands in the app instead.
- A task posted to a project deleted after the sheet loaded lands in the Inbox, so that does not make a post fail.
- Only a coordinate press reaches the editor's canvas reliably. A snapshot or `--settle` between presses has stopped the canvas from receiving taps.
- Dismissing the system share sheet does not mark items shared, so `Close` then asks `Discard feedback?`.
- At a tab root the list hides its navigation bar, so the posted task is named `ProcrastiMate Feedback` rather than after the list.
- `post-to-procrastimate` needs a real sign-in, which publishes `procrastimate-feedback/catalog.json` in `group.com.stefan.shared`. `PROCRASTIMATE_SIGNED_IN=1` skips the real session and never publishes the catalog, so use the server path for this step.
