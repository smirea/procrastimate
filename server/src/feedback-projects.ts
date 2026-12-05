import { and, eq } from 'drizzle-orm';
import type { FeedbackProject, FeedbackProjects } from '../../shared/api/contract';
import type { Actor } from '../../shared/auth';
import { access, projects, sections } from '../../shared/db/schema';
import type { Db } from './db/sqlite';
import { peopleById, unknownPerson } from './people';

type Ordered = { order: number; createdAt: number };
const byOrder = (a: Ordered, b: Ordered) => a.order - b.order || a.createdAt - b.createdAt;

function sectionsByProject(db: Db, owner: string): Map<string, { id: string; name: string }[]> {
	const rows = db.select().from(sections).where(eq(sections.userId, owner)).all().toSorted(byOrder);
	const grouped = new Map<string, { id: string; name: string }[]>();
	for (const row of rows) {
		const list = grouped.get(row.projectId);
		if (list) list.push({ id: row.id, name: row.name });
		else grouped.set(row.projectId, [{ id: row.id, name: row.name }]);
	}
	return grouped;
}

/**
 * The projects of this node the caller may file feedback into. Its owner gets all of them, in order. A guest gets the
 * ones shared with them to edit; a project shared by its sections stays view only, so it lists only its sections
 * shared to edit, and only while there is one (`mayAdd` in `scope.ts`). Never reads tasks. A client asks every node it
 * syncs and puts the user's own first.
 */
export async function feedbackProjects(db: Db, node: string, actor: Actor): Promise<FeedbackProjects> {
	const user = { id: actor.id, name: actor.name, kind: actor.kind, ownerId: actor.ownerId };
	const all = db.select().from(projects).where(eq(projects.userId, node)).all().toSorted(byOrder);
	const sectionsOf = all.length ? sectionsByProject(db, node) : new Map<string, { id: string; name: string }[]>();
	if (actor.id === node) {
		return {
			user,
			projects: all.map(project => ({
				id: project.id,
				name: project.name,
				icon: project.icon ?? null,
				owner: null,
				top: true,
				sections: sectionsOf.get(project.id) ?? [],
			})),
		};
	}

	const grants = db
		.select({ kind: access.kind, id: access.entityId, role: access.role })
		.from(access)
		.where(and(eq(access.grantee, actor.id), eq(access.owner, node)))
		.all();
	const roles = new Map(grants.filter(grant => grant.kind === 'project').map(grant => [grant.id, grant.role]));
	const editedSections = new Set(
		grants.filter(grant => grant.kind === 'section' && grant.role === 'edit').map(grant => grant.id),
	);
	const owner = (await peopleById(db, [node])).get(node) ?? unknownPerson(node);
	const shared: FeedbackProject[] = [];
	for (const project of all) {
		const role = roles.get(project.id);
		if (!role) continue;
		const top = role === 'edit';
		const sections = (sectionsOf.get(project.id) ?? []).filter(section => top || editedSections.has(section.id));
		if (top || sections.length) {
			shared.push({ id: project.id, name: project.name, icon: project.icon ?? null, owner, top, sections });
		}
	}
	return { user, projects: shared };
}
