import agentOpenApi from '../../shared/api/generated/agent-openapi.json';
import { LABEL_COLORS } from '../../shared/label-colors';
import { PROJECT_ICONS } from '../../shared/project-icons';

/**
 * The docs an AI agent reads. `/api/docs` is public so an agent that only knows the host finds its way in;
 * `/api/docs/agent` and `/api/docs/openapi` need a token and cover exactly `agentContract`, read from the OpenAPI
 * document `bun run generate` writes from it.
 */

type Operation = { summary?: string; description?: string };
const paths = agentOpenApi.paths as Record<string, Record<string, Operation>>;

export const agentRoutes = Object.entries(paths).flatMap(([path, methods]) =>
	Object.entries(methods).map(([method, operation]) => ({ method: method.toUpperCase(), path, ...operation })),
);

export type Example = {
	title: string;
	method: string;
	path: string;
	query?: Record<string, string>;
	body?: unknown;
};

/** Stand in for real ids in the examples; the docs test swaps in ones it made. */
export const TASK_ID = '<task-id>';
export const COMMENT_ID = '<comment-id>';
export const IMAGE_ID = '<image-id>';
export const PROJECT_ID = '<project-id>';
export const SECTION_ID = '<section-id>';
export const LABEL_ID = '<label-id>';
export const PLACE_ID = '<place-id>';
export const LINK_ID = '<link-id>';
export const WEBHOOK_ID = '<webhook-id>';
export const PERSON_ID = '<user-id>';

