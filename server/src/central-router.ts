import { implement, ORPCError } from '@orpc/server';
import { centralContract, MARKDOWN, type NodeInfo } from '../../shared/api/contract';
import type { Actor } from '../../shared/auth';
import type { Person } from '../../shared/sharing';
import { bearer, isApiToken, tokenOwner } from './actor';
import { originOf } from './app';
import { authMethods, isPublicRegistrationOpen, setPublicRegistration } from './better-auth';
import { sessionActor, toNode, toNodeAt, type Central } from './central';
import {
	emailOf,
	homeAddress,
	hostedNodeUrl,
	humanById,
	nodeOf,
	searchHumans,
	setGrantees,
	forgotHosted,
	setHome,
	sourcesOf,
} from './central-directory';
import { nodePrompts } from '../../shared/node-prompts';
import { startDocs } from './docs';
import { submitFeedback } from './feedback-intake';
import { forgetLegacy, hasLegacy } from './import-legacy';
import { signNodeToken } from './node-token';

type Ctx = { central: Central; request: Request };

const os = implement(centralContract).$context<Ctx>();
const ok = { ok: true as const };

/** A signed-in human. An API token is a node's credential, and nothing of the account service's. */
async function requireSession({ central, request }: Ctx): Promise<Actor> {
	const token = bearer(request);
	if (token && isApiToken(token)) throw new ORPCError('FORBIDDEN', { message: 'Not for API tokens' });
	const actor = await sessionActor(request, central);
	if (!actor) throw new ORPCError('UNAUTHORIZED', { message: 'Not signed in' });
	return actor;
}

const isAdmin = ({ config }: Central, actor: Actor) => config.ownerId !== null && actor.id === config.ownerId;

/** The people a node names for `caller`, or none when the node is away: a search still lists everyone with an account. */
async function nodePeople(central: Central, request: Request, owner: string, caller: Actor | null, q: string) {
	const url = new URL(request.url);
	url.search = new URLSearchParams({ q, space: owner }).toString();
	const response = await toNode(central, owner, new Request(url, { headers: request.headers }), caller).catch(
		() => null,
	);
	if (!response?.ok) return [];
	return ((await response.json()) as { people: Person[] }).people;
}

/**
 * Has the node at `to` take `owner`'s whole space from the one at `from`, before the directory names it. The new
 * node asks the old one itself, as the owner, so this service passes the request on and never holds the data.
 */
async function moveSpace(central: Central, request: Request, owner: Actor, from: string | null, to: string | null) {
	const origin = originOf(request);
	const { key } = await central.signing();
	const { token } = await signNodeToken(key, origin, owner.id, owner, Date.now());
	const ask = new Request(new URL('/api/node/import', request.url), {
		method: 'POST',
		headers: { 'content-type': 'application/json', origin },
		body: JSON.stringify({ from: from ?? `${origin}${hostedNodeUrl(owner.id)}`, token }),
	});
	const response = await toNodeAt(central, owner.id, to, ask, owner).catch(() => null);
	if (!response?.ok) {
		const failure = (await response?.json().catch(() => null)) as { message?: string } | null;
		throw new ORPCError('BAD_GATEWAY', { message: failure?.message ?? 'The new node could not take your data' });
	}
}

/** A node on its owner's account answers who it serves and whom it trusts, which must be this user and this service. */
async function checkOwnNode(central: Central, url: string, owner: string, origin: string): Promise<void> {
	const parsed = URL.parse(url);
	const local = parsed?.hostname === 'localhost' || parsed?.hostname === '127.0.0.1';
	if (!parsed || (parsed.protocol !== 'https:' && !local) || parsed.search || parsed.hash) {
		throw new ORPCError('BAD_REQUEST', { message: 'Needs the https address of your node' });
	}
	const base = url.replace(/\/+$/, '');
	const info = await central
		.fetch(`${base}/api/node`, { signal: AbortSignal.timeout(10_000) })
		.then(response => (response.ok ? (response.json() as Promise<NodeInfo>) : null))
		.catch(() => null);
	if (!info) throw new ORPCError('BAD_GATEWAY', { message: 'No node answered at that address' });
	if (info.owner !== owner) throw new ORPCError('BAD_REQUEST', { message: 'That node belongs to another account' });
	if (info.issuer !== origin) {
		throw new ORPCError('BAD_REQUEST', { message: `That node trusts ${info.issuer}, not ${origin}` });
	}
}

