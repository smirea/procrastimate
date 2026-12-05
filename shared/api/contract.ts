import { oc, type RouterContractClient } from '@orpc/contract';
import { openapi, type JsonifiedClient } from '@orpc/openapi';
import { z } from 'zod';
import { pushRowSchema } from '../db/generated/zod.ts';
import { memoQuerySchema, memoTasksRequestSchema, memoTasksSchema } from '../memo-tasks.ts';
import { pushSubscriptionSchema, subscribeRequestSchema } from '../push.ts';
import {
	activityEntrySchema,
	agentNewTaskSchema,
	agentTaskEditSchema,
	agentTaskSchema,
	apiTokenSchema,
	createdApiTokenSchema,
	labelEditSchema,
	newCommentSchema,
	newLabelSchema,
	newLinkSchema,
	newProjectSchema,
	projectEditSchema,
	newSectionSchema,
	grantSchema,
	personAccessSchema,
	personSchema,
	reactionChoiceSchema,
	shareAudienceSchema,
	sharedViewSchema,
	shareTargetSchema,
	shareViewSchema,
	sectionEditSchema,
	targetSharesSchema,
	spaceViewSchema,
	taskCommentSchema,
	titleSuggestionSchema,
} from '../sharing.ts';
import { createdWebhookSchema, newWebhookSchema, webhookSchema } from '../webhooks.ts';
import { byteKeySchema } from '../images.ts';
import { githubItemSchema } from '../github.ts';
import { labelSchema, projectSchema, sectionSchema } from '../model.ts';
import { reactionGroupSchema } from '../reactions.ts';
import { shareTargetKindSchema } from '../values.ts';
import { rambleOutlineInputSchema, rambleOutlineSchema } from '../ramble/outline.ts';

/**
 * Every HTTP endpoint the clients call, as one oRPC contract. The server implements it, the web client calls it
 * through `ContractRouterClient`, and `scripts/generate` turns it into the OpenAPI document and the Swift types.
 * Better Auth's `/api/auth/*` routes and the two WebSockets are outside it.
 */

export const okSchema = z.object({ ok: z.literal(true) }).meta({ id: 'Ok' });

/** oRPC sends a `File` as its own body, so a bot reading the docs gets plain Markdown instead of a JSON string. */
export const MARKDOWN = 'text/markdown; charset=utf-8';
export const JSON_UTF8 = 'application/json; charset=utf-8';
const markdownSchema = z.file().mime(MARKDOWN);

/** Which sign-in buttons the server can offer. Empty credentials hide a provider, so CI boots without them. */
export const authMethodsSchema = z
	.object({
		email: z.boolean(),
		/** Web redirect. The iOS client id alone does not turn this on. */
		google: z.boolean(),
		/** Web redirect through the Services ID. */
		apple: z.boolean(),
		/** Public iOS client id, or null when Google sign-in on the phone is off. */
		googleIosClientId: z.string().nullable(),
		/** Native Sign in with Apple, whose audience is the bundle id. */
		appleNative: z.boolean(),
	})
	.meta({ id: 'AuthMethods' });
export type AuthMethods = z.infer<typeof authMethodsSchema>;

/** Whether the caller can toggle public sign-ups (`OWNER_USER_ID` only), and whether they are currently open. */
export const registrationStatusSchema = z
	.object({ allowed: z.boolean(), open: z.boolean() })
	.meta({ id: 'RegistrationStatus' });
export const QUOTA_RESET_PATH = '/api/quota/reset';
/** The server's daily database budget, which the `App` object meters and trips at its limit until 00:00 UTC. */
export const quotaStatusSchema = z
	.object({
		day: z.string(),
		rowsRead: z.number(),
		rowsReadLimit: z.number(),
		rowsWritten: z.number(),
		rowsWrittenLimit: z.number(),
		tripped: z.boolean(),
	})
	.meta({ id: 'QuotaStatus' });
export type QuotaStatus = z.infer<typeof quotaStatusSchema>;

export const registrationSettingSchema = z.object({ open: z.boolean() }).meta({ id: 'RegistrationSetting' });

export const pushScheduleResponseSchema = pushRowSchema.pick({ notifications: true }).meta({ id: 'PushSchedule' });
export type PushScheduleResponse = z.infer<typeof pushScheduleResponseSchema>;

export const pushKeySchema = z.object({ publicKey: z.string() }).meta({ id: 'PushKey' });

/** What the push service answered a test push with, or null when it never answered. */
const pushStatusSchema = z.object({ status: z.number().int().nullable() });

export const feedbackGithubSchema = z.object({ enabled: z.boolean() }).meta({ id: 'FeedbackGithub' });
const feedbackPostSchema = z.object({ id: z.string(), title: z.string().min(1), image: z.file(), report: z.file() });
export type FeedbackPost = z.infer<typeof feedbackPostSchema>;
export const feedbackIssueSchema = z.object({ url: z.url() }).meta({ id: 'FeedbackIssue' });
export const feedbackSectionSchema = z.object({ id: z.string(), name: z.string() }).meta({ id: 'FeedbackSection' });
export type FeedbackSection = z.infer<typeof feedbackSectionSchema>;
export const feedbackProjectSchema = z
	.object({
		id: z.string(),
		name: z.string(),
		icon: projectSchema.shape.icon,
		/** Null for the caller's own project; the space's owner for a shared project the caller may add to. */
		owner: personSchema.nullable(),
		/** Whether a task may land in no section: false for a project shared by its sections, which takes one only in them. */
		top: z.boolean(),
		/** The sections a task may land in, in the project's order. */
		sections: z.array(feedbackSectionSchema),
	})
	.meta({ id: 'FeedbackProject' });