/** One per agent route at least. The docs test runs every one against a real space with an AI token. */
export const agentExamples: readonly Example[] = [
	{ title: 'See everything in the space', method: 'GET', path: '/api/view' },
	{
		title: 'Read only open tasks in one project without client stamps',
		method: 'GET',
		path: '/api/view',
		query: { tasks: 'open', project: PROJECT_ID, clients: 'false' },
	},
	{
		title: 'Add a task the way the app’s quick add reads it',
		method: 'POST',
		path: '/api/tasks',
		body: { text: 'Call the plumber tomorrow 5pm p1' },
	},
	{
		title: 'Add a subtask with explicit fields',
		method: 'POST',
		path: '/api/tasks',
		body: { title: 'Buy washers', parentId: TASK_ID, priority: 2, notes: 'The 1/2 inch ones' },
	},
	{
		title: 'Edit a task: rename it, move its date, clear its priority',
		method: 'PATCH',
		path: '/api/tasks',
		query: { id: TASK_ID },
		body: { title: 'Call the plumber about the sink', due: { date: '2026-10-20', time: '09:00' }, priority: 4 },
	},
	{ title: 'Find a person by name or email', method: 'GET', path: '/api/people', query: { q: 'Owner' } },
	{
		title: 'Credit a task to the person who asked for it',
		method: 'PATCH',
		path: '/api/tasks',
		query: { id: TASK_ID },
		body: { createdBy: PERSON_ID },
	},
	{ title: 'Complete a task', method: 'POST', path: '/api/tasks/complete', query: { id: TASK_ID } },
	{ title: 'Reopen it', method: 'POST', path: '/api/tasks/reopen', query: { id: TASK_ID } },
	{ title: 'Read who did what to a task', method: 'GET', path: '/api/activity', query: { id: TASK_ID } },
	{
		title: 'Comment on a task',
		method: 'POST',
		path: '/api/comments',
		body: { taskId: TASK_ID, body: 'Booked the plumber for Tuesday 9am' },
	},
	{ title: 'Read a task’s comments', method: 'GET', path: '/api/comments', query: { id: TASK_ID } },
	{
		title: 'Edit your comment',
		method: 'PATCH',
		path: '/api/comments',
		query: { id: COMMENT_ID },
		body: { body: 'Booked the plumber for Tuesday 10am' },
	},
	{ title: 'Delete your comment', method: 'DELETE', path: '/api/comments', query: { id: COMMENT_ID } },
	{ title: 'React to a task', method: 'PUT', path: '/api/reactions', query: { id: TASK_ID }, body: { emoji: '👀' } },
	{
		title: 'Take your reaction back',
		method: 'PUT',
		path: '/api/reactions',
		query: { id: TASK_ID },
		body: { emoji: null },
	},
	{
		title: 'Download a task’s image, as a thumbnail',
		method: 'GET',
		path: '/api/images',
		query: { id: IMAGE_ID, size: 'thumb' },
	},
	{
		title: 'Publish a task as a read-only link anyone can open',
		method: 'POST',
		path: '/api/links',
		body: { target: { kind: 'task', id: TASK_ID } },
	},
	{ title: 'List the public links', method: 'GET', path: '/api/links' },
	{ title: 'Delete a public link', method: 'DELETE', path: '/api/links', query: { id: LINK_ID } },
	{
		title: 'Get a POST when a human adds a task or comments in a project',
		method: 'POST',
		path: '/api/webhooks',
		body: { url: 'https://hooks.example/wake', projectIds: [PROJECT_ID] },
	},
	{ title: 'List the webhooks and their delivery state', method: 'GET', path: '/api/webhooks' },
	{ title: 'Delete a webhook', method: 'DELETE', path: '/api/webhooks', query: { id: WEBHOOK_ID } },
	{ title: 'Add a project', method: 'POST', path: '/api/projects', body: { name: 'Garden' } },
	{
		title: 'Rename a project',
		method: 'PATCH',
		path: '/api/projects',
		query: { id: PROJECT_ID },
		body: { name: 'Home repairs' },
	},
	{
		title: 'Set a project icon',
		method: 'PATCH',
		path: '/api/projects',
		query: { id: PROJECT_ID },
		body: { icon: 'repairs' },
	},
	{
		title: 'Move a project first',
		method: 'PATCH',
		path: '/api/projects',
		query: { id: PROJECT_ID },
		body: { index: 0 },
	},
	{
		title: 'Add a section to a project',
		method: 'POST',
		path: '/api/sections',
		body: { projectId: PROJECT_ID, name: 'Next week' },
	},
	{
		title: 'Rename a section and move it first',
		method: 'PATCH',
		path: '/api/sections',
		query: { id: SECTION_ID },
		body: { name: 'This week', index: 0 },
	},
	{
		title: 'Show a section’s pending count badge',
		method: 'PATCH',
		path: '/api/sections',
		query: { id: SECTION_ID },
		body: { counter: 'badge' },
	},
	{ title: 'Add a label', method: 'POST', path: '/api/labels', body: { name: 'waiting', color: 'orange' } },
	{
		title: 'Rename and recolor a label',
		method: 'PATCH',
		path: '/api/labels',
		query: { id: LABEL_ID },
		body: { name: 'blocked', color: 'red' },
	},
	{
		title: 'Save a place',
		method: 'POST',
		path: '/api/labels',
		body: { name: 'gym', place: { address: '1 Main St', latitude: 52.52, longitude: 13.405, radius: 100 } },
	},
	{ title: 'Add a task at a saved place', method: 'POST', path: '/api/tasks', body: { text: 'Stretch @gym' } },
	{
		title: 'Widen a saved place',
		method: 'PATCH',
		path: '/api/labels',
		query: { id: PLACE_ID },
		body: { radius: 250 },
	},
	{
		title: 'Add a current priority',
		method: 'POST',
		path: '/api/labels',
		body: { name: 'Learn AI', priority: { startDate: '2026-10-14', days: 50 } },
	},
	{ title: 'Delete a section and its tasks', method: 'DELETE', path: '/api/sections', query: { id: SECTION_ID } },
	{ title: 'Delete a label', method: 'DELETE', path: '/api/labels', query: { id: LABEL_ID } },
	{
		title: 'Delete a project with its sections and tasks',
		method: 'DELETE',
		path: '/api/projects',
		query: { id: PROJECT_ID },
	},
	{ title: 'Delete a task and its subtasks', method: 'DELETE', path: '/api/tasks', query: { id: TASK_ID } },
];

