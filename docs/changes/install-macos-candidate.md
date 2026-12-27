# Update outcomes and macOS isolation for the first v0.1.0 candidate

## Intent and implementation

Keep ordinary exit codes, preflight and state preservation while making an
update safe to interpret after exit 1. The opt-in [v1 result](../BOOTSTRAP.md#update-results-for-automation)
separates diagnostics from completed writes. File replacement is atomic per
file. A multi-file update can stop midway. See the [unreleased candidate
checklist](../RELEASE_CANDIDATE.md) for verification, installation and recovery.

A fresh macOS HOME exposed two test assumptions. A probe under `/tmp` has
a physical path under `/private/tmp`, and listing a missing Codex directory
can fail with ENOENT. Compare physical parents and supply a private existing
directory for the denial check. Sandbox and adapter implementations are
unchanged. The macOS job runs both test files under two fresh homes alongside
the existing Ubuntu job. It also checks the installer and template sync.
In porcelain mode a trapped signal suppresses the result and preserves
the conventional signal exit code. A rename may have completed before
the script had time to record it.

## Verification

- Reproduced both original failures on macOS 26.3. Checked the alias and
  absent directory separately and together, including the non-enforcing
  stand-in and the native local sandbox. No model calls.
- Isolated `bash scripts/test-modules.sh` passed all 15 groups with Bash 3.2,
  Bun 1.4.5 and Node 26.15.0. Sync covered 124 cases and installation passed
  10 tests. Cross-review passed 185 of 186 with zero failures. Only the
  Linux kernel boot-time test skipped. The macOS CI commands passed 42
  tests under each HOME with zero skips in both runs.
- Bun 1.3.14 and Node 22.23.5 also passed all 15 groups, including all
  10 installer tests. Cross-review passed 184 tests and skipped the Linux
  boot-time test and the optional native Codex check in the isolated PATH.
- Installer fixtures cover DRIFT with no writes, missing PHASE_REFS plus a
  stale review file, preview, forced repair, symlink refusal, failed first
  and second renames, helper permissions, task state and retries.
- Upgraded a disposable installation from `e198eef`. English helper messages
  triggered expected drift. Forced preview left it intact. Apply listed the
  helper and incomplete task state. Restoring both backups reproduced the
  original tree and passed the original sync check.

## Review Cycles

| Cycle | Review | Finding and resolution | Disposition |
| --- | --- | --- | --- |
| 1 | Code | Copy and chmod can touch one helper. Deduplicate successful writes and test interrupted renames and cleanup. | fixed |
| 2 | Security | Missing-directory errors cannot prove isolation. Supply private fixtures and test that ENOENT still fails closed. | fixed |
| 3 | CLI contract | A truncated path list could look complete. Include its count in the versioned header. The flag is additive. | fixed |
| 4 | CI | Resolve the physical HOME parent explicitly. Keep action pins, read-only permissions and disabled credential persistence. | fixed |
| 5 | Independent review | Suppress incomplete results on signals and pass the test PATH explicitly when simulating failed renames. | fixed |
| 6 | Independent recheck | No blocking findings. Separate the ShellCheck directive from its comment, document `./-h` and correct the installer count. | fixed |

## Human QA and branch evidence

Local implementation on `agent/install-macos3-e60e` from `main` at
`e198eef811cd6f2fc796e38232596fb369462a39`. Follow the candidate checklist
for human QA. No human acceptance, hosted CI result, PR, merge or publication
is claimed.
