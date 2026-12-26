# Keep the live T3 profile out of keyring reviews

A CLI review used to link the T3 profile if it found no OAuth file at startup.
During that review a new T3 sign-in could create a file at the linked path.
The keyring runtime could then remove it. A synthetic test using the existing
pre-1.5.25 deletion behavior reproduced the loss while the review reported success.

All CLI reviews now run in a disposable profile. The copied files determine
whether to use file storage. The keyring remains available when the copy has
no sign-in files. Only the legacy 1.4 par runtime still links the profile.
A private folder isolates writes to the profile. It does not isolate the OS
keyring, or prevent other programs from modifying T3's files.

The 2026-12-26 deletion occurred during a review using a private copy. This
regression test covers the subsequent keyring path and does not identify
the process that deleted the original file.

## Verification

- Before the change the fixture removed the newly created login file.
- After the change the file survives and the temporary profile disappears.
- Node 22, macOS, `node --test modules/cross-review/test/*.test.mjs`
  passed 185 tests with one Linux-only skip.
- No real sign-in or sign-out was performed in the test.

## Review Cycles

| Cycle | Scope | Result |
| --- | --- | --- |
| Local 1 | Code and security checklists | No findings. Checked cleanup, private permissions, the storage decision and the legacy branch. |