/** Unencoded, so the `<task-id>` placeholder reads as one. Real ids are URL safe. */
export const examplePath = ({ path, query }: Example) =>
	query
		? `${path}?${Object.entries(query)
				.map(([key, value]) => `${key}=${value}`)
				.join('&')}`
		: path;

function curl(origin: string, example: Example): string {
	const parts = [`curl -X ${example.method} "${origin}${examplePath(example)}"`, '-H "Authorization: Bearer $TOKEN"'];
	if (example.body !== undefined) {
		parts.push(`-H 'Content-Type: application/json'`, `-d '${JSON.stringify(example.body)}'`);
	}
	return parts.join(' \\\n  ');
}

export function startDocs(origin: string): string {
	return `# ProcrastiMate

ProcrastiMate is a personal task manager in the spirit of Todoist: tasks with due dates and times, repeats, priorities, reminders, subtasks, and comments, sorted into projects, sections, and labels. Its owner can give an AI agent an account of its own that reads and changes their tasks, organizes their projects and labels, and publishes read-only links over this HTTP API. Everything the agent does is credited to it in the owner's apps.

## Get a token

An agent cannot sign up or sign in. Ask the owner to open Settings in the ProcrastiMate app, add an AI account under AI accounts, and press Generate token. The token looks like \`pm.<ownerId>.<secret>\`, is shown once, and stops working when the owner deletes the account.

## Authenticate

Send the token on every request:

\`\`\`
Authorization: Bearer pm.<ownerId>.<secret>
\`\`\`

JSON bodies also need \`Content-Type: application/json\`.

## Read the reference

With the token, these list every route it may use:

- \`GET ${origin}/api/docs/agent\`: a guide with an example per route, in Markdown.
- \`GET ${origin}/api/docs/openapi\`: the same routes as OpenAPI 3.1.

\`\`\`
curl -H "Authorization: Bearer $TOKEN" ${origin}/api/docs/agent
\`\`\`
`;
}

function routeTable(): string {
	const rows = agentRoutes.map(
		route =>
			`| ${route.method} | \`${route.path}\` | ${[route.summary, route.description].filter(Boolean).join('. ')} |`,
	);
	return ['| Method | Path | What it does |', '| --- | --- | --- |', ...rows].join('\n');
}

