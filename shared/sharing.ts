import { z } from 'zod';
import { apiTokensRowSchema, sharesRowSchema } from './db/generated/zod.ts';
import { commentSchema, labelSchema, projectSchema, sectionSchema, taskSchema } from './model.ts';
import { labelColorSchema } from './label-colors.ts';
import { reactionEmojiSchema, reactionGroupSchema } from './reactions.ts';
import { eventOrDate, taskEditFields } from './store.ts';
import { actorKindSchema, clientStampSchema, roleSchema, savedPlaceSchema, shareTargetKindSchema } from './values.ts';

/**
 * Sharing's shapes. A space is one user's tasks, projects, sections, and labels, whose rows carry
 * that user's id. The owner shares the whole space, a project, a label, or a task, with a person or as a public
 * link. See `docs/decisions/sharing.md`.
 */

/** A Better Auth user as the clients name people: the server reads it from the `user` table. */
export const personSchema = z
	.object({
		id: z.string(),
		name: z.string(),
		kind: actorKindSchema,
		ownerId: z.string().nullable(),
		/** A human's sign-in email, which only the people search carries, for the share sheet. */
		email: z.string().optional(),
	})
	.meta({ id: 'Person', description: 'A human, or an AI account with the human who owns it.' });
export type Person = z.infer<typeof personSchema>;

export const shareTargetSchema = z
	.object({ kind: shareTargetKindSchema, id: z.string() })
	.meta({ id: 'ShareTarget', description: 'What a share reaches. `id` is empty for the whole space.' });
export type ShareTarget = z.infer<typeof shareTargetSchema>;

export const shareAudienceSchema = z
	.discriminatedUnion('kind', [
		z.object({ kind: z.literal('link') }),
		z.object({ kind: z.literal('user'), userId: z.string(), role: roleSchema }),
	])
	.meta({
		id: 'ShareAudience',
		description: 'Who a new share is for: anyone with the link, read only, or one user with a role.',
		'x-inline': true,
	});
export type ShareAudience = z.infer<typeof shareAudienceSchema>;

/** How people search matches a name, on the server and on each client's instant local pass. */
export const namePrefixed = (name: string, q: string) => name.toLowerCase().startsWith(q.toLowerCase());

/** How the share sheet matches a person: a name or email prefix, and everyone for an empty query. */
const matches = (person: Person, q: string) =>
	!q || namePrefixed(person.name, q) || (person.email !== undefined && namePrefixed(person.email, q));

/**
 * Who the share sheet offers for `q`, everyone for an empty one: people the space has already met match at once, and
 * the server's answer for the same query joins them once it lands, its copy winning since it carries the email.
 * Neither offers this user, anyone the list is already shared with, or someone else's AI account, which the server
 * names for bylines but never lets anyone else share with.
 */
export function shareSuggestions({
	q,
	me,
	known,
	found,
	granted,
}: {
	q: string;
	me: string | null;
	known: readonly Person[];
	found: { q: string; people: readonly Person[] } | null;
	granted: readonly string[];
}): Person[] {
	const offered = (p: Person) => p.id !== me && (p.kind !== 'ai' || p.ownerId === me);
	const remote = found?.q === q ? found.people.filter(offered) : [];
	const local = known.filter(p => offered(p) && matches(p, q)).map(p => remote.find(r => r.id === p.id) ?? p);
	const all = [...local, ...remote.filter(p => !local.some(k => k.id === p.id))];
	return all.filter(p => !granted.includes(p.id));
}

/**
 * The share sheet's section picker: `null` is the whole project, and a tap on a section adds or drops it, the last one
 * dropped going back to the whole project, since a share always reaches something.
 */
export function toggleSection(value: readonly string[] | null, sectionId: string): string[] | null {
	if (!value) return [sectionId];
	if (!value.includes(sectionId)) return [...value, sectionId];
	const rest = value.filter(id => id !== sectionId);
	return rest.length ? rest : null;
}