export type FeedbackProject = z.infer<typeof feedbackProjectSchema>;
export const feedbackProjectsSchema = z
	.object({
		user: personSchema,
		projects: z.array(feedbackProjectSchema),
	})
	.meta({ id: 'FeedbackProjects' });
export type FeedbackProjects = z.infer<typeof feedbackProjectsSchema>;
export const feedbackNameInputSchema = z
	.object({
		taskId: z.string().min(1),
		placeholder: z.string().min(1),
		titleSuggestion: titleSuggestionSchema,
	})
	.meta({ id: 'FeedbackNameInput' });
export type FeedbackNameInput = z.infer<typeof feedbackNameInputSchema>;

/** Where a user's data lives: on a node this service hosts, or on their own Cloudflare account. */
export const homeSchema = z
	.object({
		kind: z.enum(['hosted', 'own']),
		/** The node's address, for `own`. Null for `hosted`. */
		url: z.string().nullable(),
	})
	.meta({ id: 'Home' });
export type Home = z.infer<typeof homeSchema>;
/** A node a device syncs: its owner, and its address, which for a node the account service hosts is a path on that service. */
export const sourceSchema = z.object({ id: z.string(), url: z.string(), name: z.string() }).meta({ id: 'Source' });
export type Source = z.infer<typeof sourceSchema>;
export const sourcesSchema = z
	.object({
		/** The caller, so a device that holds only a session knows whose node a request without a space goes to. */
		user: z.string(),
		/** Null until the user chooses, which the app asks before anything else. */
		home: homeSchema.nullable(),
		/** The user moved to a node of their own and the service still holds the copy they left, until `forgetHosted`. */
		leftover: z.boolean(),
		/** The caller's own node first, when they have one, then the node of everyone who shares with them. */
		sources: z.array(sourceSchema),
	})
	.meta({ id: 'Sources' });
export type Sources = z.infer<typeof sourcesSchema>;
export const nodePromptsSchema = z.object({ setup: z.string(), update: z.string() }).meta({
	id: 'NodePrompts',
	description: 'What a user pastes into their AI agent to set up a node of their own, and to update it.',
});
export type NodePromptsAnswer = z.infer<typeof nodePromptsSchema>;
export const nodeExportSchema = z.object({ files: z.record(z.string(), z.string()) }).meta({ id: 'NodeExport' });
export const granteesSchema = z.object({ grantees: z.array(z.string()) }).meta({ id: 'Grantees' });
export const nodeTokenSchema = z.object({ token: z.string(), expiresAt: z.number() }).meta({
	id: 'NodeToken',
	description: 'A short-lived token one node accepts as the caller, and when it stops working.',
});
export type NodeToken = z.infer<typeof nodeTokenSchema>;
const jwkSchema = z.object({
	kty: z.string(),
	crv: z.string(),
	x: z.string(),
	y: z.string(),
	kid: z.string(),
	alg: z.string(),
	use: z.string(),
});
export const keysSchema = z
	.object({ keys: z.array(jwkSchema) })
	.meta({ id: 'Keys', description: 'The public keys node tokens are signed with, as a JWK set.' });
export const nodeInfoSchema = z
	.object({
		/** The user whose space the node holds. */
		owner: z.string(),
		/** The account service whose tokens it accepts. */
		issuer: z.string(),
		/** The commit it was built from. */
		version: z.string().nullable(),
		/** Each table it syncs and that table's columns. The app shows the update prompt when it syncs one the node lacks. */
		tables: z.record(z.string(), z.array(z.string())),
		attachments: z.boolean(),
		ramble: z.boolean(),
		smartRamble: z.boolean(),
	})
	.meta({ id: 'NodeInfo' });
export type NodeInfo = z.infer<typeof nodeInfoSchema>;

const signedIn = oc.errors({ UNAUTHORIZED: {}, SERVICE_UNAVAILABLE: {} });
/** `FORBIDDEN` when the caller may not reach the space, or is an AI account on a human-only route. */
const allowed = signedIn.errors({ FORBIDDEN: {} });
const found = allowed.errors({ NOT_FOUND: {} });

/** Which space a request is for, by its owner's id. Without it, the caller's own (an AI account's owner's). */
const spaceQuery = z.object({ space: z.string().optional() });
const viewQuery = spaceQuery.extend({
	tasks: z.enum(['all', 'open', 'none']).optional(),
	project: z.string().optional(),
	task: z.string().optional(),
	clients: z.enum(['true', 'false']).optional(),
});
const byId = z.object({ id: z.string() });
const targetQuery = z.object({ kind: shareTargetKindSchema, id: z.string() });
const taskQuery = spaceQuery.extend(byId.shape);

