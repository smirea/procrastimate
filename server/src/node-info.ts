import type { NodeInfo } from '../../shared/api/contract';
import { syncColumns } from '../../shared/db/sync';
import type { App } from './app';

/**
 * What a node says of itself to anyone: whose space it holds and which account service it trusts, which that service
 * checks before it sends a user's devices here, and what it can do, which depends on the keys and buckets its owner
 * gave it.
 */
export function nodeInfo({ ownerId, config }: App, origin: string): NodeInfo {
	return {
		owner: ownerId,
		issuer: config.issuer ?? origin,
		version: config.sentry?.release ?? config.version,
		tables: syncColumns,
		attachments: config.attachments,
		ramble: config.ramble !== null,
		smartRamble: config.gemini !== null,
	};
}