/** How a person's access reads in the share sheet: their role, and the sections they reach when not the whole project. */
export function accessSummary(
	access: Pick<PersonAccess, 'role' | 'sectionIds'>,
	sections: readonly { id: string; name: string }[],
) {
	const role = access.role === 'edit' ? 'Can edit' : 'Can view';
	if (!sections.length) return role;
	if (!access.sectionIds) return `${role} · Whole project`;
	const names = sections.filter(section => access.sectionIds!.includes(section.id)).map(section => section.name);
	return `${role} · ${names.join(', ') || 'No sections'}`;
}

/** A `shares` row as the store hands it out. Revoking deletes it. */
export const shareSchema = sharesRowSchema.omit({ userId: true });
export type Share = z.infer<typeof shareSchema>;

export const shareViewSchema = z
	.object({
		id: sharesRowSchema.shape.id,
		target: shareTargetSchema,
		/** Null for a link share. */
		grantee: personSchema.nullable(),
		role: roleSchema,
		createdAt: sharesRowSchema.shape.createdAt,
		/** The public link, for a link share only. */
		url: z.string().nullable(),
	})
	.meta({ id: 'ShareView', description: 'A share as the owner sees it in the share sheet.' });
export type ShareView = z.infer<typeof shareViewSchema>;

export const personAccessSchema = z
	.object({
		grantee: personSchema,
		role: roleSchema,
		/** The project's sections this person reaches, or null for the whole target. */
		sectionIds: z.array(z.string()).nullable(),
	})
	.meta({
		id: 'PersonAccess',
		description: 'One person’s access to a shared target: a project shared whole or only some of its sections.',
	});
export type PersonAccess = z.infer<typeof personAccessSchema>;

export const targetSharesSchema = z
	.object({ people: z.array(personAccessSchema), link: shareViewSchema.nullable() })
	.meta({ id: 'TargetShares', description: 'Who has access to a target, as its share sheet lists them.' });
export type TargetShares = z.infer<typeof targetSharesSchema>;

export const grantSchema = z
	.object({
		target: shareTargetSchema,
		userId: z.string(),
		role: roleSchema,
		/** Only some sections of a project target; null shares the whole target. Never empty. */
		sectionIds: z.array(z.string()).min(1).nullable(),
	})
	.meta({
		id: 'Grant',
		description: 'What one person may reach of a target, replacing what they reached of it before.',
	});
export type Grant = z.infer<typeof grantSchema>;

export const sharedViewSchema = z
	.object({
		target: shareTargetSchema,
		owner: personSchema,
		tasks: z.array(taskSchema),
		projects: z.array(projectSchema),
		sections: z.array(sectionSchema),
		labels: z.array(labelSchema),
	})
	.meta({ id: 'SharedView', description: 'What a public link shows, read only, without signing in.' });
export type SharedView = z.infer<typeof sharedViewSchema>;

export const spaceSchema = z
	.object({ id: z.string(), owner: personSchema })
	.meta({ id: 'Space', description: 'A space shared with the signed-in user. `id` is its owner’s user id.' });
export type Space = z.infer<typeof spaceSchema>;

export const ACTIVITY_ACTIONS = [
	'created',
	'edited',
	'completed',
	'reopened',
	'deleted',
	'restored',
	'commented',
] as const;
export const activityActionSchema = z.enum(ACTIVITY_ACTIONS).meta({ id: 'ActivityAction' });
export type ActivityAction = z.infer<typeof activityActionSchema>;

export const activityEntrySchema = z
	.object({
		at: z.number().int(),
		actor: personSchema,
		action: activityActionSchema,
		/** What changed, in words that follow the actor's name: `changed due to Oct 20 and edited notes`. */
		summary: z.string(),
	})
	.meta({
		id: 'ActivityEntry',
		description: 'One change to a task, or one run of quick edits by the same actor, read from the space’s log.',
	});
export type ActivityEntry = z.infer<typeof activityEntrySchema>;

export const apiTokenSchema = apiTokensRowSchema.omit({ userId: true, tokenHash: true }).meta({
	id: 'ApiToken',
	description:
		'A token that acts as the owner’s AI account `aiUserId`, or as the owner when `aiUserId` is the owner’s own id. The secret is shown once, when it is made.',
});
export type ApiToken = z.infer<typeof apiTokenSchema>;

