# Change: an Antigravity review no longer signs T3 out

## Intent

On 2026-12-22 T3 started keeping its Antigravity Google sign-in in a token file inside the profile
(`antigravity-acp/antigravity-oauth-token`) instead of the OS keyring. The reviewer links that profile
but did not tell agy to use the file. T3 was signed out after both ForgeKit Antigravity runs that evening:

| T3 sign-in | ForgeKit run | Next check |
| --- | --- | --- |
| 21:37:00 | 21:37:50 | signed out (22:00) |
| 22:10:42 | 22:45:59, keyring entry rewritten 22:47:21 | signed out (23:07) |

The managed runtime is agy 1.5.18. The agy changelog for 1.5.25 lists "Fixed interactive keyring token
refreshes deleting an existing fallback OAuth token file". The deletion itself was not logged, so the
cause is inferred from the times, the version and that entry.

## Change

- When T3 signs in through a token file, the 1.5 child gets a private profile folder: copies of the sign-in
  files, `installation_id` and `settings.json` (folder 0700, files 0600), with
  `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`. It refreshes, rewrites or deletes only its copy, and its sessions
  live there too. T3's profile is only read.
- The copies are removed at the end of the run, on process exit and on `SIGINT`/`SIGTERM`/`SIGHUP`.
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

A `SIGKILL` can leave the token copy in the user's private temp folder until the OS clears it.

## Verification

- Live, agy 1.5.18, a temporary token copy with a past expiry and file storage forced: signed in, refreshed,
  file kept, keyring entry and T3's file unchanged. The refresh token stayed the same, so T3's file stays valid.
- `node --test modules/cross-review/test/*.test.mjs`: RESULT
- The fake 1.5 runtime now deletes the token without the setting and empties it with the setting, so the
  regression test fails for both the original code and the first version.

## Review Cycles

| Cycle | Range | Reviewers | Result |
| --- | --- | --- | --- |
| r1 | `6aeb489`..`b578968` | Codex `gpt-6.1-sol` high, Antigravity `gemini-4-neon` high (author Claude) | both `complete`. Antigravity pass, 0 findings. Codex X1 (med): concurrent refresh of the shared file on 1.5.18. `fixed` with the private profile |