export const centralRouter = os.router({
	status: os.status.handler(() => ok),
	auth: {
		methods: os.auth.methods.handler(({ context }) => authMethods(context.central.config)),
		registration: os.auth.registration.handler(async ({ context }) => {
			const allowed = isAdmin(context.central, await requireSession(context));
			return { allowed, open: allowed ? isPublicRegistrationOpen(context.central.db) : false };
		}),
		setRegistration: os.auth.setRegistration.handler(async ({ input, context, errors }) => {
			if (!isAdmin(context.central, await requireSession(context))) {
				throw errors.FORBIDDEN({ message: 'Only Stefan can change public registration.' });
			}
			setPublicRegistration(context.central.db, input.open);
			return { open: input.open };
		}),
	},
	quota: {
		reset: os.quota.reset.handler(async ({ context, errors }) => {
			if (!isAdmin(context.central, await requireSession(context))) {
				throw errors.FORBIDDEN({ message: 'Only Stefan can reset the quota.' });
			}
			if (!context.central.quota) throw errors.NOT_FOUND({ message: 'This server meters no quota.' });
			const { day, rowsRead, rowsReadLimit, rowsWritten, rowsWrittenLimit, tripped } = context.central.quota.reset();
			await context.central.hosted.resetQuota?.();
			return { day, rowsRead, rowsReadLimit, rowsWritten, rowsWrittenLimit, tripped };
		}),
	},
	me: os.me.handler(async ({ context }) => {
		const { email: _, ...person } = await requireSession(context);
		return person;
	}),
	sync: {
		token: os.sync.token.handler(async ({ context }) => {
			const actor = await requireSession(context);
			const session = (await context.central.auth.api.getSession({ headers: context.request.headers })) as {
				session?: { token: string };
			} | null;
			if (!session?.session) throw new ORPCError('UNAUTHORIZED', { message: 'Not signed in' });
			return { token: session.session.token, user: { id: actor.id, name: actor.name, email: actor.email ?? '' } };
		}),
	},
	people: {
		/**
		 * Everyone with an account, then whoever the nodes the caller reaches name beside them: AI accounts, above all.
		 * An API token asks the one node it belongs to, and `space` any one node.
		 */
		search: os.people.search.handler(async ({ input, context }) => {
			const { central, request } = context;
			const { q, space } = input.query;
			const token = bearer(request);
			if (token && isApiToken(token)) {
				const owner = tokenOwner(token);
				if (!owner) throw new ORPCError('UNAUTHORIZED', { message: 'Not signed in' });
				const url = new URL(request.url);
				url.search = new URLSearchParams({ q, space: owner }).toString();
				const response = await toNode(central, owner, new Request(url, { headers: request.headers }), null).catch(
					() => null,
				);
				if (!response) throw new ORPCError('BAD_GATEWAY', { message: 'The node did not answer' });
				if (response.status === 401 || response.status === 404 || response.status === 412) {
					throw new ORPCError('UNAUTHORIZED', { message: 'Not signed in' });
				}
				if (response.status === 403) throw new ORPCError('FORBIDDEN', { message: 'Not allowed' });
				if (!response.ok) throw new ORPCError('BAD_GATEWAY', { message: 'The node did not answer' });
				const named = ((await response.json()) as { people: Person[] }).people;
				const humans = searchHumans(central.db, q, null);
				const known = new Set(humans.map(person => person.id));
				return { people: [...humans, ...named.filter(person => !known.has(person.id))] };
			}
			const actor = await requireSession(context);
			const owners = space ? [space] : sourcesOf(central.db, actor.id).sources.map(s => s.id);
			const lists = await Promise.all(owners.map(owner => nodePeople(central, request, owner, actor, q)));
			const found = new Map(searchHumans(central.db, q, actor.id).map(person => [person.id, person]));
			for (const person of lists.flat()) {
				if (person.id !== actor.id && !found.has(person.id)) found.set(person.id, person);
			}
			return { people: [...found.values()] };
		}),
	},
	directory: {
		sources: os.directory.sources.handler(async ({ context }) => {
			const actor = await requireSession(context);
			return sourcesOf(context.central.db, actor.id);
		}),
		setHome: os.directory.setHome.handler(async ({ input, context }) => {
			const actor = await requireSession(context);
			const { central, request } = context;
			const origin = originOf(request);
			if (input.kind === 'own') await checkOwnNode(central, input.url ?? '', actor.id, origin);
			const before = nodeOf(central.db, actor.id);
			const address = homeAddress(input);
			// Rows from before nodes count as a hosted node that has not started yet: it fills itself when first asked.
			const legacy = !before && hasLegacy(central.driver, actor.id);
			const from = before ? before.url : legacy ? null : undefined;
			if (from !== undefined && from !== address) await moveSpace(central, request, actor, from, address);
			setHome(central.db, actor.id, input, Date.now(), legacy || (!!before && (before.held || before.url === null)));
			return sourcesOf(central.db, actor.id);
		}),
		forgetHosted: os.directory.forgetHosted.handler(async ({ context, errors }) => {
			const actor = await requireSession(context);
			const { central } = context;
			if (!nodeOf(central.db, actor.id)?.url) {
				throw errors.BAD_REQUEST({ message: 'Your data lives here. Move it to your own node first.' });
			}
			forgetLegacy(central.driver, actor.id);
			await central.hosted.forget(actor.id);
			forgotHosted(central.db, actor.id);
			return ok;
		}),
		refresh: os.directory.refresh.handler(async ({ input, context, errors }) => {
			const { central, request } = context;
			const owner = humanById(central.db, input.owner);
			if (!owner || !nodeOf(central.db, owner.id)?.url) throw errors.NOT_FOUND({ message: 'No such node' });
			const asOwner: Actor = { ...owner, kind: 'human', ownerId: null };
			const url = new URL('/api/shares/grantees', request.url);
			const response = await toNode(central, owner.id, new Request(url, { headers: request.headers }), asOwner).catch(
				() => null,
			);
			if (!response?.ok) throw errors.BAD_GATEWAY({ message: 'The node did not answer' });
			setGrantees(central.db, owner.id, ((await response.json()) as { grantees: string[] }).grantees);
			return ok;
		}),
		person: os.directory.person.handler(({ input, context, errors }) => {
			const person = humanById(context.central.db, input.query.id);
			if (!person) throw errors.NOT_FOUND({ message: 'No such user' });
			return person;
		}),
	},
	feedback: {
		submit: os.feedback.submit.handler(async ({ input, context }) => {
			const actor = await requireSession(context);
			const { central, request } = context;
			await submitFeedback(central, request, { ...actor, email: emailOf(central.db, actor.id) }, input);
			return ok;
		}),
	},
	node: {
		token: os.node.token.handler(async ({ input, context, errors }) => {
			const actor = await requireSession(context);
			const { central, request } = context;
			if (!nodeOf(central.db, input.audience)) throw errors.NOT_FOUND({ message: 'No such space' });
			const { key } = await central.signing();
			return signNodeToken(key, originOf(request), input.audience, actor, Date.now());
		}),
		prompts: os.node.prompts.handler(async ({ context }) => {
			const actor = await requireSession(context);
			return nodePrompts(originOf(context.request), actor.id);
		}),
		keys: os.node.keys.handler(async ({ context }) => ({
			keys: (await context.central.signing()).jwks as never,
		})),
	},
	docs: {
		start: os.docs.start.handler(
			({ context }) => new File([startDocs(originOf(context.request))], 'procrastimate.md', { type: MARKDOWN }),
		),
	},
});