export const createdApiTokenSchema = z
	.object({
		id: apiTokensRowSchema.shape.id,
		token: z.string(),
		/** Instructions to paste into an AI assistant: the token and where its docs are. */
		prompt: z.string(),
	})
	.meta({
		id: 'CreatedApiToken',
		description: '`token` is `pm.<ownerId>.<secret>`, shown only this once, and `prompt` carries it.',
	});
export type CreatedApiToken = z.infer<typeof createdApiTokenSchema>;

const taskShape = taskSchema.shape;

export const titleSuggestionSchema = z
	.object({
		subject: z.string().trim().min(1).max(200),
		count: z.int().positive().max(1000),
		prompt: z.string().trim().min(1).max(20_000),
	})
	.meta({
		id: 'TitleSuggestion',
		description:
			'Sent by Feedback (`@stefan.inc/feedback-engine`) while the task keeps the name it generated. After the task is created, the server asks Gemini to summarize `prompt`, the feedback items one per line, and renames the task `<count> <subject>: <summary>` if its title has not changed by then. Any failure keeps the title.',
	});
export type TitleSuggestion = z.infer<typeof titleSuggestionSchema>;

export const agentNewTaskSchema = z
	.object({
		id: z.uuid().optional().meta({
			description:
				'A client-made UUID. Sending it again returns the task it made instead of adding another, so a client can retry a create whose answer it never got.',
		}),
		/** Read by the quick add parser, as the app's quick add reads it. */
		text: z.string().optional(),
		title: taskShape.title.optional(),
		titleMode: taskShape.titleMode.optional().meta({
			description:
				'Defaults to `literal` when an explicit `title` holds a phrase quick add would read, such as `tomorrow` or `p1`, since that phrase was not applied; otherwise `parse`.',
		}),
		notes: taskShape.notes.optional(),
		projectId: taskShape.projectId.optional(),
		sectionId: taskShape.sectionId.optional(),
		parentId: taskShape.parentId.optional(),
		labelIds: taskShape.labelIds.optional(),
		priority: taskShape.priority.optional(),
		attachments: taskShape.attachments.optional().meta({
			description:
				"Upload each one's bytes to `/api/images` first, so the task never names bytes the server cannot serve.",
		}),
		titleSuggestion: titleSuggestionSchema.optional(),
	})
	.meta({ id: 'AgentNewTask', description: 'A task the agent command API adds. It needs `text` or `title`.' });
export type AgentNewTask = z.infer<typeof agentNewTaskSchema>;

export const agentTaskEditSchema = taskEditFields
	.extend({
		createdBy: z.string().optional().meta({
			description:
				'Credits the task to another person, by a user id from `GET /api/people` or the owner’s. Only the owner and an AI account that manages the space may change it.',
		}),
	})
	.refine(...eventOrDate)
	.meta({
		id: 'AgentTaskEdit',
		description:
			'The editable fields of a task. A missing field is left alone; for nullable fields, `null` clears the value. A section moves the task into its project, and a new project without one leaves the task in no section.',
	});
export type AgentTaskEdit = z.infer<typeof agentTaskEditSchema>;

export const taskClientsSchema = z
	.object({
		created: clientStampSchema.nullable(),
		edited: clientStampSchema
			.nullable()
			.meta({ description: 'The latest write, which is the creation until another.' }),
	})
	.meta({
		id: 'TaskClients',
		description:
			'Which app created a task and which wrote to it last. Null for writes from before the server recorded apps.',
	});
export type TaskClients = z.infer<typeof taskClientsSchema>;

export const agentTaskSchema = taskSchema
	.extend({
		clients: taskClientsSchema,
		reactions: z
			.array(reactionGroupSchema)
			.meta({ description: 'Its emoji reactions in the picker’s order, each with who reacted, oldest first.' }),
	})
	.meta({
		id: 'AgentTask',
		description: 'A task with the apps that created and last changed it and its reactions, for the agent API.',
	});
export type AgentTask = z.infer<typeof agentTaskSchema>;

export const spaceViewSchema = z
	.object({
		tasks: z.array(agentTaskSchema),
		projects: z.array(projectSchema),
		sections: z.array(sectionSchema),
		labels: z.array(labelSchema),
		/** Visible task ids the caller may not edit. */
		readOnly: z.array(z.string()),
	})
	.meta({ id: 'SpaceView', description: 'What the caller sees of a space, for the agent command API.' });
