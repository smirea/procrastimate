# Multi-tenant: accounts here, data on nodes

ProcrastiMate is for Stefan and a small circle he lets in (TestFlight friends). Accounts live in one place, Stefan's Cloudflare. Each user's tasks live on a **node**: one the service hosts, or one on the user's own Cloudflare account, on the free plan. The code is the same either way, and a user can move between the two. Sharing crosses nodes: what is shared stays on its owner's node, and a guest's devices sync that node too.

## The two halves

- **The account service knows who, never what.** It is the Worker at `procrastimate.stf.lol` and its one `Central` Durable Object (`server/src/central.ts`, `central-object.ts`): Better Auth's users and sessions, the directory (`nodes`, `pointers` in `server/src/db/central-schema.ts`), and the key node tokens are signed with. It holds no task. Its routes are `centralContract` in `shared/api/contract.ts`, served by `server/src/central-router.ts`.
- **A node is one user's space.** The `Space` Durable Object (`server/src/space-object.ts`): one sync-engine space in its own SQLite, the whole task API on top (`server/src/api.ts`, `router.ts`), its sync sockets, its attachments, its people, its pushes and webhooks. One object per user, named by the user id. Everything in [Sync](sync.md), [Sharing](sharing.md), and [Sync tokens and access](sync-auth.md) is true of one node.
- **The same class runs in both places.** The service's Worker (`server/src/worker.ts`, `wrangler.jsonc`) holds a `Space` per user it hosts, at `/n/<userId>/api/*` on its own origin. A user's own Worker (`server/src/node-worker.ts`, `wrangler.node.jsonc`) holds exactly one, at `https://procrastimate-node.<their subdomain>.workers.dev/api/*`. Both go through `serveNode` (`server/src/worker-node.ts`), so a fix to a node is a fix to both.
- **Stefan can read a hosted node and cannot read an own one.** That is the whole trade-off the choice screen states. Nothing else differs for the user.

## Who is calling a node

- **A node token.** An ES256 JWT the account service signs (`server/src/node-token.ts`): `iss` is the service's origin, `aud` the user whose node it is for, `sub` and the name the caller, good for an hour. A signed-in client asks `POST /api/node-token {audience}`; the public keys are at `GET /api/keys`. A node checks the token against those keys alone, so it holds no session and asks nobody per request, and a token made for one node is refused by every other, so a node's owner cannot replay a guest's token elsewhere. The verifier keeps the keys until a token names one it lacks, and asks again at most once a minute.
- **What stands in front of a node** (`server/src/node-host.ts`) works out the caller before the node sees the request and passes it in headers the host alone sets (`server/src/caller.ts`), together with the credential's expiry timestamp so live delta WebSockets (`server/src/live.ts`) close once the short-lived token expires without storing sessions on the node. A node token is checked against the service's keys. An API token `pm.<owner>.<secret>` is the node's own to check. On a hosted node a session cookie is asked of the service, which is how a browser loads an image. A file opened in a browser tab carries the node token as `?bearer=` on `/api/images` only, since a navigation carries no header.
- **Clients keep a token for at most 50 minutes**, drop them all when a node refuses one or the user's name changes (a token carries the name), and ask again.
- **A node keeps the names it met.** A human's name arrives with the token they signed with, or when the owner shares with them, and is kept in the node's `people` table (`server/src/people.ts`), so activity and comments name people without asking the service. A rename on either client drops the tokens and calls `/api/me` on every node the device syncs, so the name is current at once.

## The gateway

