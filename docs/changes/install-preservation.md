# Preserve active work across ForgeKit installs

## Intent and implementation

A forced bootstrap replaced a live v3 task with the compact v2 example.
Bootstrap now seeds only a missing state file. Update still fills absent
resume defaults with jq, comparing JSON values before writing so formatting
alone never triggers a replacement. Neither command migrates state.

Both installers share argument parsing and runtime file decisions. Preview
uses the same guards and copy policy as apply. The sync checker projects
remaining host and stale-file issues without a staging tree. The
[installation guide](../BOOTSTRAP.md) explains exit codes, forced copies
and the single-writer assumption.

## Verification and QA

- `bun test scripts/install.test.ts` exercises fresh and existing projects,
  v2 to v3 adoption, edits, overrides, forced reinstall, repeated updates,
  malformed state, symlinks, invalid arguments and residual sync errors.
- `bash scripts/test-modules.sh` includes these tests, template parity, the
  sync contract and module checks.
- Manual checks confirmed that both previews avoid writer commands, that
  missing jq preserves existing state, and that a retained oversized override
  fails update preview and apply with the same byte count.
- For human QA, preview a forced bootstrap in a disposable migrated checkout.
  Compare the state and project context with saved copies after applying.
  Preview an update with a locally edited harness file before using force.

## Review Cycles

| Cycle | Review | Finding | Disposition |
| --- | --- | --- | --- |
| 1 | Implementation | Fixed a false clean preview when stale files or host errors survive the proposed update. Added an E2E comparison with actual sync output. | fixed |
| 2 | Code | Fixed a missing line break when updating a one-line title. Covered a title without a final newline. | fixed |
| 3 | Security | Fixed a late `.gitignore` link read by checking its destination before grep. Confirmed state links and non-regular files still block forced previews. | fixed |
| 4 | CLI contract | Non-breaking preview flags. Fixed the working-tree check to reject bare repositories. Documented conflict and post-copy exit codes. | fixed |
| 5 | State | Fixed formatting-only rewrites and kept invalid JSON or multiple input documents intact. No schema change. | fixed |
| 6 | Neon, helper permissions | Skip chmod on executable helpers and ensure owner execution under restrictive masks. | fixed |
| 6 | Neon, unreadable paths | Stop before writing on unreadable ignore files or update inputs. Distinguish grep failures from missing entries. | fixed |
| 6 | Neon, regression coverage | Cover bare repositories, invalid JSON streams, missing jq, oversized overrides, permission changes and duplicate flags. | fixed |
| 6 | Neon, titles and help | Correct empty-title output, explain resume defaults and include the update preview. | fixed |
| 6 | Neon, state | Preserve explicit false values and reject non-array event lists without replacing the task. | fixed |
| 6 | Neon, blocked preview | Keep proposed actions visible alongside blocking drift so users can review every path in one pass. | accepted_with_reason |
| 6 | Neon, dangling alias | Warn on noncanonical case until the alias can resolve. A differently cased target is unreliable on case-sensitive volumes. | accepted_with_reason |

## Branch & Merge Evidence

The initial implementation targeted `58b7959`. The reviewed branch
`agent/install-preview-e60e` includes the latest base `a9fa4f8`.
The user requested merge after verification. No separate manual user QA
result has been reported. The PR records the final checks and merge decision.
