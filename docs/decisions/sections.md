# Sections

Todoist-style sections: named headings inside one project that group its tasks.

## Model

- **A synced entity of its own.** A section is `{ id, projectId, name, order, counter, createdAt, sourceKey? }`, its own sync kind (`section`) and its own `sections` table, with a clock per field like every other kind. Sections are not a JSON list on the project, because arrays are single last-writer-wins fields here: two devices adding or renaming sections offline would drop one device's change, and a stale list could bring back a deleted section.
- **Order is fractional.** Sections sort by `order`, then `createdAt`, then `id`, like subtasks. Moving one writes only its own `order` (`moveSection`, built on `moveOrders` in `shared/order.ts`). A new section goes last in its project.
- **A task's `sectionId`.** A top-level task can sit in one section of its own project. Subtasks never have a section: they show under their parent, so moving a parent never rewrites its subtree. Tasks inside a section keep the project view's usual sort (due, then priority, then creation); there is no manual task order.
- **Names are unique within a project, ignoring case**, because `/name` in quick add must resolve to one section. `addSection` with a taken name returns the existing section, and `renameSection` refuses a taken name. The same name may repeat across projects.
- **Swift calls it `ProjectSection`.** SwiftUI already has `Section`, so the schema's id is `ProjectSection` and Core aliases `ProjectSection = API.ProjectSection`. TypeScript keeps `Section`, as it keeps `Task` where Swift has `TaskItem`.

## Store rules

`shared/store.ts`, ported to `StoreRules.swift` with vectors:

- `updateTask` with a `sectionId` moves a top-level task into that section's project. A new `projectId` without a `sectionId` leaves the task in no section, `projectId: null` moves it to Inbox, and `sectionId: null` keeps the project. A subtask never takes a section. `addTask` follows the same rule for `NewTask.sectionId`, so the agent API can create a task from a section id alone.
- **Deleting a section deletes its tasks**, subtasks included, as Todoist does and as deleting a project does. Both clients confirm with `Delete <name> and its N tasks?`, counting done tasks and subtasks (`sectionTasks`), or `Delete <name>?` when it holds none. Moving tasks to `No section` first is how to keep them, and the `Deleted “<name>”` toast's Undo brings the section back with its tasks.
- Deleting a project deletes its sections too.
- Exploding a top-level task's subtasks puts them in its section beside it, and undo takes them back out. Ramble entries carry no section; their project picker lists projects only.

## Concurrent edits

The server repairs nothing. Readers resolve what concurrent edits leave behind (`resolveDangling` in `shared/dangling.ts`, see [Sync](sync.md)): a section whose project is gone is dropped, and a task keeps its `sectionId` only while it is top level and the section is a live one of its project; otherwise it reads as in its project in no section. So a task moved into a section that another device deleted survives, undoing that delete puts it back in the section, and a task moved to another project leaves its old section. Two devices that add one section name to a project offline keep both; nothing merges them.

## Views

- `projectGroups` in `shared/views.ts` (ported to `Views.projectGroups`) is the project view: the tasks in no section first, under no heading, then every section in order, empty ones included, so each stays a place to add to.
- **The heading is the section's controls.** Its title is 15 px on the web and `subheadline` on iOS, up from 13, like every group heading (Inbox days, Completed), and tapping it opens the section's menu, titled with the section's name so the menu says what it acts on. An accent `+` at its trailing end opens quick add in that section; there is no `…` and no `Add task` row at the section's end.
- **Pending count badge.** A section's synced `counter` is `quiet` by default: the faint pending count every list header has (see [Visual language](visual-language.md)). The owner's `Show pending count` in the section menu sets it to `badge`, a pill drawn like the iOS Inbox tab's badge. `sectionBadge` in `shared/views.ts` (ported to `Views.sectionBadge`) counts the section's open rows: when any is overdue or due today it shows that number in red, the Inbox badge's rule, and otherwise every open row in the accent. An empty section shows none. It is a field of the section rather than a device setting, so every device, every guest of the project, and its public link (web and iOS) show the same heading. A text enum rather than a boolean, since sync-engine stores booleans as 0 or 1 and the row schemas would refuse them.
- Web: each section heading has its pending count or badge, the `+`, and in the owner's project a title that opens the menu (Rename, Show pending count, Move up, Move down, Delete section). The project ends with `Add section`. Rows elsewhere name their place as `Project / Section`.
- iOS: each section heading has the same `+` (see [iOS](ios.md)), and a tap or a long press anywhere else on it opens its menu (Add task, Show pending count, Rename, Move up, Move down, Delete section). `Add section` is in the project's actions menu. Reordering is Move up and Move down on both clients rather than drag, so the two match and work without precise touch. Projects, a plain list in the sidebar and Browse, drag instead (see [Domain](domain.md)).
- **Completed tasks keep their section.** Completing a task never touches its `sectionId`, so with `Show completed` on, `projectCompleted` in `shared/views.ts` (ported to `Views.projectCompleted`) puts each done task under the open ones of its own section, and a done loose task with the loose tasks. Each of these lists splits by the day its tasks were completed, under a small day heading, so a section reads its own history day by day. A done subtask whose parent is open goes with its top-level task's section. A done task whose section is not a live one of its project shows at the bottom under `Completed`, which also reads `Nothing completed yet.` when the project has no done tasks at all. Deleting a section still deletes its done tasks and a sync fixup clears a dead `sectionId`, so the bottom group is a safety net for a done task whose section this device does not have.

## Picking a section

- The project picker in quick add and task details lists sections under their project. The web indents them. iOS menus cannot indent, so a project with sections opens a submenu with `No section` and each section. The chip reads `Project / Section`.
- **Quick add `/name`**, as in Todoist. It resolves among the sections of the project typed with `#`, else the project quick add opened with (the open project, or the picked one). With neither, `/` stays text. It must start the text or follow a space, so `and/or` and paths never parse. `/` opens suggestions of the project's sections with `Create section "<name>"`, in the user's own projects only. An unknown `/word` offers no create chip, since a slash is common in titles. A typed project other than the one quick add opened with drops the default section. The task details title parses `/name` against the task's project; a subtask's never does. The App Intents' add task reads `/name` in its text the same way.

## Sharing

A person can be given a whole project or only some of its sections, each to view or edit (see [Sharing](sharing.md)). A section share reaches the tasks in it and their subtasks, and lets an edit guest add tasks there even when the project itself is view only. A guest sees every section of a project shared whole, and otherwise only the sections shared with it and the ones its visible tasks sit in. Sections are never a guest's to write, and a guest's task op may only name a section in its view, of the task's own project (`guestRefusal` in `server/src/scope.ts`). A link never targets a section. Public links of a project show its sections. The agent command API returns `sections` in its view and takes `sectionId` and `/name` in `text` when creating a task.

## Todoist import

Each `section` row starts a section in that project, and the top-level tasks after it, until the next section row, belong to it. Subtasks sit in no section. A section's source key is `todoist:section:<project id>:<name>`, numbered like task keys when a name repeats. On import, a section matches by source key, then by name in its project. A repeated name in one project lands in the one section that has it, since names are unique per project. A section row also ends the indent nesting above it, in Inbox too. Re-importing a backup puts already-imported top-level tasks that are still in no section, and still in that project, into their section, so a backup imported before sections existed gains them. Task source keys never included the section, so they are unchanged for Todoist's exports, which always start a section with an unindented task. Todoist's Inbox can hold sections but ours is not a project, so those rows are left out with a warning.