export const peopleSchema = z.object({ people: z.array(personSchema) }).meta({ id: 'People' });
export const aiAccountsSchema = z.object({ accounts: z.array(personSchema) }).meta({ id: 'AiAccounts' });
export const sessionUserSchema = z
	.object({ id: z.string(), name: z.string(), email: z.string() })
	.meta({ id: 'SessionUser', description: 'The signed-in human.' });
export const syncTokenSchema = z.object({ token: z.string(), user: sessionUserSchema }).meta({
	id: 'SyncToken',
	description:
		"The session's bearer token, which the sync engine sends on `POST /api/sync` and `GET /api/live`, and whom the session belongs to. Clients read it as their session check.",
});
export type SyncToken = z.infer<typeof syncTokenSchema>;

export const sharesSchema = z.object({ shares: z.array(shareViewSchema) }).meta({ id: 'Shares' });
export const newShareSchema = z
	.object({ target: shareTargetSchema, audience: shareAudienceSchema })
	.meta({ id: 'NewShare' });
export const apiTokensSchema = z.object({ tokens: z.array(apiTokenSchema) }).meta({ id: 'ApiTokens' });
export const newApiTokenSchema = z
	.object({ aiUserId: apiTokenSchema.shape.aiUserId, name: apiTokenSchema.shape.name })
	.meta({ id: 'NewApiToken' });
export const taskCommentsSchema = z.object({ comments: z.array(taskCommentSchema) }).meta({ id: 'TaskComments' });
export const taskReactionsSchema = z.object({ reactions: z.array(reactionGroupSchema) }).meta({ id: 'TaskReactions' });
export const activitySchema = z.object({ entries: z.array(activityEntrySchema) }).meta({ id: 'Activity' });
export const linkPreviewSchema = z.object({ title: z.string().nullable() }).meta({ id: 'LinkPreview' });
export const linksSchema = z.object({ links: z.array(shareViewSchema) }).meta({ id: 'Links' });
export const webhooksSchema = z.object({ webhooks: z.array(webhookSchema) }).meta({ id: 'Webhooks' });

/**
 * What an AI account, or a guest of a space, may call: view, the task, project, section, label, and link commands,
 * comments, reactions, and activity. Projects, sections, labels, and links are only the owner's and an AI account's, which holds
 * a whole-space edit share. Everything else is the human owner's. The agent docs and their OpenAPI subset are generated from it, so each `summary` and
 * `description` here is what an agent reads.
 */