export function agentDocs(origin: string): string {
	const examples = agentExamples.map(example => `### ${example.title}\n\n\`\`\`\n${curl(origin, example)}\n\`\`\``);
	return `# ProcrastiMate agent API

Base URL: \`${origin}\`. Send \`Authorization: Bearer <token>\` on every request and \`Content-Type: application/json\` with every body. You act as your AI account in your owner's whole space. You may edit every task, project, section, and label in it, and publish read-only links to it. The apps show what you create, complete, or change as yours.

The full schemas, as OpenAPI 3.1, are at \`GET ${origin}/api/docs/openapi\`.

## Routes

These are the only routes a token may call. Every other route answers \`403 FORBIDDEN\`.

${routeTable()}

\`?id=\` names what a route acts on: a task on the task routes, a comment on the comment routes, and likewise an image, project, section, label, link, or webhook. Ids come from \`GET /api/view\`, \`GET /api/links\`, or what a route returns. \`?space=\` is optional and defaults to the owner's space, the only one an AI account can reach. On \`GET /api/view\`, narrow the response with \`tasks=open\` (skip completed tasks and subtasks under completed parents), \`tasks=none\` (only projects, sections, and labels), \`project=<id>\`, \`task=<id>\`, or \`clients=false\` (skip client stamps and return \`null\`).

## Tasks

- \`title\` is one line and \`notes\` is free text; links in either open in the apps.
- \`due\` is \`{ "date": "YYYY-MM-DD", "time": "HH:mm" | null }\` in the owner's time zone, or \`null\` for no date.
- \`priority\` is 1 (most urgent) to 4 (none).
- \`completedAt\` is epoch milliseconds, or \`null\` while the task is open.
- \`parentId\` makes a subtask. Deleting a task deletes its subtasks. A subtask under a completed task counts as done everywhere the apps list, count, or notify, even while its own \`completedAt\` is \`null\`, and reopening the parent brings it back.
- \`attachments\` lists the task's images as \`{ id, width, height }\` and its other files as \`{ id, name, type, bytes }\`. Download an image with \`GET /api/images?id=<id>&size=full\` or \`size=thumb\`. Download any other file with \`size=file\`, which answers its \`bytes\` bytes and honours \`Range\`; a file another device is still uploading answers \`404\`. You can reorder or remove attachments by sending \`attachments\` to \`PATCH /api/tasks\`, but not upload new ones.
- \`github\` lists the GitHub issues and pull requests attached to the task, as \`{ repo: "owner/name", number, kind: "issue" | "pull" }\`. The apps show each with its live title and state. Attach or detach them by sending the whole list to \`PATCH /api/tasks\`.
- \`text\` on \`POST /api/tasks\` reads like the app's quick add, for example \`Water the plants every 2 weeks p2\` or \`Email Sam fri 10am remind me 30m before\`. Phrases it recognizes are removed from the title. Explicit fields such as \`title\` or \`priority\` win over what it parsed.
- \`clients\` says which app created the task (\`created\`) and which wrote to it last (\`edited\`, the creation until anything else changes it), so you know where and how it was captured. Each is \`{ kind, version, device, os, timeZone, at }\`: \`kind\` is \`web\`, \`ios\`, or \`api\` (this API, scripts, and integrations), \`device\` is a model such as \`iPhone17,1\`, a browser such as \`Chrome\`, or an \`api\` caller's \`User-Agent\`, \`timeZone\` is the device's, and \`at\` is when the server took the write, in epoch milliseconds. Unknown parts are \`null\`, and \`created\` or \`edited\` is \`null\` for writes from before the server recorded apps. It is read only and never shown in the apps. \`GET /api/view\` and every route that returns a task include it.

## People

- \`GET /api/people?q=\` lists everyone with an account, with their email, and the space's AI accounts, matched on a name or email prefix; an empty \`q\` lists them all. A task's \`createdBy\` and \`completedBy\`, and a comment's author, are these ids.
- The apps show a task's \`createdBy\` as who made it. When you file a task for someone, such as a request they sent you, send \`createdBy\` with their id to \`PATCH /api/tasks\` so the apps credit them. It needs your owner's whole space, and the id must be someone \`GET /api/people\` lists or the owner. History keeps naming you as the one who wrote the task.

## Comments

- Comments are how you talk with the people on a task. The owner and anyone the task is shared with see them in the apps, with your name and an \`AI\` badge, and unread ones light up on the task's row.
- \`body\` is free text; links in it open in the apps. You may edit or delete only your own comments.

## Reactions

- A reaction answers a task with one emoji: 👍 👎 👀 🛑 ❓. It shows on the task's row in the apps with who reacted. Each person, you included, has at most one per task.
- \`PUT /api/reactions?id=<task>\` with \`{ "emoji": "❓" }\` sets yours, replacing the one you had, and \`{ "emoji": null }\` takes it back. Sending the one you have changes nothing, so a retry is safe. It needs the task editable.
- Every task carries \`reactions\`: one \`{ emoji, authorIds }\` per emoji on it, in the order above, with who reacted oldest first.

## Projects, sections, and labels

Read them from \`GET /api/view\`. Put a task in one with \`#Project\`, \`/section\`, or \`@label\` in \`text\`, or with \`projectId\`, \`sectionId\`, and \`labelIds\`. A \`#name\` or \`@name\` that matches nothing stays in the task's title, so make the project or label first.

- A project is a list of tasks. Its name is unique, ignoring case. The apps list projects by \`order\`, then \`createdAt\`, and \`index\` moves one to that place from 0. Its \`icon\` is null for the plain \`#\`, or one of \`${PROJECT_ICONS.join('`, `')}\`. Deleting it deletes its sections and every task in it.
- A section is a heading inside one project. Its name is unique in the project, ignoring case, and \`index\` orders the sections from 0. Deleting it deletes its tasks.
- A label tags tasks across projects. Its name is unique, ignoring case, and its \`color\` is one of \`${LABEL_COLORS.join('`, `')}\`. Deleting it only takes it off its tasks.
- A saved place is a label with a \`place\`: its \`address\`, \`latitude\`, \`longitude\`, and \`radius\` in meters. \`@name\` in \`text\`, or its id in \`labelIds\`, sets the task's \`location\` to it instead of tagging the task. Its tasks are the open tasks at that spot. \`PATCH\` with \`radius\` resizes it, and its open tasks take the new radius. Renaming it renames the place on them. Deleting it leaves the place on its tasks.
- Adding a project, section, or label with a name already taken returns the existing one, so a retry never makes a duplicate.

## Public links

\`POST /api/links\` publishes a task, a project, or a label as a read-only page at its \`url\`. Anyone with the URL sees the target's open and completed tasks, their subtasks, and the projects and labels they use, without signing in. Nobody can edit through a link. Asking again for the same target returns the same link. \`DELETE /api/links?id=\` revokes it at once. The owner sees and revokes the same links in the app's share sheet. Publish only what the owner asked you to share.

## Webhooks

\`POST /api/webhooks\` registers a URL that gets a POST within a minute of the owner, or another human, adding a task or a comment in the watched \`projectIds\` (the whole space when empty). \`sectionIds\` narrows it to tasks in those sections, judged by a subtask's root, and sets \`projectIds\` to those sections' projects (rejecting unrelated \`projectIds\`); \`excludeSectionIds\` instead skips tasks whose root sits in those sections while keeping unsectioned tasks and other sections (cannot be combined with \`sectionIds\`, and every excluded section must belong to \`projectIds\` when set). Several agents can split one project this way — one per section plus a catch-all excluding the claimed sections so no event is delivered twice — and \`GET /api/webhooks\` shows who watches what. Moving a task into a watched project or section, or out of an excluded section, counts as adding it. Each event names the task's \`projectId\` and its root's \`sectionId\`. Your own writes, and any AI account's, never trigger one, so a hook can wake you without waking you for what you did. The body is a \`WebhookDelivery\`: ids, types, and counts in \`summary\`, never titles or comment text, so read the tasks through this API. Each body is signed with the \`secret\` the route returns: \`x-procrastimate-signature: sha256=<hex HMAC-SHA256 of the raw body>\`. A \`2xx\` answer moves the hook past what it was sent. Anything else resends the same delivery, with the same \`id\`, every minute; a \`404\` or \`410\`, or a day of failures, disables it, and \`GET /api/webhooks\` shows why. Registering the same URL again turns it back on from that moment and keeps its secret. Changes from before a hook was registered or while it was disabled are never sent.

## Examples

\`$TOKEN\` is your token and \`${TASK_ID}\` a task id from \`GET /api/view\`.

${examples.join('\n\n')}

## Errors

Errors are JSON \`{ "code", "message" }\`:

- \`400 BAD_REQUEST\`: the input does not match the schema, a title or name is blank, or another project, label, or section in the project already has the name.
- \`401 UNAUTHORIZED\`: the token is missing, wrong, or revoked.
- \`403 FORBIDDEN\`: the route is not open to AI accounts, or the change touches something you may not edit.
- \`404 NOT_FOUND\`: nothing with that id is visible to you.
`;
}

/** What Settings copies for the owner to paste into an AI assistant along with a new token. */
export function agentPrompt(origin: string, token: string): string {
	return `You can read and manage my tasks in ProcrastiMate, my task manager, through its HTTP API. Authenticate every request with the header \`Authorization: Bearer ${token}\`. Start by reading the API guide at ${origin}/api/docs/agent with that header; it lists every route you may call, with examples. Keep the token secret.`;
}

export function agentOpenApiFor(origin: string) {
	return { ...agentOpenApi, servers: [{ url: origin }] };
}
