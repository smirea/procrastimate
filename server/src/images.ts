import type { R2Bucket } from '@cloudflare/workers-types';
import { and, eq, notExists, sql, type SQL } from 'drizzle-orm';
import { access as accessTable, orphans, taskAttachments } from '../../shared/db/schema';
import { byteKeySchema, type ByteKey } from '../../shared/images';
import { readActor } from './actor';
import type { App } from './app';
import type { Db } from './db/sqlite';
import { errorResponse } from './errors';
import { imagesRoute, type Grant } from './image-bytes';
import { identify } from './sentry';
import { managesSpace } from './scope';
import { accessIn, seenBy, sightOf } from './space';

/**
 * Who may read and write attachment bytes, and which bytes are garbage: the half of attachments that needs the
 * database. The bytes themselves sit in the bucket, which `image-bytes.ts` reads and writes once this has granted the
 * request. See `docs/decisions/images.md`.
 */

/**
 * How long bytes outlive the last task that listed them. Long enough for undo, a device that deleted a task offline
 * and then restored it, and an upload whose write has not synced yet, which reaches the server first.
 */
export const IMAGE_GRACE_MS = 2 * 24 * 60 * 60 * 1000;

const IMAGE_ID = /^[A-Za-z0-9_-]{8,80}$/;

export const objectKey = (owner: string, id: string, size: ByteKey) => `${owner}/${id}/${size}`;

/**
 * Grants a request for attachment bytes, or answers why not. The owner reads every object the space stored, anyone
 * else the ones a task they see lists. Only humans write, a guest with any edit share: an upload reaches the server
 * before the write that lists it, often for a task the server has not seen yet, so it cannot be tied to one; the write
 * itself is still checked. But a file is listed before its bytes arrive, so everyone who sees its task knows the id
 * while the upload runs, and the first bytes stored under an id stay. So a guest never writes to an id listed by a
 * task it cannot edit, or it could put its own bytes behind an attachment it can only see.
 */
export async function authorizeImages(request: Request, app: App): Promise<Grant | Response> {
	const reads = request.method === 'GET' || request.method === 'HEAD';
	if (!reads && request.method !== 'PUT' && request.method !== 'POST') return errorResponse('NOT_FOUND', 'Not found');
	const actor = await readActor(request, app);
	if (!actor) return errorResponse('UNAUTHORIZED', 'Not signed in');
	if (!reads && actor.kind !== 'human') return errorResponse('FORBIDDEN', 'Not for AI accounts');
	identify(actor);
	const { db } = app;
	const query = new URL(request.url).searchParams;
	const id = query.get('id') ?? '';
	const size = byteKeySchema.safeParse(query.get('size'));
	if (!IMAGE_ID.test(id) || !size.success) return errorResponse('BAD_REQUEST', 'Needs an attachment id and size');
	const space = query.get('space');
	if (space && space !== app.ownerId) return errorResponse('NOT_FOUND', 'That space lives on another node');
	const owner = app.ownerId;
	const grant = { key: objectKey(owner, id, size.data) };
	if (actor.kind === 'human' && actor.id === owner) return grant;
	const access = accessIn(db, owner, actor);
	if (access?.role !== 'guest') return errorResponse('FORBIDDEN', 'Not shared with you');
	const listedWhere = (condition: SQL | undefined) =>
		db
			.select({ taskId: taskAttachments.taskId })
			.from(taskAttachments)
			.where(and(eq(taskAttachments.owner, owner), eq(taskAttachments.attachmentId, id), condition))
			.limit(1)
			.get();
	if (reads) {
		return listedWhere(seenBy(db, sightOf(actor, access), owner, taskAttachments.taskId))
			? grant
			: errorResponse('NOT_FOUND', 'No such attachment');
	}
	const refused = errorResponse('FORBIDDEN', 'Not yours to edit');
	if (!access.shares.some(share => share.role === 'edit')) return refused;
	if (managesSpace(access.shares)) return grant;
	const prefix = `${actor.id}:task:`;
	const edits = db
		.select({ one: sql`1` })
		.from(accessTable)
		.where(
			and(
				eq(accessTable.id, sql`${prefix} || ${taskAttachments.taskId}`),
				eq(accessTable.grantee, actor.id),
				eq(accessTable.owner, owner),
				eq(accessTable.kind, 'task'),
				eq(accessTable.entityId, taskAttachments.taskId),
				eq(accessTable.role, 'edit'),
			),
		);
	return listedWhere(notExists(edits)) ? refused : grant;
}

/** Both halves in one process, as the Bun server and the tests run them. */
export const localImages = (request: Request, app: App, bucket: R2Bucket) =>
	imagesRoute(request, bucket, () => authorizeImages(request, app));

/**
 * A node's daily sweep of its owner's attachments: lists their part of the bucket, which other nodes may share, reads
 * which attachments a live task lists, then marks the unlisted in `orphans`, clears the mark of the listed again, and deletes what stayed unlisted past the grace period.
 * Nothing on the upload path writes to the database, so the bucket's listing is what exists.
 */
export async function sweepImages(db: Db, bucket: R2Bucket, owner: string, now: number): Promise<void> {
	const stored = new Map<string, string[]>();
	let cursor: string | undefined;
	do {
		const page = await bucket.list({ prefix: `${owner}/`, cursor });
		for (const { key } of page.objects) {
			const ref = key.slice(0, key.lastIndexOf('/'));
			stored.set(ref, [...(stored.get(ref) ?? []), key]);
		}
		cursor = page.truncated ? page.cursor : undefined;
	} while (cursor);

	const referenced = new Set(
		db
			.selectDistinct({ owner: taskAttachments.owner, attachmentId: taskAttachments.attachmentId })
			.from(taskAttachments)
			.where(eq(taskAttachments.owner, owner))
			.all()
			.map(row => `${row.owner}/${row.attachmentId}`),
	);
	const marks = new Map(
		db
			.select()
			.from(orphans)
			.where(eq(orphans.userId, owner))
			.all()
			.map(row => [`${row.userId}/${row.id}`, row.orphanedAt]),
	);
	const unmark = (ref: string) => {
		const [userId, id] = ref.split('/') as [string, string];
		db.delete(orphans)
			.where(and(eq(orphans.userId, userId), eq(orphans.id, id)))
			.run();
	};
	const drop: string[] = [];
	for (const ref of stored.keys()) {
		const mark = marks.get(ref);
		if (referenced.has(ref)) {
			if (mark !== undefined) unmark(ref);
		} else if (mark === undefined) {
			const [userId, id] = ref.split('/') as [string, string];
			db.insert(orphans).values({ userId, id, orphanedAt: now }).run();
		} else if (mark <= now - IMAGE_GRACE_MS) drop.push(ref);
	}
	for (const ref of marks.keys()) if (!stored.has(ref)) unmark(ref);

	const keys = drop.flatMap(ref => stored.get(ref)!);
	for (let from = 0; from < keys.length; from += 1000) await bucket.delete(keys.slice(from, from + 1000));
	for (const ref of drop) unmark(ref);
}
