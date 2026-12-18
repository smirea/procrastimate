# Decisions

- Read [`docs/decisions/README.md`](docs/decisions/README.md) and the area files your work touches before starting. They hold the product's concepts, goals, paradigms, and high-level system decisions, one file per area.
- Whenever a new concept, goal, paradigm, or high-level system decision comes up, record it in the matching area file under `docs/decisions/` in the same PR as the work. Add a new file and list it in the index when no area fits.

# Workflow

Full rules in [`docs/decisions/workflow.md`](docs/decisions/workflow.md).

- One PR per thread, never stacked; doc-only changes push straight to `master`. Fold small same-area follow-ups into an open PR instead of starting a new thread.
- Rebase only when GitHub reports a real conflict; PR CI already tests the merge with `master`.
- Run only the relevant unit tests locally; CI runs the full suite. There are no browser or UI tests: verify UI in the running app.
- Screenshots: 2 to 4, only for UI changes.
- Build every feature for all clients at once (web and iOS today); each plan names its target clients and why any are excluded.

# Product

- ProcrastiMate is Stefan's personal task manager, a rough Todoist clone that will grow. One user. Web and iOS now, Apple Watch later.
- Local first and synced, extremely snappy, with subtle, satisfying animations. Never keep backwards compatibility.
- `.cursor/skills/verify-procrastimate/features/` maps every user-facing feature. Read it before you build a feature, and update it in the same change.

# Stack

- Tooling: Bun + TypeScript
- Server: Bun.serve API
- Client: Svelte 5 + SvelteKit 3 (client-only SPA) + Vite
- UI: Tailwind CSS (enabled in `app-web/src/index.css`)
- Linting and Hooks: Oxlint + Lefthook

# Structure and commands

- `app-web/` owns Svelte, routes, styles, and Vite. `server/` owns the Bun API. `shared/` holds environment-independent types and contracts. Read each folder's `AGENTS.md` before changing it.
- `bun run start` runs client and server; `start:client` and `start:server` run them separately. Browser API calls use the client-relative `/api` proxy.
- `bun run generate` writes the generated API types, OpenAPI document, and the Swift schema files into git-ignored `generated` folders. Never commit them: every start, build, check, and test script (and `bun test`, the iOS launcher, and Xcode) runs it first, and `bun run start` keeps them current. There are no migration files: the server adds what the live database lacks on every start, so a schema change is additive.
- T3 Code sets up every agent worktree before the agent starts, with the shared `agent-t3-worktree setup`: it installs, writes offline env files, and assigns the worktree its own ports (16120 for the first worktree, 17120 for the second, and so on; see `docs/decisions/dev-hosting.md`). It then runs the `worktree:setup` script, which runs `bun run generate` and writes a git-ignored `./sim` that runs the app headless on the worktree's own simulator (`./sim test` for UI tests, `./sim stop` when done), so parallel agents don't collide. A missing or stale setup heals itself at session start and on commit, so never run it by hand. Merged worktrees are removed when their thread settles and by `agent-t3-worktree gc --repo .`; `agent-t3-worktree teardown <worktree>` removes one. `pr-ship --merge` (shared, from `~/code/scripts`) waits on a PR's CI and reviews and merges it when green; a main T3 thread instead watches the PR with `watch_pull_request` and runs `pr-ship --once --merge` on each wake, since only delegated children, which can't watch, need the waiting loop.
- `bun test` runs unit tests. `bun run db:check` verifies SQLite `EXPLAIN QUERY PLAN` for hot server queries on fresh and upgraded databases (run in pre-commit and CI). `bun run check` typechecks the root and `app-web`. `bun run test:swift` regenerates the Swift sources and runs `swift test` in `app-ios`. Read `docs/decisions/testing.md` before adding a test.
- Durable Object SQLite guardrails: never bypass `meteredStorage` (`sync-engine/oxlint-plugin` enforces `no-raw-do-sql` and `no-unmetered-driver`), never scan JSON arrays or full `log` tables on request paths, never add idle per-minute crons (push and webhook delivery run on exact Durable Object alarms monitored via `/internal/health`), and keep every new hot query covered by `scripts/db-check.ts`.
- Production is one Cloudflare Worker configured by `wrangler.jsonc`. `bun run preview` builds and serves it locally with `wrangler dev`. CI in `.github/workflows/ci.yml` deploys every push to `master`; never deploy by hand.
- A `monorepo-swift` scaffold also has `app-ios/` with native instructions and its own launcher. See that folder's docs.
- `app-tinycast/` is a Raycast-format extension for the Tinycast launcher on the Mac: quick add and a task list over the agent API. `bun run --cwd app-tinycast build` writes `dist/` to add in Tinycast. See `docs/decisions/integrations.md`.

# Environment