export const agentContract = {
	people: {
		search: allowed
			.meta(
				openapi({
					method: 'GET',
					path: '/api/people',
					inputStructure: 'detailed',
					summary: 'The people you can name',
					description:
						'Every person with an account, with their email, and the AI accounts and guests of the spaces you reach, matched on a name or email prefix of `q`. An empty `q` lists them all. A task’s `createdBy`, `completedBy`, and comment authors are these ids.',
				}),
			)
			.input(z.object({ query: spaceQuery.extend({ q: z.string() }) }))
			.output(peopleSchema),
	},
	view: allowed
		.meta(
			openapi({
				method: 'GET',
				path: '/api/view',
				inputStructure: 'detailed',
				summary: 'Everything the caller sees',
				description:
					'The tasks, projects, sections, and labels of the space, and the ids of visible tasks the caller may not edit. Narrow with `tasks=open` or `tasks=none`, `project=<id>`, `task=<id>`, or `clients=false` to read less.',
			}),
		)
		.input(z.object({ query: viewQuery }))
		.output(spaceViewSchema),
	tasks: {
		create: found
			.errors({ GONE: {} })
			.meta(
				openapi({
					method: 'POST',
					path: '/api/tasks',
					inputStructure: 'detailed',
					summary: 'Add a task',
					description:
						'`text` reads like the app’s quick add: dates, repeats, `p1` to `p4`, reminders, and `#Project` and `@label` for ones that exist. Explicit fields win over parsed ones. An `id` whose task was deleted answers 410 instead of bringing it back.',
				}),
			)
			.input(z.object({ query: spaceQuery, body: agentNewTaskSchema }))
			.output(agentTaskSchema),
		update: found
			.meta(
				openapi({
					method: 'PATCH',
					path: '/api/tasks',
					inputStructure: 'detailed',
					summary: 'Edit a task',
					description:
						'Only the fields sent change; `null` clears a nullable field. `createdBy` credits the task to someone else, the owner’s and a managing AI account’s call only.',
				}),
			)
			.input(z.object({ query: taskQuery, body: agentTaskEditSchema }))
			.output(agentTaskSchema),
		complete: found
			.meta(
				openapi({
					method: 'POST',
					path: '/api/tasks/complete',
					inputStructure: 'detailed',
					summary: 'Complete a task',
					description: 'A recurring task moves to its next date instead of closing.',
				}),
			)
			.input(z.object({ query: taskQuery }))
			.output(agentTaskSchema),
		reopen: found
			.meta(
				openapi({
					method: 'POST',
					path: '/api/tasks/reopen',
					inputStructure: 'detailed',
					summary: 'Reopen a completed task',
				}),
			)
			.input(z.object({ query: taskQuery }))
			.output(agentTaskSchema),
		delete: found
			.meta(
				openapi({
					method: 'DELETE',
					path: '/api/tasks',
					inputStructure: 'detailed',
					summary: 'Delete a task and its subtasks',
				}),
			)
			.input(z.object({ query: taskQuery }))
			.output(okSchema),
	},
	activity: {
		list: found
			.meta(
				openapi({
					method: 'GET',
					path: '/api/activity',
					inputStructure: 'detailed',
					summary: 'A task’s history',
					description: 'Who created, edited, completed, reopened, or deleted the task, and when, oldest first.',
				}),
			)
			.input(z.object({ query: taskQuery }))
			.output(activitySchema),
	},
	comments: {
		list: found
			.meta(
				openapi({
					method: 'GET',
					path: '/api/comments',
					inputStructure: 'detailed',
					summary: 'A task’s comments',
					description: '`id` is the task’s. Newest first, each with its author.',
				}),
			)
			.input(z.object({ query: taskQuery }))
			.output(taskCommentsSchema),
		create: found
			.meta(
				openapi({
					method: 'POST',
					path: '/api/comments',
					inputStructure: 'detailed',
					summary: 'Comment on a task',
					description: 'Needs the task editable. Links in `body` show as links in the apps. The caller is the author.',
				}),
			)
			.input(z.object({ query: spaceQuery, body: newCommentSchema }))
			.output(taskCommentSchema),
		update: found
			.meta(
				openapi({
					method: 'PATCH',
					path: '/api/comments',
					inputStructure: 'detailed',
					summary: 'Edit your comment',
					description: '`id` is the comment’s. Only its author may edit it.',
				}),
			)
			.input(z.object({ query: taskQuery, body: newCommentSchema.pick({ body: true }) }))
			.output(taskCommentSchema),
		delete: found
			.meta(
				openapi({
					method: 'DELETE',
					path: '/api/comments',
					inputStructure: 'detailed',
					summary: 'Delete your comment',
					description: '`id` is the comment’s. Only its author may delete it.',
				}),
			)
			.input(z.object({ query: taskQuery }))
			.output(okSchema),
	},
	reactions: {
		set: found
			.meta(
				openapi({
					method: 'PUT',
					path: '/api/reactions',
					inputStructure: 'detailed',
					summary: 'Set your reaction to a task',
					description:
						'`id` is the task’s. One of 👍 👎 👀 🛑 ❓; each person has at most one per task, so this replaces yours, and `null` takes it back. Sending the one you have changes nothing. Needs the task editable. Answers the task’s reactions after.',
				}),
			)
			.input(z.object({ query: taskQuery, body: reactionChoiceSchema }))
			.output(taskReactionsSchema),
	},
	projects: {
		create: found
			.meta(
				openapi({
					method: 'POST',
					path: '/api/projects',
					inputStructure: 'detailed',
					summary: 'Add a project',
					description: 'A name already taken, ignoring case, returns that project.',
				}),
			)
			.input(z.object({ query: spaceQuery, body: newProjectSchema }))
			.output(projectSchema),
		update: found
			.meta(
				openapi({
					method: 'PATCH',
					path: '/api/projects',
					inputStructure: 'detailed',
					summary: 'Rename or move a project',
					description:
						'`id` is the project’s. Another project’s name, ignoring case, is refused. `index` is its new place among the projects, from 0.',
				}),
			)
			.input(z.object({ query: taskQuery, body: projectEditSchema }))
			.output(projectSchema),
		delete: found
			.meta(
				openapi({
					method: 'DELETE',
					path: '/api/projects',
					inputStructure: 'detailed',
					summary: 'Delete a project with its sections and tasks',
					description: '`id` is the project’s. Every task in it goes too, subtasks included.',
				}),
			)
			.input(z.object({ query: taskQuery }))
			.output(okSchema),
	},
	sections: {
		create: found
			.meta(
				openapi({
					method: 'POST',
					path: '/api/sections',
					inputStructure: 'detailed',
					summary: 'Add a section to a project',
					description:
						'It goes last in the project. A name the project already has, ignoring case, returns that section.',
				}),
			)
			.input(z.object({ query: spaceQuery, body: newSectionSchema }))
			.output(sectionSchema),
		update: found
			.meta(
				openapi({
					method: 'PATCH',
					path: '/api/sections',
					inputStructure: 'detailed',
					summary: 'Rename or move a section',
					description: '`id` is the section’s. `index` is its new place among the project’s sections, from 0.',
				}),
			)
			.input(z.object({ query: taskQuery, body: sectionEditSchema }))
			.output(sectionSchema),
		delete: found
			.meta(
				openapi({
					method: 'DELETE',
					path: '/api/sections',
					inputStructure: 'detailed',
					summary: 'Delete a section with its tasks',
					description: '`id` is the section’s. Every task in it goes too, subtasks included.',
				}),
			)
			.input(z.object({ query: taskQuery }))
			.output(okSchema),
	},
	labels: {
		create: found
			.meta(
				openapi({
					method: 'POST',
					path: '/api/labels',
					inputStructure: 'detailed',
					summary: 'Add a label',
					description:
						'A name already taken, ignoring case, returns that label. Without `color` it gets the app’s default for the name.',
				}),
			)
			.input(z.object({ query: spaceQuery, body: newLabelSchema }))
			.output(labelSchema),
		update: found
			.meta(
				openapi({
					method: 'PATCH',
					path: '/api/labels',
					inputStructure: 'detailed',
					summary: 'Rename or recolor a label',
					description: '`id` is the label’s.',
				}),
			)
			.input(z.object({ query: taskQuery, body: labelEditSchema }))
			.output(labelSchema),
		delete: found
			.meta(
				openapi({
					method: 'DELETE',
					path: '/api/labels',
					inputStructure: 'detailed',
					summary: 'Delete a label',
					description: '`id` is the label’s. Its tasks stay and only lose the label.',
				}),
			)
			.input(z.object({ query: taskQuery }))
			.output(okSchema),
	},
	links: {
		list: found
			.meta(
				openapi({
					method: 'GET',
					path: '/api/links',
					inputStructure: 'detailed',
					summary: 'The space’s public links',
					description: 'Every read-only link the owner or an AI account made, with its `url`.',
				}),
			)
			.input(z.object({ query: spaceQuery }))
			.output(linksSchema),
		create: found
			.meta(
				openapi({
					method: 'POST',
					path: '/api/links',
					inputStructure: 'detailed',
					summary: 'Publish a task, project, or label as a read-only link',
					description:
						'Anyone with `url` sees the target, its subtasks, and their projects and labels, without signing in, until the link is deleted. Asking again for the same target returns the same link.',
				}),
			)
			.input(z.object({ query: spaceQuery, body: newLinkSchema }))
			.output(shareViewSchema),
		delete: found
			.meta(
				openapi({
					method: 'DELETE',
					path: '/api/links',
					inputStructure: 'detailed',
					summary: 'Delete a public link',
					description: '`id` is the link’s. Its `url` stops working at once.',
				}),
			)
			.input(z.object({ query: taskQuery }))
			.output(okSchema),
	},
	webhooks: {
		list: found
			.meta(
				openapi({
					method: 'GET',
					path: '/api/webhooks',
					inputStructure: 'detailed',
					summary: 'The space’s webhooks',
					description: 'Each with its delivery state; the secret is shown only when it is registered.',
				}),
			)
			.input(z.object({ query: spaceQuery }))
			.output(webhooksSchema),
		create: found
			.meta(
				openapi({
					method: 'POST',
					path: '/api/webhooks',
					inputStructure: 'detailed',
					summary: 'Get a POST when a human adds a task or comments',
					description:
						'The owner’s or a manager’s. Within a minute of a human adding tasks or comments in the watched projects, one POST carries a `WebhookDelivery` with their ids, never their text. A `2xx` answer moves the hook past them; anything else retries every minute. Changes before registering are never sent, nor are AI accounts’ own.',
				}),
			)
			.input(z.object({ query: spaceQuery, body: newWebhookSchema }))
			.output(createdWebhookSchema),
		delete: found
			.meta(
				openapi({
					method: 'DELETE',
					path: '/api/webhooks',
					inputStructure: 'detailed',
					summary: 'Delete a webhook',
					description: '`id` is the webhook’s.',
				}),
			)
			.input(z.object({ query: taskQuery }))
			.output(okSchema),
	},
	/** Uploading, `PUT` and `POST /api/images`, stays outside the contract: its body is raw bytes, and AI accounts do not upload. */
	images: {
		get: found
			.meta(
				openapi({
					method: 'GET',
					path: '/api/images',
					inputStructure: 'detailed',
					summary: 'An image on a task',
					description:
						'`id` is an image id from a task’s `attachments`, and `size` is `full` (at most 2048 px on its long side) or `thumb` (320 px). Answers the JPEG or WebP bytes. An attachment is visible when a task you can see lists it. Any other file is `size=file`, answered whole or by `Range`.',
				}),
			)
			.input(z.object({ query: spaceQuery.extend({ id: z.string(), size: byteKeySchema }) }))
			.output(z.file()),
	},
};

