# Adopting workflow state v3

The base scripts write compact v2 state. You can keep using those files with
the document workflow. The optional Bun CLI requires v3. Use `migrate` when
adopting the CLI for an existing task. Use `init` only for a new task because
it replaces the file.

## Preview, back up and apply

Run these commands from the project worktree with other state writers paused.
Set `cli` to the location of the ForgeKit module. The base installer does not
copy it into the target project.

```bash
cli=/path/to/forgekit/modules/workflow-state/state.ts
state=.context/workflow-state.json
branch=$(git branch --show-current)
bun "$cli" migrate --file "$state" --branch "$branch" --worktree "$PWD" --dry-run
```

Check the preview before continuing. It prints the converted state to stdout.
For a regular checkout, use `--checkout` in place of `--worktree`. If
`scripts/worktree-add.sh` already recorded the branch and isolation, omit
both options. Conflicts with recorded values stop the migration.

```bash
backup=$(mktemp "${state}.v2.XXXXXX") &&
  cp "$state" "$backup" &&
  bun "$cli" migrate --file "$state" --branch "$branch" --worktree "$PWD" &&
  bun "$cli" validate --file "$state"
```

Keep the backup private. To roll back before making further changes, run
`cp "$backup" "$state"` from the same shell. Save later edits separately
before restoring an older copy. Each write uses a temporary file and rename.
There is no lock against other processes writing at the same time.

## What changes

- Compact track strings split at the first colon. A review's `open` becomes
  `findings`, and its document path is included in its note.
- The task, resume protocol, QA, residuals, verification and custom top-level
  data remain available. Tracking defaults to true. An existing next step is
  kept unless you supply `--next-step`. The timestamp records the migration.
- A valid v3 file is left alone on repeat runs. Conflicting options, unsupported
  nested fields, invalid data and secret-shaped values stop the conversion
  without a write. The expanded v2 reference template needs manual mapping.
- Other CLI commands continue to require v3 and do not convert on read.