- Use env-manager's root `.env` schema and named directory targets. Values live in AWS, in environments `dev` and `prod`. Edit them in the root `.env.local` after `env-manager down`, then `env-manager up`. Child values and readers are generated projections, not independent configs.
- `local:true` keeps generation offline and disables automatic Git updates. Use `env-manager --help` for target selection, schema types, and remote storage.
- Read application settings through each TypeScript target's generated reader: `server/src/env.ts`, and `app-web/env.ts` because SvelteKit reserves `src/env.ts`. The client's reader runs only in Vite's Node context; browser code must not import it.
- Keep schema and readers tracked, values files ignored, and secrets scoped to the server target. Native and browser settings are public.
- All secrets live in env-manager project `procrastimate` on AWS. Two environments, and no `local` environment or local mode: `prod` for the Worker, deploys, and Release or TestFlight iOS, and `dev` for local development and Debug iOS. Never run `wrangler secret put` or `gh secret set` directly. Change the value in env-manager, then run `bun run secrets:push` / `secrets:github` (both are `env-manager sync`, pushing the names the root `.env` lists; a new Worker secret joins `sync.cloudflare` there) from a machine with AWS access (the agent box, whose `grok-bot` IAM user reaches it, or Stefan's MacBook). `bun run env:ios` writes the Debug and Release `API_URL`s. Cloud agents have no AWS access: they run `env-manager gen --local` against the schema defaults for `dev`, and choose Continue locally with a name. The default development server works with Auth stopped.

# Native app

- SwiftUI lives in `app-ios/`; read its `AGENTS.md` for native development. The root `start:ios` script delegates to `app-ios/scripts/run` and forwards launcher arguments.
- The web client lives in `app-web/`. Root `start` runs it and the server together. `start:client` and `start:server` run each individually; iOS runs separately.
- The root env-manager schema declares each directory target with explicit output paths: TypeScript values at `.env.local` and readers at `src/env.ts` (`env.ts` for `app-web`), native values at `Config/LocalSecrets.xcconfig`. Debug and Release iOS builds read `Config/Env.xcconfig`, written by `bun run env:ios` from `dev` and `prod`. Never hand-edit either xcconfig.
- `Config/Base.xcconfig` and `Config/Info.plist` bridge selected settings into `AppEnvironment.apiURL`. Native settings are bundled; server credentials belong exclusively to the server target.

- Stefan's live tasks are reachable through the agent API. `APP_BOT_API_URL` (production API base) and `APP_BOT_TOKEN` (an AI-account bearer token) live in env-manager under the `scripts` target, in `dev` and `prod`. To start exploring:
  1. Load them from the root `.env.local` (run `env-manager env set dev && env-manager down` first if they're missing; never `up`).
  2. Read the public overview with `curl -s "$APP_BOT_API_URL/docs"`, then the full guide with `curl -s -H "Authorization: Bearer $APP_BOT_TOKEN" "$APP_BOT_API_URL/docs/agent"`. The OpenAPI spec is at `/docs/openapi`.
  3. Everything else, such as routes, examples, and what an AI account can't do, is in that guide. Writes land in Stefan's real data, so read with `GET /view` before changing anything.

- Local web host: procrastimate.localhost -> 6120; browser API calls use the /api proxy.

# Sentry

- Org `self-uo7`, one project per runtime: `procrastimate-web` (4512271645409280), `procrastimate-worker` (4512271645474816, the Worker and the `Ramble` object), `procrastimate-ios` (4512271645605888). Only `production` reports (deploys and Release iOS). Local development, Debug iOS, and tests never initialize Sentry.
- Code: `server/src/sentry.ts`, `app-web/src/lib/sentry.ts`, `app-ios/Sources/App/Support/Telemetry.swift`. Rules live in `docs/decisions/observability.md`.
- Read data through the Sentry MCP (`plugin:sentry`) when it is authorized; it needs `/mcp` auth in an interactive session. Otherwise use the REST API with `SENTRY_AUTH_TOKEN` from the `scripts` target in the root `.env.local`, loaded like `APP_BOT_TOKEN`. With `S=https://sentry.io/api/0/organizations/self-uo7` and `-H "Authorization: Bearer $SENTRY_AUTH_TOKEN"`:
  - Issues: `curl -s "$S/issues/?query=Sentry%20smoke%20test&environment=development&statsPeriod=24h"`, then the newest event with `curl -s "$S/issues/<id>/events/latest/"` (user, `contexts.trace.trace_id`, frames, request).
  - Errors in a trace, every project: `curl -s "$S/events/?dataset=errors&query=trace:<trace_id>&field=project&field=title&statsPeriod=24h"`.
  - Spans and transactions in a trace: `curl -s "$S/events/?dataset=spans&project=<numeric id>&query=trace:<trace_id>%20is_transaction:true&field=transaction&field=span.op&statsPeriod=24h"`. Pass the numeric `project=`; full transaction events usually answer 404, so read spans instead.
- A client event's trace id finds the server's spans and errors for the same action, so start from the client event and query its trace.
- Production smoke verification uses `/inbox?sentry-smoke` on the deployed web app or `PROCRASTIMATE_SENTRY_SMOKE=1` in a Release iOS build, then `bun scripts/sentry-check.ts --environment production --since 30m --expect web,worker[,ios]`. Development smoke launches are disabled.