const status = oc.meta(openapi({ method: 'GET', path: '/api/status' })).output(okSchema);
const docsStart = oc
	.meta(openapi({ method: 'GET', path: '/api/docs', summary: 'What ProcrastiMate is and how an agent gets in' }))
	.output(markdownSchema);

/**
 * What the account service answers itself: sign-in, who the caller is, where everyone's data lives, and the tokens
 * nodes accept. Every other route it passes to a node (`docs/decisions/multi-tenant.md`).
 */
export const centralContract = {
	status,
	auth: {
		methods: oc.meta(openapi({ method: 'GET', path: '/api/auth/methods' })).output(authMethodsSchema),
		registration: allowed
			.meta(openapi({ method: 'GET', path: '/api/auth/registration' }))
			.output(registrationStatusSchema),
		setRegistration: allowed
			.meta(openapi({ method: 'PUT', path: '/api/auth/registration' }))
			.input(registrationSettingSchema)
			.output(registrationSettingSchema),
	},
	quota: {
		/** Reopens today's budget after a trip: `OWNER_USER_ID` alone. A server with no meter (Bun) answers 404. */
		reset: found.meta(openapi({ method: 'POST', path: QUOTA_RESET_PATH })).output(quotaStatusSchema),
	},
	me: allowed.meta(openapi({ method: 'GET', path: '/api/me' })).output(personSchema),
	sync: {
		/** The session's bearer and whom it belongs to, which clients read as their session check. Human users only. */
		token: allowed.meta(openapi({ method: 'GET', path: '/api/sync/token' })).output(syncTokenSchema),
	},
	people: { search: agentContract.people.search },
	directory: {
		/** Where the caller's data lives and every node their devices sync. */
		sources: allowed.meta(openapi({ method: 'GET', path: '/api/directory/sources' })).output(sourcesSchema),
		/**
		 * Chooses where the caller's data lives. A node of their own is asked who it serves before it is stored. When
		 * the caller already had a node, the new one first takes the whole space from it, and the old copy stays where
		 * it was until `forgetHosted`.
		 */
		setHome: allowed
			.errors({ BAD_REQUEST: {}, BAD_GATEWAY: {} })
			.meta(openapi({ method: 'PUT', path: '/api/directory/home' }))
			.input(homeSchema)
			.output(sourcesSchema),
		/** Deletes the copy of the caller's space this service still holds after they moved to a node of their own. */
		forgetHosted: allowed
			.errors({ BAD_REQUEST: {} })
			.meta(openapi({ method: 'DELETE', path: '/api/directory/hosted' }))
			.output(okSchema),
		/**
		 * A node on its owner's account says its share list changed. Anyone may call it, so the service believes nothing
		 * in the request: it asks the node it has on record for `owner` and keeps what that answers.
		 */
		refresh: oc
			.errors({ NOT_FOUND: {}, BAD_GATEWAY: {} })
			.meta(openapi({ method: 'POST', path: '/api/directory/refresh' }))
			.input(z.object({ owner: z.string() }))
			.output(okSchema),
		/** A user by id, for a node that names someone it has not met. Needs no session: the id is the secret. */
		person: oc
			.errors({ NOT_FOUND: {} })
			.meta(openapi({ method: 'GET', path: '/api/directory/person', inputStructure: 'detailed' }))
			.input(z.object({ query: byId }))
			.output(z.object({ id: z.string(), name: z.string() })),
	},
	feedback: {
		/**
		 * Feedback about the app, from anyone signed in, filed as a task in the service owner's `Feedback` project with
		 * the sender named in its notes. The Feedback editor's webhook request: multipart `id`, `title`, `image` (PNG),
		 * and `report` (`feedback.json`). A retry of the same `id` files nothing twice. See `docs/decisions/feedback.md`.
		 */
		submit: allowed
			.errors({ BAD_GATEWAY: {}, PAYLOAD_TOO_LARGE: {} })
			.meta(openapi({ method: 'POST', path: '/api/feedback/submit' }))
			.input(feedbackPostSchema)
			.output(okSchema),
	},
	node: {
		/** A token `audience`'s node accepts as the caller, for an hour. */
		token: found
			.meta(openapi({ method: 'POST', path: '/api/node-token' }))
			.input(z.object({ audience: z.string() }))
			.output(nodeTokenSchema),
		keys: oc.meta(openapi({ method: 'GET', path: '/api/keys' })).output(keysSchema),
		/** What the caller pastes into their AI agent to run a node on their own Cloudflare account, and to update it. */
		prompts: allowed.meta(openapi({ method: 'GET', path: '/api/node-prompts' })).output(nodePromptsSchema),
	},
	docs: { start: docsStart },
};

