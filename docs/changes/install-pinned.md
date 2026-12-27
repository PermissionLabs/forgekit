# Offline installation and update state reporting

## Scope and decisions

Keep the existing TSV and exits for callers of `--porcelain`. The optional
[v2 header](../BOOTSTRAP.md#workflow-state-in-v2) carries the outcome from
`install_state` even when final sync fails. A skipped update remains a
warning. Callers that need task maintenance check the sixth field.

Use a reviewed commit in a dedicated local checkout. The [offline
procedure](../BOOTSTRAP.md#offline-install-or-update) covers preview,
application and rollback. The helper uses Git and Bash, forwards options
and performs no checkout or network operation. The caller supplies a trusted
helper, Git environment and idle working trees. No release or CI change.

## Review Cycles

| Cycle | Self-review | Finding and resolution | Disposition |
| --- | --- | --- | --- |
| 1 | Code | An early parse failure on large input could cause a pipe error. Give jq the file on stdin and test a large malformed task and an unreadable task separately. | fixed |
| 2 | Security | Git status can miss ignored additions and changes hidden by index hints. Include ignored files and compare raw scripts and templates with the pinned blobs before execution. | fixed |
| 3 | CLI contract | A non-breaking flag selects v2. Tests compare exact v1 and v2 output, signal exits, committed changes and retry results. No open findings. | accepted_with_reason |

## Verification and handoff

On macOS with Bash 3.2, jq 1.7.1, Bun 1.4.4 and Node 22.23.5 under an
isolated HOME, 124 sync cases and 13 installer tests passed. The Git
fixture covers a clean preview and apply, incorrect
pins, edited, staged, untracked and ignored files, and an installer hidden
by `assume-unchanged`. Fourteen task inputs produced the same maintenance
decisions and replacement bytes as the base revision.

Local implementation on `agent/install4-e60e` from
`85e99319c9330f2602ba6742ae0f93db8674707d`. Use the offline procedure for
human QA. Human acceptance, hosted checks and publication remain separate.
