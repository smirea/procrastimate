import { startSyncWorker } from 'sync-engine/client-web/worker';
import wasm from '@sqlite.org/sqlite-wasm/sqlite3.wasm?url';
import { CLIENT_HEADER } from 'shared/auth.ts';
import { syncSchema } from 'shared/db/sync.ts';
import { DATABASE_FILE } from 'shared/local-database.ts';
import { uploadQueuedFiles, uploadQueuedImages } from '../attachments/upload.ts';
import { NodeError, nodeToken } from '../nodes.ts';

/**
 * The database worker every tab starts. The engine elects one tab's worker to hold the SQLite database (OPFS) and run
 * the sync loop, and the others forward to it. The page passes its client header in the query, since a worker cannot
 * read the page's state. The page names the nodes to sync through `setSources` and starts the loop with `setToken`;
 * each node's requests then carry a token the account service signs for it, asked for with the session cookie.
 */
const query = new URL(self.location.href).searchParams;
const client = query.get('client') ?? '';
const RETRY_CAP_MS = 3000;

startSyncWorker({
	schema: syncSchema,
	// A session that is gone cannot ask for a token, and an empty one makes the node answer 401, which is what tells
	// the page to check the session.
	authorize: source =>
		nodeToken(source.id).catch(error => {
			if (error instanceof NodeError && error.status === 401) return '';
			throw error;
		}),
	filename: DATABASE_FILE,
	token: null,
	headers: client ? { [CLIENT_HEADER]: client } : {},
	// PowerSync retried every 2 s here; the engine's default 15 s cap left an edit made offline waiting that long after
	// the network came back. Keepalive pings stay on the engine's decoupled 30 s interval (answered without waking the DO).
	maxBackoff: RETRY_CAP_MS,
	beforePush: source => uploadQueuedImages(source?.id),
	locateFile: file => (file.endsWith('.wasm') ? wasm : file),
});

uploadQueuedFiles();