- **One origin still works for everything that knows only one.** A request the account service does not answer itself it passes to a node (`server/src/central-api.ts`, `toNode`): an API token goes to its owner's node, a public link `<ownerId>.<shareId>` to its owner's, and a session to its own user's node, or to the one `?space=` names. The node decides what the caller may do. So agents, the `procrastimate` CLI, Tinycast, Notouroboros, webhooks, and public links need no change and no directory.
- **Clients use it for RPC and skip it for volume.** Both clients call the oRPC routes on the service's origin. Sync (`POST /api/sync`, `GET /api/live`), attachment bytes, and Ramble's socket go straight to the node, with a node token, so a hosted user's sync costs one hop and an own-node user's bytes never touch Stefan's account.
- **No home, no data.** Until a user has chosen where their data lives, the gateway answers `412` and the directory lists no source, so nothing syncs.

## The directory

- **`nodes`** has one row per user who chose: `url` null for a hosted node, or the address of their own. `held` says the service still holds a copy of the space. **`pointers`** says `owner` shares something with `grantee`, which is all the service knows about anyone's tasks.
- **`GET /api/directory/sources`** answers `{ user, home, leftover, sources }`: the caller's own node first, then the node of everyone who shares with them. A hosted node's `url` is the path `/n/<id>`, which a client resolves against the address it reached the service at, since the service cannot name that address behind a development proxy.
- **A node says when its share list changed** (`POST /api/directory/refresh`), and the pointers follow. A hosted node's word comes over an internal path only its own Worker can use. A node on its owner's account is not believed: the service asks it back at the address on record, since anyone can call the service.
- **Choosing a home** is `PUT /api/directory/home`. For an own node the service first reads `GET <address>/api/node` and refuses unless it names this user as `owner` and this service as `issuer`. Then the new node pulls the whole space from the old one (`server/src/node-move.ts`): an export asked for with a token signed for the owner, so the two nodes never need to know each other and the service never holds the data. Only then does the directory name the new node, so no device wrote to it meanwhile. Every device takes a fresh snapshot, because a new node is a new space.
- **The old hosted copy stays until asked to go.** After a move away, `leftover` is true and Settings offers to delete it (`DELETE /api/directory/hosted`): the node, its attachment bytes, its backups, and the user's rows in the old shared tables. Moving back is one tap, and the own node keeps its copy.
- **Attachment bytes do not move.** They are objects in a bucket, not rows. After a move, tasks keep their attachment entries and the bytes stay on the old node. Copying them is not built.

## Clients

- **One sync source per node.** Both clients run sync-engine's multi-source client (`createSyncSources` on the web, `SyncSources` in Swift): each node is a source with its own cursor, outbox, and token, and rows carry the source they came from. Ids are unique per node, not across nodes. A source that leaves the list has its rows dropped, so a list is only ever replaced by a whole one, never by a failed or partial read.
- **The last list is kept on the device**, so a launch offline still knows its nodes. While the app is in front it asks the service again every five minutes (and when returning to the tab after 15 seconds), which is how a project someone just shared shows up: nothing else tells a device that another user's node now has something for it.
- **Web:** `app-web/src/lib/nodes.ts` (addresses and tokens, also in the database worker and the feedback popup) and `home.svelte.ts` (the directory, choosing, moving, leaving, the export). **iOS:** `app-ios/Sources/App/Sync/Nodes.swift` is both, and `SyncClient` hands the engine its sources.
- **Leaving** what someone shares is the guest's own act: Settings lists each sharer under "Shared with you", and Leave removes the guest's shares on that node, which drops the pointer, the source, and the rows.
- **"Download everything"** in Settings reads `GET /api/node/export` from the user's own node: the same files a backup holds, as one JSON file. The web downloads it; iOS hands it to the share sheet.

## Onboarding and moving

- **Sign up, then choose.** A new account sees "Where should your tasks live?" before anything else (`ChooseHome.svelte`, `ChooseHomeView.swift`): with ProcrastiMate, or on your own Cloudflare. Each card says what it means in a few bullets, including that either way it all runs on Cloudflare's free plan.
- **Own means a prompt, not a wizard.** The user copies a prompt into their AI agent, which clones the public repository, logs Wrangler in, and runs `bun run deploy:node --owner <id> --issuer <service>` (`scripts/deploy-node.ts`). The user pastes the address the agent reports. `--files` adds an R2 bucket for attachments and the node's backup; R2 is free at this size but asks the account for a payment method, so a node runs without it and says it stores no attachments.
- **Hosted shows the way out.** Choosing hosted shows a note that the user can move later from Settings, with the same prompt behind a button. Settings' "Your data" has it for good.
- **The prompts come from the service** (`GET /api/node-prompts`, `shared/node-prompts.ts`), filled in with the user's id and the service's origin, so a better prompt reaches every client with the next deploy and no app update.

