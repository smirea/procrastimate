import type { Actor } from '../../shared/auth';
import { base64urlDecode, base64urlEncode, signJwt, utf8 } from './jwt';

/**
 * The token a node accepts as proof of who is calling: an ES256 JWT the account service signs for one user and one
 * node, good for an hour. A node needs only the service's public keys to check it, so it holds no session and asks
 * nobody per request, and a token made for one node is refused by every other, so a node's owner cannot replay a
 * guest's token elsewhere.
 */

const ALGORITHM = { name: 'ECDSA', namedCurve: 'P-256' } as const;
const SIGNATURE = { name: 'ECDSA', hash: 'SHA-256' } as const;
export const NODE_TOKEN_SECONDS = 60 * 60;
/** A clock a minute off still verifies. */
const LEEWAY_SECONDS = 60;

/** A key pair as it is stored: both halves as JWK, the public one named by `kid`. */
export type StoredKey = { kid: string; privateJwk: JsonWebKey; publicJwk: JsonWebKey };
export type SigningKey = { kid: string; key: CryptoKey };

export async function generateSigningKey(): Promise<StoredKey> {
	const pair = (await crypto.subtle.generateKey(ALGORITHM, true, ['sign', 'verify'])) as CryptoKeyPair;
	const kid = base64urlEncode(crypto.getRandomValues(new Uint8Array(9)));
	const [privateJwk, publicJwk] = await Promise.all([
		crypto.subtle.exportKey('jwk', pair.privateKey),
		crypto.subtle.exportKey('jwk', pair.publicKey),
	]);
	return { kid, privateJwk, publicJwk: { ...publicJwk, kid, alg: 'ES256', use: 'sig' } as JsonWebKey };
}

export const importSigningKey = async ({ kid, privateJwk }: StoredKey): Promise<SigningKey> => ({
	kid,
	key: await crypto.subtle.importKey('jwk', privateJwk, ALGORITHM, false, ['sign']),
});

type Claims = { iss: string; aud: string; sub: string; name: string; email?: string; iat: number; exp: number };

/** `issuer` is the account service's origin and `audience` the user whose node the token is for. */
export async function signNodeToken(
	{ kid, key }: SigningKey,
	issuer: string,
	audience: string,
	actor: Actor,
	now: number,
): Promise<{ token: string; expiresAt: number }> {
	const iat = Math.floor(now / 1000);
	const claims: Claims = {
		iss: issuer,
		aud: audience,
		sub: actor.id,
		name: actor.name,
		...(actor.email ? { email: actor.email } : {}),
		iat,
		exp: iat + NODE_TOKEN_SECONDS,
	};
	const token = await signJwt({ alg: 'ES256', kid, typ: 'JWT' }, claims, key, SIGNATURE);
	return { token, expiresAt: claims.exp * 1000 };
}

/** Who a token names, when it is the account service's, for this node, and still good. Null otherwise. */
export type Verify = (token: string, audience: string, now?: number) => Promise<Actor | null>;

/** Three base64url parts: what tells a node token from a session's opaque one without checking either. */
export const looksLikeJwt = (token: string) => /^[\w-]+\.[\w-]+\.[\w-]+$/.test(token);

/** The expiry timestamp (epoch ms) of a verified node token, used to bound a live sync socket's lifetime. */
export function tokenExpiry(token: string): number | null {
	const body = token.split('.')[1];
	const claims = body ? parse<Partial<Claims>>(body) : null;
	return typeof claims?.exp === 'number' ? claims.exp * 1000 : null;
}

function parse<T>(part: string): T | null {
	try {
		return JSON.parse(new TextDecoder().decode(base64urlDecode(part))) as T;
	} catch {
		return null;
	}
}

/**
 * Checks tokens against the account service's keys, which `load` fetches. The keys are kept until a token names one
 * that is not among them, which is how a rotated key arrives, and are asked for again at most once a minute, so a
 * flood of bad tokens does not become a flood of key requests. `issuer` null skips the check, for a node that shares
 * a process with the service it trusts.
 */
export function tokenVerifier(load: () => Promise<JsonWebKey[]>, issuer: string | null): Verify {
	const keys = new Map<string, CryptoKey>();
	let loadedAt = 0;
	const refresh = async (now: number) => {
		loadedAt = now;
		keys.clear();
		for (const jwk of await load()) {
			const kid = (jwk as { kid?: string }).kid;
			if (kid) keys.set(kid, await crypto.subtle.importKey('jwk', jwk, ALGORITHM, false, ['verify']));
		}
	};
	return async (token, audience, now = Date.now()) => {
		const [head, body, signature, ...rest] = token.split('.');
		if (!head || !body || !signature || rest.length) return null;
		const header = parse<{ alg?: string; kid?: string }>(head);
		const claims = parse<Partial<Claims>>(body);
		if (header?.alg !== 'ES256' || !header.kid || !claims) return null;
		if (!keys.has(header.kid) && now - loadedAt > 60_000) await refresh(now);
		const key = keys.get(header.kid);
		if (!key) return null;
		const valid = await crypto.subtle.verify(SIGNATURE, key, base64urlDecode(signature), utf8(`${head}.${body}`));
		if (!valid) return null;
		const seconds = now / 1000;
		if (typeof claims.exp !== 'number' || claims.exp + LEEWAY_SECONDS < seconds) return null;
		if (claims.aud !== audience || typeof claims.sub !== 'string' || !claims.sub) return null;
		if (issuer !== null && claims.iss !== issuer) return null;
		return { id: claims.sub, name: claims.name ?? '', kind: 'human', ownerId: null, email: claims.email };
	};
}
