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

- When the linked profile holds a token file, the 1.5 child runs with `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`,
  the setting T3 uses. Without a token file (older T3) it still uses the OS keyring.
- An inherited `AGY_CLI_FORCE_FILE_TOKEN_STORAGE` is dropped, so only the profile decides.
- The evidence records `isolation.signInStorage`. The adapter checks the file name only and never opens it.

## Alternatives rejected

- Always forcing file storage: reviews would fail as `auth_required` on a T3 that signs in through the keyring.
- Giving the reviewer a copy of the token: more isolated, but the runner would have to handle a credential.

## Remaining risk

The reviewer and T3 can refresh the same file at the same time. agy 1.5.27 made those writes atomic; the
managed 1.5.18 does not have that fix. A refresh happens about once an hour, so an overlap is unlikely.

## Verification

- Live, agy 1.5.18 with the changed `buildEnv` on a temporary copy of the token whose expiry was set to the
  past: sign-in succeeded, the token was refreshed, the file stayed, the keyring entry did not change. No
  model call.
- `node --test modules/cross-review/test/*.test.mjs`: 180 pass, 0 fail, 1 skipped (base `6aeb489`: 178 pass, 1 skipped).
- With the setting removed, both new tests fail.

## Review Cycles

| Cycle | Range | Reviewers | Result |
| --- | --- | --- | --- |
