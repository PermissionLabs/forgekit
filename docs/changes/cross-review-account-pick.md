# Change: cross-review picks the Claude account with room

## Intent

With more than one Claude instance in T3, `plan` always answered `ask` ("usage ambiguous"), even when only one was
enabled. The review should go, without a question, to the enabled account that has usage left, and really run there.

## Change

- `plan` ignores disabled instances, gives each enabled one its own pace verdict and chooses the usable one with the
  most room. The reason and every other account's verdict are in the plan output.
- `run --plan plan.json` starts the reviewer on that login (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`) and records it in
  `evidence.account`, including the variable the child process got. `--account` picks another one from the plan.
- The login's place comes from the T3 settings, or `plan --account-home`. If it is not certain, the plan asks and the
  run refuses; no other account is used.
- Calls without the new options behave as before. New: a warning when several accounts are enabled in T3.
- Codex uses the same code. Antigravity accounts are compared, but the plan still asks when several are enabled.

Details: [module README, Accounts](../../modules/cross-review/README.md#accounts).

## Facts checked (2026-12-28, macOS, Claude Code 2.1.358)

- T3 (desktop build read on this Mac) numbers a driver's instances by display name ("Claude" when unset), then
  instance id, not in settings order.
- T3 sets `CLAUDE_CONFIG_DIR` only for an instance with a home path. `claude auth status` finds the default login only
  while the variable is unset; with `CLAUDE_CONFIG_DIR=~/.claude` it is signed out.

## Alternatives rejected

- Counting in settings order, as the tool description suggests: wrong as soon as display names sort differently.
- Choosing in `run` from the usage file: plan and run could then choose differently.
- Account paths in `review-policy.json`: the policy is shared by several repositories and machines.

## Verification

- `node --test modules/cross-review/test/*.test.mjs`: 207 tests, 206 pass, 0 fail, 1 skipped.
- An end-to-end test starts `plan` and `run` with a fake `claude` that writes down its `CLAUDE_CONFIG_DIR`: unset for
  the first account although the caller's variable names the third, and the third's directory when that one is chosen.
- Live, real T3 settings and usage, called with the third account's `CLAUDE_CONFIG_DIR`: the plan chose `claudeAgent:1`
  (96% left; the second is disabled, the third had 1% left) and the real Claude review completed there with the variable
  unset. The third account was checked only with the fake `claude`, which got that account's directory.
- `bash scripts/test-modules.sh`: 15 passed, 0 failed.

## Review Cycles

| Cycle | Range | Reviewers | Result |
| --- | --- | --- | --- |
| r1 | `3c00099`..`e6cc9ec` | Codex `gpt-6.1-sol` high (author Claude) | `complete`, block. X1 (high): one usage entry that contradicts the T3 settings still ran on the caller's login. X2 (high): an `unset` in the instance environment was ignored. X4 (med): settings order made a clear number ambiguous. X5 (low): `plan --out` did not create its folder. All `fixed`. X3 (high): T3 itself may have been started with `CLAUDE_CONFIG_DIR`. `accepted_with_reason`: the settings cannot show it, and refusing would stop the normal case of calling from the other account's session. The plan asks when the caller shows a sign of it, otherwise `account.note` and a run warning state the assumption; `--account-home` settles it |
| r2 | `3c00099`..`e8538de` | Codex, same model | `complete`, block. X1, X2, X4, X5 verified. X3 not verified: the note was left out for a T3 session with the variable unset, which proves nothing. `fixed`: always noted; the assumption itself stays accepted. X6 (high): a directory from the instance environment was trimmed and normalized. `fixed`: passed exactly as T3 does |
| r3 | `3c00099`..`d97d895` | Codex, same model | `complete`, fix. X3 verified. X6 verified for absolute values; for `~/` values Codex asks for no normalization, but T3 itself expands them with `path.join`, so the result is the same (comment added). X7 (med): a run without `--plan` named the caller's account after trimming its directory. `fixed`: exact comparison |
| r4 | `3c00099`..`fcc6570` | Codex, same model | `complete`, fix. X6, X7 verified. X8 (low): the README left out that a lone account without T3 settings still runs on the caller's login. `fixed` |
| r5 | `3c00099`..`b0d9a69` | Codex, same model | `complete`, pass, 0 findings; X8 verified |
| r6 | `3c00099`..`b0d9a69` | Antigravity `gemini-4-neon` high, run by human decision (2026-12-28) although its weekly window was at 13% (pace 0.37) | `complete`, block. A1 (high): one enabled Antigravity account beside a disabled one was planned but `run --plan` always refused it. A2 (med): naming a lone account with `--account` was refused. A3 (med): a mistyped `--account-home` was ignored. A4 (low): the plan did not notice a missing home directory. All `fixed` |
| r7 | `3c00099`..`46dee0e` | Codex `gpt-6.1-sol` high | `complete`, block. A1, A2, A3 verified. X9 (high): an account renamed after the usage was saved could renumber the accounts and point the chosen one at another login. `fixed`: with several accounts, T3 settings newer than `usage.json` make the plan ask for fresh usage. X10 (med), also why A4 was not verified: a home that cannot be looked up (`EACCES`, `ELOOP`), even of a disabled account, aborted the plan. `fixed`: it is a problem of that account only |
| r8 | `3c00099`..`b8e3281` | Codex, same model | `complete`, block. A4, X9, X10 verified. X11 (high): `--account-home` was normalized, which can name another login or, through a symlink, another directory. `fixed`: passed on exactly as written |
| r9 | `3c00099`..`37e0e71` | Codex, same model | `complete`, pass, 0 findings; X11 verified |
| r9 | `3c00099`..`37e0e71` | Antigravity `gemini-4-neon` high, by the same human decision | `complete`, fix, no required finding; A1 to A4 and X9 to X11 verified. A5 (low): for several Antigravity accounts `run --plan` suggested options that cannot help. A6 (low): the README named the one-enabled-account exception too narrowly. Both `fixed` |
| r10 | `3c00099`..`6d9ce5a` | Codex, same model | `complete`, fix, no required finding; A5, A6 verified. X12 (low): the README's Codex example named a Claude account for `--account`. `fixed` |
| r11 | `3c00099`..`517b33f` | Codex, same model, and Antigravity `gemini-4-neon` high (by the same human decision) | both `complete`, pass, 0 findings; A5, A6, X12 verified. Only this row was added afterwards |