## Updates

- **Schema changes stay additive**, as before, so an older node works with a newer app for everything it already has.
- **A node is behind when the app syncs a table or column the node lacks** (`nodeBehind`, against `GET /api/node`'s `tables`), never for having more. Both clients check the user's own node at launch and show "Your node needs an update" with the update prompt (`git pull && bun install && bun run deploy:node`, which remembers its settings in `.node.json`). Until then some changes do not save, and everything the node already has keeps working.
- **Hosted nodes update with the service's deploy.** The web follows a deploy by itself: when a new service worker takes over an open tab, the tab reloads the next time it is hidden with no sheet open and no field focused, and a tab that comes back into view asks for a new build at most every 15 minutes (`app-web/src/lib/stale-build.ts`). iOS updates through TestFlight's automatic updates.

## A node's own work

- **Alarms, not a minute cron.** A node sleeps between requests. Instead of a cron waking every user's node every minute, each node sets one alarm for the earliest of its next push, its webhooks' next run, and its daily backup (`server/src/node-schedule.ts`). The service keeps one daily cron, for its own backup.
- **Backups are per node.** The service dumps accounts and the directory to `sqlite/<day>/`; each hosted node dumps itself to `nodes/<owner>/<day>/` in the same bucket, and a node on its owner's account to its own bucket when it has one. A staged restore loads at `restore/pending/` for the service and `restore/<owner>/` for a node.
- **A node on its owner's account needs two settings**, `OWNER_USER_ID` and `AUTH_ISSUER`. It makes its own push keys on first use. Ramble, smart naming, and attachments are off until its owner gives it the keys or the bucket, and `GET /api/node` says which it has. It reports nothing to Sentry.

## From one database to nodes

- **`App` became `Central`** by a `renamed_classes` migration, so the account service keeps the database that held everyone's rows. The first start in such a database gives every existing user a hosted node and turns the old `access` rows into pointers (`createCentral`).
- **A hosted node fills itself on its first start** from the old tables, a page at a time (paging `WITHOUT ROWID` synced tables by `id` and rowid tables by `rowid` via `PRAGMA table_list`), its owner's rows and nobody else's, rebuilding derived `task_attachments` and `task_clients` projections before it answers anything (`server/src/import-legacy.ts`). The old tables stay untouched until every node has started; then they are dead weight to drop.
- **Rollback is the tag.** `before-multi-tenant` marks `master` in every repository this touched.

## Feedback from everyone

- **Feedback about the app lands with Stefan.** `POST /api/feedback/submit` on the account service files a task in the `Feedback` project of the service owner's space (`OWNER_USER_ID`), under `ProcrastiMate`, with the reporter's name and email in its notes and the screenshot and report attached (`server/src/feedback-intake.ts`). The service writes it through the owner's node's own API, signed as the owner, so it lands the same way on a hosted node and on an own one, and Gemini names it there. The reporter gets no access to that space. See [Feedback](feedback.md).

## Local development and tests

- **One process runs it all.** `server/src/local.ts` serves the account service and the nodes it hosts, each node over its own SQLite file (`<database>.nodes/<user>.sqlite`), with the same handlers the Durable Objects serve. Tests use it in memory (`server/src/test-app.ts`).
- **A node of its own, locally:** `bun run deploy:node --owner <id> --issuer <origin> --dev <port>` serves one with `wrangler dev`; `--dry-run` builds it and deploys nothing.
