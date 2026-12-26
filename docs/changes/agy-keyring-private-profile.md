# Keep the live T3 profile out of keyring reviews

A CLI review used to link the T3 profile if it found no OAuth file at startup.
During that review a new T3 sign-in could create a file at the linked path.
The keyring runtime could then remove it. A synthetic test using the existing
pre-1.5.25 deletion behavior reproduced the loss while the review reported success.

All CLI reviews now run in a disposable profile. The copied files determine
whether to use file storage. When the copy has no token file, the runner
leaves file storage unforced so the CLI can try the OS keyring.
Only the legacy 1.4 par runtime still links the profile.
A private folder isolates writes to the profile. It does not isolate the OS
keyring, or prevent other programs from modifying T3's files.

## December 26 incident

Two reviewers overlapped. The one pinned to `58b7959` used a private copy.
The worktree pinned to `cc98deb` linked the live profile at 13:08:35 KST, then refreshed a keyring sign-in at 13:08:36.
macOS recorded removal of the login file during that startup, between
13:08:35 and 13:08:52. The file event has no process ID. A later in-memory
refresh message did not correspond to a new file.

The chat process used the local CLI at 1.6.4. The reviewers selected the
only T3-managed CLI, 1.5.18. That release has a [known keyring refresh
bug](https://github.com/google-antigravity/antigravity-cli/issues/2030)
fixed in 1.5.25. Verify the managed runtime in `isolation.runtime` even
when the terminal and chat already report a newer version. Older worktrees
keep their pinned runner until updated.

The separate standalone checkout was still on `6aeb489`. Updating
it to `58b7959` brought in the [file sign-in fix](agy-file-sign-in.md).
When investigating recurrence, check the actual runner checkout and any
pinned submodule separately. In each review's evidence verify both
`isolation.antigravityAcpLink` and `isolation.signInStorage`. A successful
review alone doesn't demonstrate isolation.

This change also covers a review that starts *after* a file has gone
missing, while a fresh login can create another one.

## Verification

- With a file already present, the simulated 1.5.18 refresh deleted it on
  `cc98deb` and `6aeb489`. The same test preserved it on `e6bb863`, `58b7959` and this branch.
- Before the change the fixture removed the newly created login file.
- After the change the file survives and the temporary profile disappears.
- Node 22, macOS, `node --test modules/cross-review/test/*.test.mjs`
  passed 185 tests with one Linux-only skip.
- No real sign-in or sign-out was performed in the test.

## Remaining risk

The simulated CLI checks file isolation and the storage choice. It cannot
verify that agy 1.5.18 can find and refresh an existing OS keyring entry
with only the copied settings and installation ID. The live Antigravity
review used file storage on 1.6.4. Keyring-only login remains unverified.
If the runtime requests a fresh login, the review stops with `auth_required`.

## Review Cycles

| Cycle | Scope | Result |
| --- | --- | --- |
| Local 1 | Code and security checklists | No findings. Checked cleanup, private permissions, the storage decision and the legacy branch. |
| Independent 1, `66d9177` | Antigravity and Claude, all four dimensions | On 2026-12-26 the user approved Claude for this change despite the weekly usage pace. Both reviewers requested fixes. |
| A1, C4 | Legacy evidence | fixed. The par test checks the live link and absence of CLI storage metadata. |
| A2, C2 | Session cleanup | fixed. CLI warnings, limits, tests and documentation distinguish skipped selective cleanup from disposal of the whole private profile. |
| C1 | Keyring verification | fixed. The record now distinguishes the storage choice from a verified keyring refresh and describes the untested case above. |
| C3 | Earlier change record | fixed. The file sign-in record links to its replacement for keyring runs. |
