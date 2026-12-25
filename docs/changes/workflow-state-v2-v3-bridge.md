# Adopt the optional state CLI for an existing task

## Intent and implementation

The bootstrap and worktree helpers write compact v2 state. The optional CLI
validates v3. Previously, adopting the CLI with `init` replaced the task.
The new explicit `migrate` command converts compact tracks and reviews, keeps
resume metadata and validates the result before an atomic write. The scripts
and v3 schema stay unchanged.

The [module guide](../../modules/workflow-state/README.md) covers preview,
backup, migration and rollback. The expanded v2 example needs manual mapping.
Pause concurrent writers during migration.

## Review Cycles

| Cycle | Review | Finding and disposition |
| --- | --- | --- |
| 1 | Implementation review | Fixed conflicting branch handling and covered both real v2 seeds. |
| 2 | Code | Fixed duplicated validation by reusing the v3 validator after translation. Preserved spaces and colons in track notes. |
| 3 | Data handling | Kept the existing field and value checks before conversion and on output. No new runtime dependencies. |
| 4 | API contract | Additive command. Fixed conflicting options that could replace recorded isolation. Existing reads still reject v2. |
| 5 | Migration | Documented backup, rollback and the single-writer assumption. Expanded state remains unsupported to avoid losing nested records. |

## Verification and QA

- Run `bun test modules/workflow-state/state.test.ts` to check preview, failure
  atomicity, re-runs and interoperability with the actual shell helpers.
- Run `bash scripts/check-harness-sync.sh --forgekit` for template parity.
- For human QA, use the module guide on a disposable copy of a compact task.
  Compare its resume protocol, review counts and track notes before and after.
  Repeat migration and verify that the second run leaves the bytes unchanged.

## Branch & Merge Evidence

Target branch is `main`. Human QA, PR, merge and post-merge sync are pending.
