# Sign in

Web and iOS show the sloth, a ProcrastiMate heading and a single action. Only the signed-out screen asks for `GET /api/auth/methods`.

- `signin-logo` shows the bare sloth above the glass card.
- `signin-email` uses **Continue with Auth**. The system browser on iOS and the current tab on web return to the app after sign-in. A returning web user with an Auth session skips password entry.
- `signin-pending` immediately changes the button to **Signing in…**. A second tap cannot start a second flow. Cancelling the iOS sheet or navigating back on web re-enables the button.
- `signin-methods` defaults to **Continue locally** under `bun run start`. Pick a name, then sign out and enter the same name to resume that person without running Auth.
- `signin-closed` rejects an unknown subject when public registration is closed. The same email cannot claim an existing app identity.
- `signin-error` shows a short error and allows retry.

Run Auth on port 6210 and `bun run dev:sso` here. Open http://127.0.0.1:6120 in a fresh browser profile and use a test account. Check the Inbox, then sign in from the simulator, confirm the profile prompt and relaunch. The same tasks should appear and the Keychain session should survive. A sign-in started from the feedback popup must return there with the pending submission preserved.