export type SpaceView = z.infer<typeof spaceViewSchema>;

export const taskCommentSchema = commentSchema
	.extend({ author: personSchema })
	.meta({ id: 'TaskComment', description: 'A comment on a task with its author, for the agent command API.' });
export type TaskComment = z.infer<typeof taskCommentSchema>;

export const newCommentSchema = z
	.object({ taskId: commentSchema.shape.taskId, body: commentSchema.shape.body })
	.meta({ id: 'NewComment', description: 'A comment the agent command API adds. A blank body is refused.' });
export type NewComment = z.infer<typeof newCommentSchema>;

export const reactionChoiceSchema = z
	.object({
		emoji: reactionEmojiSchema
			.nullable()
			.meta({ description: 'The caller’s reaction, replacing any earlier one, or null to take it back.' }),
	})
	.meta({ id: 'ReactionChoice', description: 'The caller’s one reaction to a task, for the agent command API.' });
export type ReactionChoice = z.infer<typeof reactionChoiceSchema>;

export const newProjectSchema = z
	.object({ name: projectSchema.shape.name })
	.meta({ id: 'NewProject', description: 'A project the agent command API adds. A blank name is refused.' });
export type NewProject = z.infer<typeof newProjectSchema>;

export const projectEditSchema = z
	.object({
		name: projectSchema.shape.name.optional(),
		icon: projectSchema.shape.icon
			.optional()
			.meta({ description: 'Its icon from the fixed set, or null for the plain `#`.' }),
		index: z.number().int().nonnegative().optional().meta({ description: 'Its new place among the projects, from 0.' }),
	})
	.meta({
		id: 'ProjectEdit',
		description:
			'Renames a project, sets its icon, moves it among the projects, or any of these. A blank name is refused.',
	});
export type ProjectEdit = z.infer<typeof projectEditSchema>;

export const newSectionSchema = z
	.object({ projectId: sectionSchema.shape.projectId, name: sectionSchema.shape.name })
	.meta({
		id: 'NewSection',
		description:
			'A section the agent command API adds last in its project. A name the project has already returns that section.',
	});
export type NewSection = z.infer<typeof newSectionSchema>;

export const sectionEditSchema = z
	.object({
		name: sectionSchema.shape.name.optional(),
		counter: sectionSchema.shape.counter.optional().meta({
			description:
				'`badge` shows a pill on its heading: its overdue and today’s tasks, else every open task. `quiet` turns it off.',
		}),
		index: z
			.number()
			.int()
			.nonnegative()
			.optional()
			.meta({ description: 'Its new place among the project’s sections, from 0.' }),
	})
	.meta({
		id: 'SectionEdit',
		description: 'Renames a section, sets its counter, moves it among its project’s sections, or any of these.',
	});
export type SectionEdit = z.infer<typeof sectionEditSchema>;

export const newLabelSchema = z
	.object({
		name: labelSchema.shape.name,
		color: labelColorSchema.optional(),
		place: savedPlaceSchema
			.optional()
			.meta({ description: 'Makes the label a saved place: `@name` then sets a task’s `location` to it.' }),
	})
	.meta({
		id: 'NewLabel',
		description:
			'A label or saved place the agent command API adds. A name already taken, ignoring case, returns that label.',
	});
export type NewLabel = z.infer<typeof newLabelSchema>;

export const labelEditSchema = z
	.object({
		name: labelSchema.shape.name.optional(),
		color: labelColorSchema.optional(),
		radius: savedPlaceSchema.shape.radius
			.optional()
			.meta({ description: 'A saved place’s new radius in meters. The open tasks at the place take it too.' }),
	})
	.meta({
		id: 'LabelEdit',
		description: 'Renames a label, recolors it, or changes a saved place’s radius. Names stay unique ignoring case.',
	});
export type LabelEdit = z.infer<typeof labelEditSchema>;

export const newLinkSchema = z
	.object({
		target: z.object({ kind: shareTargetKindSchema.exclude(['space']), id: z.string() }),
	})
	.meta({
		id: 'NewLink',
		description:
			'A public read-only link to a task, a project, or a label. Asking again for the same target returns the same link.',
	});
export type NewLink = z.infer<typeof newLinkSchema>;
