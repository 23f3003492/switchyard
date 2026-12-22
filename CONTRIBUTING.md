# Contributing

Bug reports, fixes and translations are welcome. For a larger change, open an issue first so we can agree on the approach.

1. Fork the repository and create a branch.
2. Run `npm install`, then `npm run demo` to try things without a Telegram account.
3. Add a test for anything that changes which messages are sent, or how.
4. Make sure `npm run typecheck`, `npm test` and `npm run build` pass.
5. Open a pull request that says what changes for the user.

Please keep these true:

- **Off means off.** Nothing is sent while the switch is off.
- **One connection at a time.** Telegram revokes a login used from two places at once, so every connection goes through the lock in `lib/worker.ts`.
- **No repeats.** Every send has a fixed key, so a retry after a crash can't deliver twice.
- **Few resources.** A check should stay within the free plans: few database commands and little CPU.
- **Self-hosted only.** No shared server, no analytics, nothing sent anywhere but Telegram and the owner's own database.
- **Own work.** Don't contribute code, artwork or text taken from other apps.

Never include real logins, API hashes, phone numbers or private messages in issues, tests or screenshots.