/** What a node answers: one user's space, for its owner, their AI accounts, and the people they shared with. */
export const nodeContract = {
	...agentContract,
	status,
	quota: {
		/** Reopens today's budget after a trip on a standalone node: its owner alone. */
		reset: found.meta(openapi({ method: 'POST', path: QUOTA_RESET_PATH })).output(quotaStatusSchema),
	},
	/** Who an API token acts as, which is how a launcher checks one. A session asks the account service. */
	me: allowed.meta(openapi({ method: 'GET', path: '/api/me' })).output(personSchema),
	node: {
		info: oc.meta(openapi({ method: 'GET', path: '/api/node' })).output(nodeInfoSchema),
		/** The whole space as a backup's files, for the node its owner is moving to. The owner's alone. */
		export: allowed.meta(openapi({ method: 'GET', path: '/api/node/export' })).output(nodeExportSchema),
		/**
		 * Replaces this node's space with the one at `from`, asked for with `token`. The account service calls it as the
		 * owner while it still lists the old node, so no device syncs this one yet.
		 */
		import: allowed
			.errors({ BAD_GATEWAY: {} })
			.meta(openapi({ method: 'POST', path: '/api/node/import' }))
			.input(z.object({ from: z.string(), token: z.string() }))
			.output(z.object({ rows: z.record(z.string(), z.number()) })),
	},
	push: {
		key: oc
			.errors({ SERVICE_UNAVAILABLE: {} })
			.meta(openapi({ method: 'GET', path: '/api/push/key' }))
			.output(pushKeySchema),
		test: signedIn
			.errors({
				GONE: { data: pushStatusSchema },
				BAD_GATEWAY: { data: pushStatusSchema },
			})
			.meta(openapi({ method: 'POST', path: '/api/push/test' }))
			.input(z.object({ subscription: pushSubscriptionSchema }))
			.output(okSchema),
		/** Registers this device's subscription. A browser that paired again as a new device replaces its old entry. */
		subscribe: allowed
			.meta(openapi({ method: 'PUT', path: '/api/push/subscription' }))
			.input(subscribeRequestSchema)
			.output(okSchema),
		unsubscribe: allowed.meta(openapi({ method: 'DELETE', path: '/api/push/subscription' })).output(okSchema),
		/** What the server will deliver to this device, soonest first. For inspecting a run, not a user path. */
		schedule: allowed.meta(openapi({ method: 'GET', path: '/api/push/schedule' })).output(pushScheduleResponseSchema),
	},
	ai: {
		list: allowed.meta(openapi({ method: 'GET', path: '/api/ai' })).output(aiAccountsSchema),
		/** Also shares the owner's whole space with it, to edit. */
		create: allowed
			.meta(openapi({ method: 'POST', path: '/api/ai' }))
			.input(z.object({ name: personSchema.shape.name }))
			.output(personSchema),
		/** Deletes the account, its tokens, and its share. */
		delete: found
			.meta(openapi({ method: 'DELETE', path: '/api/ai', inputStructure: 'detailed' }))
			.input(z.object({ query: byId }))
			.output(okSchema),
	},
	shared: {
		/** What a public link shows. Needs no session; the token names the owner. */
		view: oc
			.errors({ NOT_FOUND: {}, SERVICE_UNAVAILABLE: {} })
			.meta(openapi({ method: 'GET', path: '/api/shared', inputStructure: 'detailed' }))
			.input(z.object({ query: z.object({ token: z.string() }) }))
			.output(sharedViewSchema),
	},
	/** The owner's shares of their own space. Human owners only. */
	shares: {
		/** Shares the caller's own space with a user, by role, or with anyone holding the link, read only. */
		create: found
			.meta(openapi({ method: 'POST', path: '/api/shares' }))
			.input(newShareSchema)
			.output(shareViewSchema),
		list: allowed.meta(openapi({ method: 'GET', path: '/api/shares' })).output(sharesSchema),
		delete: found
			.meta(openapi({ method: 'DELETE', path: '/api/shares', inputStructure: 'detailed' }))
			.input(z.object({ query: byId }))
			.output(okSchema),
		/** A guest gives up everything this space shares with them. */
		leave: allowed
			.meta(openapi({ method: 'DELETE', path: '/api/shares/mine', inputStructure: 'detailed' }))
			.input(z.object({ query: spaceQuery }))
			.output(okSchema),
		/** Everyone the owner shares with, which the account service reads from a node on its owner's account. */
		grantees: allowed.meta(openapi({ method: 'GET', path: '/api/shares/grantees' })).output(granteesSchema),
		/** Who has access to a project, label, or task: each person once, with the sections of a project they reach. */
		target: allowed
			.meta(openapi({ method: 'GET', path: '/api/shares/target', inputStructure: 'detailed' }))
			.input(z.object({ query: targetQuery }))
			.output(targetSharesSchema),
		/** Sets what one person reaches of a target, replacing their shares of it and of its sections in one step. */
		grant: found
			.errors({ BAD_REQUEST: {} })
			.meta(openapi({ method: 'PUT', path: '/api/shares/grant' }))
			.input(grantSchema)
			.output(personAccessSchema),
		/** Stops sharing a target, and every section of a project, with one person. */
		revoke: found
			.meta(openapi({ method: 'DELETE', path: '/api/shares/grant', inputStructure: 'detailed' }))
			.input(z.object({ query: targetQuery.extend({ userId: z.string() }) }))
			.output(okSchema),
	},
	ramble: {
		/**
		 * Ramble's smart parse: Gemini reads the transcript, applies the speaker's corrections, and returns the tasks as
		 * an outline the client resolves. Human users only. `SERVICE_UNAVAILABLE` without a key, `BAD_GATEWAY` when Gemini
		 * fails; the client keeps the grammar's tasks either way.
		 */
		outline: allowed
			.errors({ BAD_GATEWAY: {} })
			.meta(openapi({ method: 'POST', path: '/api/ramble/outline' }))
			.input(rambleOutlineInputSchema)
			.output(rambleOutlineSchema),
	},
	/**
	 * The title of the page at `url`, for a pasted link. Null when the page cannot be read: a private host, no HTML, or
	 * no answer within 5 seconds. Human users only.
	 */
	linkPreview: allowed
		.meta(openapi({ method: 'GET', path: '/api/link-preview', inputStructure: 'detailed' }))
		.input(z.object({ query: z.object({ url: z.string() }) }))
		.output(linkPreviewSchema),
	/**
	 * The title and state of the GitHub issue or pull request at `url`, as attached to a task: from GitHub's API, else
	 * the title from its page with a null state, else both null. Private repos need the server's GitHub token. Human
	 * users only.
	 */
	github: allowed
		.errors({ BAD_REQUEST: {} })
		.meta(openapi({ method: 'GET', path: '/api/github', inputStructure: 'detailed' }))
		.input(z.object({ query: z.object({ url: z.string() }) }))
		.output(githubItemSchema),
	/**
	 * The Feedback editor's GitHub Issue entry, for one account alone: the server's `OWNER_USER_ID`, Stefan's.
	 * See `docs/decisions/feedback.md`.
	 */
	feedback: {
		/** The signed-in human and the projects of this node they may post feedback into: all of their own, or the ones shared with them to edit. */
		projects: allowed
			.meta(openapi({ method: 'GET', path: '/api/feedback/projects', inputStructure: 'detailed' }))
			.input(z.object({ query: spaceQuery }))
			.output(feedbackProjectsSchema),
		/** Requests a deferred Gemini rename for a synced feedback task while its title still matches `placeholder`. */
		name: found
			.meta(openapi({ method: 'POST', path: '/api/feedback/name', inputStructure: 'detailed' }))
			.input(z.object({ query: spaceQuery, body: feedbackNameInputSchema }))
			.output(okSchema),
		/** Whether the caller gets the entry: true only for that account on a server with the token. */
		github: allowed.meta(openapi({ method: 'GET', path: '/api/feedback/github' })).output(feedbackGithubSchema),
		/**
		 * The webhook the editor posts to, as feedback-engine's `docs/webhooks.md` describes: multipart `id`, `title`,
		 * `image` (PNG), and `report` (`feedback.json`). Answers the new issue's `url`, and a failure's `message`, which
		 * the editor shows. `FORBIDDEN` for every other account, `SERVICE_UNAVAILABLE` without the token, and
		 * `BAD_GATEWAY` when GitHub refuses.
		 */
		issue: allowed
			.errors({ BAD_GATEWAY: {} })
			.meta(openapi({ method: 'POST', path: '/api/feedback/issues', successStatus: 201 }))
			.input(feedbackPostSchema)
			.output(feedbackIssueSchema),
	},
	/**
	 * The icon of the page at `url`, after redirects, as image bytes, for the icon before a link. `api.ts` answers it before the router,
	 * like image bytes. `NOT_FOUND`, cached for a day, when the site has none.
	 */
	favicon: allowed
		.errors({ BAD_REQUEST: {}, NOT_FOUND: {} })
		.meta(openapi({ method: 'GET', path: '/api/favicon', inputStructure: 'detailed' }))
		.input(z.object({ query: z.object({ url: z.string() }) }))
		.output(z.file()),
	/** Smoke tests for Sentry: each throws, so a 500 and an event in `procrastimate-worker` prove the path. */
	debug: {
		error: signedIn.meta(openapi({ method: 'POST', path: '/api/debug/error' })).output(okSchema),
	},
	/** Docs for AI agents, generated from `agentContract`. */
	docs: {
		start: docsStart,
		agent: signedIn
			.meta(openapi({ method: 'GET', path: '/api/docs/agent', summary: 'The guide to every route the caller may use' }))
			.output(markdownSchema),
		openapi: signedIn
			.meta(openapi({ method: 'GET', path: '/api/docs/openapi', summary: 'The OpenAPI subset the caller may use' }))
			.output(z.file().mime(JSON_UTF8)),
	},
	/** API tokens for the owner's AI accounts, and personal ones that act as the owner. Human owners only. */
	tokens: {
		list: allowed.meta(openapi({ method: 'GET', path: '/api/ai-tokens' })).output(apiTokensSchema),
		/** The only response that carries the secret. */
		create: found
			.meta(openapi({ method: 'POST', path: '/api/ai-tokens' }))
			.input(newApiTokenSchema)
			.output(createdApiTokenSchema),
		delete: found
			.meta(openapi({ method: 'DELETE', path: '/api/ai-tokens', inputStructure: 'detailed' }))
			.input(z.object({ query: byId }))
			.output(okSchema),
	},
	/** Notouroboros's tasks. See `docs/decisions/integrations.md`. */
	memoTasks: {
		list: signedIn
			.meta(openapi({ method: 'GET', path: '/api/memo-tasks', inputStructure: 'detailed' }))
			.input(memoQuerySchema)
			.output(memoTasksSchema),
		/** Adds the tasks whose keys the account has never seen, live or deleted, to the Inbox. */
		put: signedIn
			.meta(openapi({ method: 'PUT', path: '/api/memo-tasks' }))
			.input(memoTasksRequestSchema)
			.output(memoTasksSchema),
		/** Deletes the memo's live tasks and their subtasks. */
		delete: signedIn
			.meta(openapi({ method: 'DELETE', path: '/api/memo-tasks', inputStructure: 'detailed' }))
			.input(memoQuerySchema)
			.output(okSchema),
	},
};

/** Every route a client may call, whichever service answers it. */
export const contract = {
	...nodeContract,
	...centralContract,
	me: centralContract.me,
	node: { ...nodeContract.node, ...centralContract.node },
	docs: { ...nodeContract.docs, ...centralContract.docs },
	feedback: { ...nodeContract.feedback, ...centralContract.feedback },
};

export type ApiClient = JsonifiedClient<RouterContractClient<typeof contract>>;
