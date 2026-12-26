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

## December 26 incident

Two reviewers overlapped. One used a private copy. The other linked the
live profile at 13:08:35 KST, then refreshed a keyring sign-in at 13:08:36.
macOS recorded removal of the login file during that startup, between
13:08:35 and 13:08:52. The file event has no process ID. A later in-memory
refresh message did not correspond to a new file.

The standalone checkout on that machine was still on `6aeb489`. Updating
it to `58b7959` brought in the [file sign-in fix](agy-file-sign-in.md).
When investigating recurrence, check the actual runner checkout and any
pinned submodule separately. In each review's evidence verify both
`isolation.antigravityAcpLink` and `isolation.signInStorage`. A successful
review alone doesn't demonstrate isolation.

This change also covers a review that starts *after* a file has gone
missing, while a fresh login can create another one.

## Verification

- With a file already present, the simulated 1.5.18 refresh deleted it on
  `6aeb489`. The same test preserved it on `e6bb863`, `58b7959` and this branch.
- Before the change the fixture removed the newly created login file.
- After the change the file survives and the temporary profile disappears.
- Node 22, macOS, `node --test modules/cross-review/test/*.test.mjs`
  passed 185 tests with one Linux-only skip.
- No real sign-in or sign-out was performed in the test.

## Review Cycles

| Cycle | Scope | Result |
| --- | --- | --- |
| Local 1 | Code and security checklists | No findings. Checked cleanup, private permissions, the storage decision and the legacy branch. |
