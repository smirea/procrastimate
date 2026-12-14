# Where your data lives

Every account's tasks live on a node: one ProcrastiMate hosts, or one on the user's own Cloudflare account. A new account chooses before anything else, and Settings' `Your data` moves between the two, updates an own node, downloads everything, and leaves what other people share. The accounts themselves always live with ProcrastiMate. See `docs/decisions/multi-tenant.md`.

## Sub-features

- `home-choose` shows `Where should your tasks live?` to a signed-in account that has not chosen, in place of the app: `Keep them with ProcrastiMate` and `Keep them on your own Cloudflare`, each with a few lines on what it means, both saying it runs on Cloudflare's free plan. Nothing syncs and the task API answers `412` until one is chosen.
- `home-hosted` chooses the hosted node. A note says the user can move later from Settings and offers the setup prompt (`Copy the setup prompt`, a share button on iOS, `Read it`). `Continue` opens the Inbox.
- `home-own` shows the setup prompt for the user's AI agent, a field for the node's address, and `Use this node`. The account service checks the address answers `GET /api/node` with this user as `owner` and this service as `issuer`, and refuses any other with the reason under the field.
- `home-move` in Settings is `Move to your own Cloudflare` (hosted) or `Move back to ProcrastiMate` (own). The whole space moves; every device starts over from the new node. Attachment bytes stay behind.
- `home-update` in Settings on an own node is `Update your node` with the update prompt. When the app syncs a table or column the node lacks, both clients show `Your node needs an update` there, and a toast at launch. Unit test: `a node is behind the app when the app syncs a table or column the node lacks, and never for having more` in `server/src/multi-tenant.test.ts`.
- `home-leftover` shows `Delete the copy ProcrastiMate holds` after a move to an own node, and confirms before deleting the hosted node, its attachments, and its backups.
- `home-export` is `Download everything`: one JSON file of the user's node, `procrastimate-<date>.json`. The web downloads it; iOS opens the share sheet over Settings.
- `home-leave` lists each person who shares with the user under `Shared with you`, with `Leave`. Confirming drops their projects from this account on every device.
- `home-name` is `Your name` at the top of Settings. A new name saves on blur or Return and shows to everyone the user shares with, at once.

## How to get to it (user POV)

- Web and iOS: sign up, or sign in with an account that has not chosen: the choice replaces the app.
- Web: `Settings`, section `Your data`. iOS: Browse, `Settings`, section `Your data`.

## Driving it with control-ui and the simulator

Preconditions:

- The baseline state, with a second account for `home-leave`. For `home-own` and `home-move`, a node of its own: `bun run deploy:node --owner <user id> --issuer <the app's origin> --files --dev <port>` serves one with `wrangler dev`.

- **Choose hosted.** Sign up. The page shows `Where should your tasks live?` and no sidebar. Choose `Keep them with ProcrastiMate`, then `Continue`. The Inbox opens, and `GET /api/directory/sources` lists one source whose `url` is `/n/<user id>`.
- **Choose own.** Sign up, choose `Keep them on your own Cloudflare`, paste the local node's address, and click `Use this node`. The Inbox opens and the page's sync requests go to that address. An address that is not this user's node shows the refusal and keeps the choice open.
- **Move and back.** In `Your data`, `Move to your own Cloudflare`, give the address, `Move my tasks there`: the toast reads `Your tasks moved to your node` and the tasks are still listed. `Move back to ProcrastiMate` then `Move back` returns them.
- **Export.** `Download everything` saves `procrastimate-<date>.json` on the web. On iOS the share sheet opens with `Save to Files` and Settings stays under it.
- **Leave.** As the second account, share a project with the first. Within a minute the first lists it under `Shared with me`, and Settings lists the sharer under `Shared with you`. `Leave`, then `Leave` again in the confirmation: the project and the section go.
- **Name.** Change `Your name` and press Return. `GET /api/auth/get-session` answers the new name, and a project shared with another account shows it there after that account's next sync.
- **iOS.** Sign-up cannot be typed in the simulator (the system's new-password sheet), so create the account over the API and sign in. Tap `Not Now` on `Save Password?`.

## Gotchas

- The choice screen only shows to an account with no home. An account from before nodes already has a hosted one.
- A hosted node's address is a path, `/n/<user id>`, resolved against the origin the client reached the service at.
- The directory is asked again every minute while the app is in front, so a new share takes up to a minute to appear.
- An own node without `--files` stores no attachments, and `GET /api/node` says `"attachments": false`.
