# Change: an Antigravity review no longer signs T3 out

## Intent

On 2026-12-22 T3 started keeping its Antigravity Google sign-in in a token file inside the profile
(`antigravity-acp/antigravity-oauth-token`) instead of the OS keyring. The reviewer links that profile
but did not tell agy to use the file. T3 was signed out after each ForgeKit Antigravity run on the linked profile:

| T3 sign-in | ForgeKit run | Next check |
| --- | --- | --- |
| 21:37:00 | 21:37:50 | signed out (22:00) |
| 22:10:42 | 22:45:59, keyring entry rewritten 22:47:21 | signed out (23:07) |
| file present 2026-12-23 02:18:04 | 02:59:20 (another session, ForgeKit before this change), keyring entry rewritten 02:59:20 | file gone |

The managed runtime is agy 1.5.18. The agy changelog for 1.5.25 lists "Fixed interactive keyring token
refreshes deleting an existing fallback OAuth token file". The deletion itself was not logged, so the
cause is inferred from the times, the version and that entry.

## Change

The [keyring isolation change](agy-keyring-private-profile.md) supersedes the no-token
case below. CLI reviews now use a private folder for both storage modes.

- When T3 signs in through a token file, the 1.5 child gets a private profile folder: copies of the sign-in
  files, `installation_id` and `settings.json` (folder 0700, files 0600), with
  `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`. It refreshes, rewrites or deletes only its copy, and its sessions
  live there too. T3's profile is only read.
- The private folder is removed at the end of the run. On process exit and on `SIGINT`/`SIGTERM`/`SIGHUP` the
  detached runtime is killed first, so it cannot write a refreshed token back; the signal is re-raised only when
  no other listener handles it.
- Without a token file (older T3) the profile is linked and the OS keyring is used, as before. Runtime 1.4
  is unchanged.
- An inherited `AGY_CLI_FORCE_FILE_TOKEN_STORAGE` is dropped, so only the profile decides.
- The evidence records `isolation.signInStorage`; `antigravityAcpLink` is null for a private profile.
- The rule "token files are never opened" becomes "copied as bytes, never parsed or logged".

## Alternatives rejected

- Forcing file storage on T3's own linked file (first version, `b578968`): stops the deletion, but 1.5.18
  does not write the file atomically, so a refresh at the same time as T3 could leave a broken file (X1).
- Always forcing file storage: reviews would fail as `auth_required` on a T3 that signs in through the keyring.

## Remaining risk

A `SIGKILL` of the runner can leave the token copy in the user's private temp folder until the OS clears it.

## Verification

- Live, agy 1.5.18, a temporary token copy with a past expiry and file storage forced: signed in, refreshed,
  file kept, keyring entry and T3's file unchanged. The refresh token stayed the same, so T3's file stays valid.
- Live, no token file (T3 signed out at the time of r3): the linked profile and OS keyring still complete a review.
- `node --test modules/cross-review/test/*.test.mjs`: 184 tests, 183 pass, 0 fail, 1 skipped.
- The fake 1.5 runtime now deletes the token without the setting and empties it with the setting, so the
  regression test fails for both the original code and the first version.
- Interrupt test: the fake runtime rewrites the token without pause and ends only when killed. It passed 20 of 20
  repeats, and fails when the runtime is not stopped. It does not tell "delete, then kill" from "kill, then
  delete" (the gap is too short), so that order rests on the code. The listener test fails if the signal is
  always re-raised or if an error from the kill escapes.

## Review Cycles

| Cycle | Range | Reviewers | Result |
| --- | --- | --- | --- |
| r1 | `6aeb489`..`b578968` | Codex `gpt-6.1-sol` high, Antigravity `gemini-4-neon` high (author Claude) | both `complete`. Antigravity pass, 0 findings. Codex X1 (med): concurrent refresh of the shared file on 1.5.18. `fixed` with the private profile |
| r2 | `6aeb489`..`cb29a06` | same hosts and models | both `complete`, X1 verified by both. Codex X2 and Antigravity A1 (med, same defect): an interrupt left the detached runtime alive, which could write the token back. `fixed`: killed first, folder removed. Antigravity A2 (low): signal re-raised although another listener handles it. `fixed` |
| r3 | `6aeb489`..`b98c438` | same hosts and models | both `complete`; X2, A1, A2 verified by both. Codex pass, 0 findings. Antigravity A3 (low): a kill of an already gone runtime could throw out of the handler. A4 (low): the interrupt test could read the pid file before it was written. Both `fixed` |
| r4 | `6aeb489`..`433bb6a` | same hosts and models | both `complete`, pass, 0 findings; A3 and A4 verified by both |
