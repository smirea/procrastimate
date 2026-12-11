# Sign in

Signed out, both clients open on the sign-in screen: the ProcrastiMate sloth, without its tile, sits above a glass card headed `ProcrastiMate`. The card offers email and password (`Sign in`, or `Create account` after `Create an account`), plus Google and Apple when the server enables them. A failure shows a short red message in the card, such as `Wrong email or password`, `Could not sign in`, or `Could not reach the server`.

## Sub-features

- `signin-logo` shows the bare sloth logo above the card.
- `signin-email` signs in or creates an account with email and password and opens the Inbox. An account that has not chosen where its data lives sees that choice first; see [Where your data lives](./data-home.md).
- `signin-pending` relabels the submit button `Signing in…` or `Creating account…` while the server checks, on both clients. The web Google and Apple buttons read `Opening Google…` or `Opening Apple…` until the redirect.
- `signin-methods` loads which providers the server enables (`GET /api/auth/methods`) only when the sign-in screen shows. A signed-in launch asks only `GET /api/sync/token`, which is also the session check.
- `signin-closed` is controlled live by `server_config.public_registration` (open when missing or `'true'`; closed when `'false'`, toggled in production with `bun run registration open|close|status`). When closed, registration refuses every new account except `steven.mirea@gmail.com`, by email, Google, or Apple; the card shows `Not public yet, you know who to talk to for access`. The web reads it from `?error=REGISTRATION_CLOSED&error_description=…` after a refused Google or Apple redirect and then drops the query. Covered by `server/src/registration.test.ts`.
- `signin-error` shows why sign-in failed. iOS DEBUG builds print the full detail (request, status, response body, or the underlying error) in small monospaced text under the message, and every iOS error goes to the unified log under category `errors`.

## How to get to it (user POV)

- Web: open the app in a fresh browser profile.
- iOS: launch with `PROCRASTIMATE_RESET=1` and no Keychain session.

## Driving it

- Web: wait for the `ProcrastiMate` heading, sign up, and land on the Inbox. A signed-in reload makes `/api/sync/token` its only auth or sync request.
- iOS: `SIMCTL_CHILD_PROCRASTIMATE_RESET=1 xcrun simctl launch <udid> com.stefan.procrastimate`, then take a screenshot. To see `signin-error`, build Debug with `API_URL=http:/$()/127.0.0.1:1`: the card shows `Could not reach the server` and the `NSURLErrorDomain Code=-1004` detail under it. Watch the log with `xcrun simctl spawn <udid> log stream --level error --predicate 'category == "errors"'`.
