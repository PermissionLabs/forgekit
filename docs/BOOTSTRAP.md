# Bootstrap

This document is the entry point for applying ForgeKit to a product
repository. Both agents and humans follow it.

If you are an agent and the user asks you to "apply ForgeKit", "bootstrap
ForgeKit", or equivalent into a repo, follow this file step by step.

## When to use this

Use this when a repo does not yet have:

- `AGENTS.md` and `CLAUDE.md` at the root
- `docs/AGENT_GUIDE.md`, `docs/WORKFLOW.md`, `docs/PHASE_REFS.json`,
  `docs/PROJECT_CONTEXT.md`
- a gitignored `.context/workflow-state.json`

If the target already has any of these, treat it as already bootstrapped and
ask the user before overwriting.

## Inputs to confirm

Before doing anything, confirm:

1. **Target repo absolute path** (e.g. `/Users/x/code/product-repo`).
2. The target is a git repository (or the user wants you to `git init` it).
3. Whether ForgeKit is already partially applied. Run:
   ```bash
   ls "$TARGET"/AGENTS.md "$TARGET"/CLAUDE.md "$TARGET"/docs/AGENT_GUIDE.md 2>/dev/null
   ```
   If any exist, stop and ask the user how to proceed (`--force` overwrite,
   merge manually, or skip).

## Offline install or update

v0.1.0 is unreleased. Obtain the full lowercase SHA of a reviewed commit
that includes the helper, independently of your checkout. Use a trusted
local clone that already contains the commit. Bash, Git and standard
Unix utilities suffice. Install jq to maintain existing resume defaults.

1. Pause writers. Save the target's status, files and modes outside it,
   including untracked files, `.gitignore` and ignored `.context/`. Note
   absent paths. Use a new checkout directory separate from the target.
2. Prepare a clean source offline. Stop if any command fails.

```bash
PIN='<reviewed 40-character SHA>'
TARGET='/absolute/path/to/product'
CLONE='/absolute/path/to/local/forgekit'
TRIAL="$(mktemp -d)"
SOURCE="$TRIAL/forgekit"
git -C "$CLONE" worktree add --detach "$SOURCE" "$PIN"
cd "$SOURCE"
./scripts/install-pinned.sh "$PIN" bootstrap "$TARGET" --dry-run
```

3. Inspect the no-write preview. For an existing installation use `update`
   in **both** commands. Review any proposed `--force` with a new preview.
   Apply only after the preview succeeds.

```bash
./scripts/install-pinned.sh "$PIN" bootstrap "$TARGET"
./scripts/check-harness-sync.sh "$TARGET"
git -C "$TARGET" status --short
git -C "$TARGET" diff
```

4. To undo, [restore changed files and modes from the backup](RELEASE_CANDIDATE.md#roll-back-a-trial),
   including ignored task state. Remove only confirmed new files with no
   later edits. Recheck against the baseline and the previous pin.

5. After checking the result or restoring the backup, remove only the
   temporary source created in step 2. Stop if Git reports local changes.
   Keep the target and your backup.

```bash
cd "$CLONE" && git worktree remove "$SOURCE" && rmdir "$TRIAL"
```

The relative commands above run from the ForgeKit root. The pinned helper
also accepts invocation by absolute path. It rejects a wrong HEAD, staged or
working tree changes, untracked and ignored files (even local `.context/`),
and installer or template bytes differing from Git. It loads the selected
installer only after checking the source. Keep the source and target idle
throughout. This assumes a trusted helper and Git environment. It cannot
authenticate itself. Invalid syntax exits 2, source refusal exits 1, both
without an update record. Otherwise installer options, output and exit
status pass through unchanged.

## Direct scripts from a local checkout

If a local checkout of forgekit is available, run:

```bash
"$FORGEKIT_ROOT"/scripts/bootstrap.sh "$TARGET" --dry-run
"$FORGEKIT_ROOT"/scripts/bootstrap.sh "$TARGET"
```

This copies entry points + `docs/`, copies `scripts/worktree-add.sh`, seeds
`.context/workflow-state.json`, and adds `.context/` to the target's
`.gitignore`. It refuses to overwrite without `--force`.
Even with `--force`, bootstrap preserves existing `docs/PROJECT_CONTEXT.md`
and `.context/workflow-state.json` byte for byte, including edited v2 or v3
tasks. It only seeds compact v2 if the state file is absent. A forced
bootstrap replaces other template files in full, including local titles and
files with override markers.

Skip ahead to **Post-bootstrap checklist**.

## Preview and exit codes

Both scripts accept one existing directory and each of `--dry-run` and
`--force` at most once, in either order. Prefix names starting with `--`
with `./` and pass a directory named `-h` as `./-h`.
Bootstrap accepts an empty directory. Update requires
a Git working tree. Neither command creates the target directory.

With `--dry-run`, the scripts check the same paths and show proposed
`ADD`, `CHANGE`, `KEEP` and executable-bit (`MODE`) actions without
creating or replacing files or changing permissions. `CONFLICT`, `DRIFT`
or an unsafe path stops preflight before any copy. Include `--force` in the
preview to see what it would replace. Remove only `--dry-run` to apply that choice.

| Exit | Meaning |
| --- | --- |
| 0 | Clean preflight and preview, or successful installation. Bootstrap treats final sync drift as a warning. |
| 1 | Invalid or unsafe target, missing templates, update drift or failed update sync check. |
| 2 | Invalid arguments, including repeated or unknown options. |
| 3 | Bootstrap found existing harness paths without `--force`, even if identical. |
| 4 | Bootstrap could not find both entrypoints after writing (apply only). |

A blocked update may list planned actions for other files. No actions are
applied during preview. Keep the exact spelling `GEMINI.md -> AGENTS.md`
for portability. A differently cased dangling link can trigger a preview
warning even if a case-insensitive volume later resolves it. Both scripts
leave an already executable helper's permissions intact.

The preview also checks for stale files and host loading errors that would
remain after copying. On a real update, these final sync errors can surface
**after** files have changed. A preview cannot predict write failures or
concurrent edits. Pause other writers and review the target diff afterward.

## Update results for automation

Pass `--porcelain` once to `update-harness.sh`. It works with `--force`
and `--dry-run` and needs no extra tools. Human output goes to stderr.
Capture stdout separately, outside the target. For example, an update
that restores a missing file and then finds a stale review document
exits 1 and writes these tab-separated lines to stdout.

```text
forgekit-update-v1	apply	verification_failed	1	1
changed	docs/PHASE_REFS.json
```

The first line contains the version, mode (`apply` or `preview`), result,
decimal exit status and number of changed paths. Each subsequent line
contains `changed`, a tab and a target-relative file path. This covers
completed copies, state and ignore-file updates and mode changes.
A copied helper that also needs chmod appears once.
Split only on the first tab in path records. The list excludes directories,
temporary files, planned actions and unrelated edits.

| Result | Meaning |
| --- | --- |
| `blocked` | Preflight stopped either mode before writes, for example on DRIFT. |
| `preview` / `preview_failed` | Projected sync passed / failed. Neither writes files. |
| `apply_failed` | Apply stopped before completing a file change. |
| `partial` | Apply stopped after at least one file changed, before final sync. |
| `verification_failed` | Final sync failed. Check the path records to see whether anything changed. |
| `success` | Final sync passed. An empty list means the update was a no-op. |

Help and argument errors (exit 2 for invalid usage) have no result record.
Keep the process exit code even when collecting stdout. HUP, INT, PIPE and
TERM interrupt reporting (exit 129, 130, 141 and 143 respectively). Treat
signal exits, missing or truncated results, unknown records and mismatches
in exit code or path count as indeterminate. A file may have been replaced
just before interruption. Inspect the target before retrying. See the
[rollback checklist](RELEASE_CANDIDATE.md#roll-back-a-trial).

### Workflow state in v2

Use `--porcelain=v2` **instead of** `--porcelain`. The version becomes
`forgekit-update-v2` and the header gains a sixth tab-separated field.
All other fields, path lines, exit codes and signal rules stay the same.
For example, a missing entrypoint was restored but the task could not
be parsed. Sync still passed.

```text
forgekit-update-v2	apply	success	0	1	skipped_invalid
changed	CLAUDE.md
```

| State field | Decision at `.context/workflow-state.json` |
| --- | --- |
| `not_reached` | Preflight or an earlier operation stopped the update before state maintenance. |
| `would_seed` / `would_update` | Preview proposes creating the file / adding defaults. |
| `seeded` / `updated` | The seed / defaults were committed to disk. The path appears once, even if a later operation failed. |
| `unchanged` | The checked resume defaults needed no changes. |
| `skipped_invalid` | jq rejected the JSON, document count or structure needed for the update. |
| `skipped_no_jq` / `skipped_error` | jq was unavailable / reading the file or running jq failed. |
| `write_failed` | State replacement failed before completion. Inspect earlier changes before retrying. |

Only `seeded` and `updated` include the state path. Skips leave existing
bytes intact and warn on stderr in both modes. A successful sync can include
a skip. Check both fields, repair the cause and preview again. This checks
resume defaults only. It does not validate the entire task schema.

## Existing repo update path

Use this when a repo already has ForgeKit and should receive newer harness
files. Do **not** use `bootstrap.sh` for routine upgrades; it is intentionally
conservative and will stop on existing harness files.

From a local ForgeKit checkout, run:

```bash
"$FORGEKIT_ROOT"/scripts/update-harness.sh "$TARGET" --dry-run
"$FORGEKIT_ROOT"/scripts/update-harness.sh "$TARGET"
```

If the target has drifted harness-owned files, the update helper stops before
changing files and reports each drifted path. Review the diff, then choose
one:

- Re-run with `--force` when the target should match ForgeKit templates:
  ```bash
  "$FORGEKIT_ROOT"/scripts/update-harness.sh "$TARGET" --dry-run --force
  "$FORGEKIT_ROOT"/scripts/update-harness.sh "$TARGET" --force
  ```
- Add a `forgekit-override` marker when the target intentionally diverges.
- Merge the file manually when the target has project-specific edits that
  should partly survive.

The update helper:

- preserves `docs/PROJECT_CONTEXT.md`
- preserves existing `.context/workflow-state.json` task details
- seeds compact v2 only when state is absent. With `jq` it fills missing
  resume events, read policy and `phase_refs_source` in existing state,
  leaving a complete protocol byte-identical. Unparseable state or missing
  `jq` produces a warning and leaves the file unchanged
- honors `forgekit-override` markers and preserves existing entrypoint titles
- copies new harness files such as `docs/PHASE_REFS.json`
- runs `scripts/check-harness-sync.sh "$TARGET"` at the end

Compatibility note for downstream projects (symlinked harness files):
`bootstrap.sh` and `update-harness.sh` never write through symlinks, and
refuse the whole run (even with `--force`) when a managed path is a symlink,
sits under a symlinked directory inside the target, or exists as something
other than a regular file. This holds for links that resolve **inside** the
repository too (for example `AGENTS.md -> .harness/AGENTS.md`, or a linked
`.gitignore`), with an `error: symlink in managed destination: <path>` line;
a link resolving **outside** the repository is also reported as a `LINK:`
line. A symlinked target root is refused (`error: target is a symlink`),
however it is spelled (`link/`, `link/.`, `link/sub/..`). If
your project keeps harness files behind links:

- decide which copy is canonical, replace the link (or linked directory) with
  that regular file or directory, and delete or stop using the other copy;
- mark the file with `forgekit-override` if it intentionally diverges;
- review `git diff` / `git status` for `typechange` entries (link -> file)
  before committing, then re-run the script.

Expected PR contents in the target repo:

- copied or updated harness-owned files
- `.gitignore` containing `.context/`
- no unrelated product code changes

Known collision points:

- `docs/PHASE_REFS.json` if the target already has a project-local file with
  that name
- locally edited `docs/AGENT_GUIDE.md` or `docs/WORKFLOW.md`
- custom review/design skill files without a `forgekit-override` marker
- in-progress worktrees whose gitignored `.context/workflow-state.json` must be
  updated separately

### Adopting the optional workflow state CLI

Bootstrap and `scripts/worktree-add.sh` seed new tasks with compact v2 state.
To keep your current task when adopting the optional v3 CLI, follow the [migration
guide](../modules/workflow-state/README.md). Preview with `migrate --dry-run`
and back up your state before applying. Running `init` replaces the file.

## Fallback path: manual steps

Use this when the script is unavailable (different machine, partial copy, or
ForgeKit not checked out locally).

Copy these files from forgekit into the target, preserving paths:

| Source (forgekit)                                            | Destination (target)                  |
| ------------------------------------------------------------ | ------------------------------------- |
| `templates/AGENTS.md`                                        | `AGENTS.md`                           |
| `templates/CLAUDE.md`                                        | `CLAUDE.md`                           |
| `scripts/worktree-add.sh`                                    | `scripts/worktree-add.sh`             |
| `templates/docs/AGENT_GUIDE.md`                              | `docs/AGENT_GUIDE.md`                 |
| `templates/docs/WORKFLOW.md`                                 | `docs/WORKFLOW.md`                    |
| `templates/docs/PHASE_REFS.json`                              | `docs/PHASE_REFS.json`                |
| `templates/docs/PROJECT_CONTEXT.md`                          | `docs/PROJECT_CONTEXT.md` (skip if exists) |
| `templates/docs/HARNESS_NOTES.md`                            | `docs/HARNESS_NOTES.md`               |
| `templates/docs/design-skills/*`                             | `docs/design-skills/*`                |
| `templates/docs/review-skills/*`                             | `docs/review-skills/*`                |
| `templates/docs/solutions/*`                                 | `docs/solutions/*`                    |
| `templates/docs/changes/*`                                   | `docs/changes/*`                      |
| `templates/docs/decisions/*`                                 | `docs/decisions/*`                    |
| `templates/docs/audits/*`                                    | `docs/audits/*`                       |
| `templates/.context/workflow-state.compact.example.json`     | `.context/workflow-state.json` (skip if exists) |

Then add `.context/` to the target's `.gitignore` if it isn't already there:

```bash
grep -qxF ".context/" "$TARGET/.gitignore" 2>/dev/null \
  || echo ".context/" >> "$TARGET/.gitignore"
```

## Post-bootstrap checklist

Before handing back to the user, verify:

- `AGENTS.md` and `CLAUDE.md` both exist at the target root.
- `scripts/worktree-add.sh` exists and is executable.
- `docs/AGENT_GUIDE.md`, `docs/WORKFLOW.md`, `docs/PHASE_REFS.json`,
  `docs/PROJECT_CONTEXT.md` exist.
- `.context/workflow-state.json` exists.
- `.context/` appears in `.gitignore`.
- Existing project context and task state are intact. Fill in TBD placeholders
  only for a newly seeded project context.
- The harness sync check passes:
  ```bash
  "$FORGEKIT_ROOT"/scripts/check-harness-sync.sh "$TARGET"
  ```
  `scripts/bootstrap.sh` runs this automatically at the end. Re-run it any
  time to verify the target has not drifted from the harness.

Then suggest to the user:

- Fill in `docs/PROJECT_CONTEXT.md` for the project.
- Remove `docs/` placeholder subdirectories that don't apply yet (e.g. delete
  `docs/decisions/` until the project actually records decisions).
- First commit message:
  ```text
  chore: bootstrap forgekit harness
  ```

## Repo-level enforcement (recommended)

The git write hard gate in `AGENTS.md` and `CLAUDE.md` is a *soft* enforcement:
it tells the agent what not to do, but cannot prevent a misbehaving session from
pushing to `main`. Pair it with repo-level enforcement on the target:

- **GitHub branch protection** on the default branch — require pull requests,
  block direct pushes, and require status checks before merge. Set this up
  immediately after the first push.
- **Local `pre-push` hook** that refuses pushes to `main`/`master` unless an
  override env var is set. Useful when the agent runs locally with full git
  credentials.
- **Harness sync check in CI.** `scripts/check-harness-sync.sh` exits non-zero
  if any harness-owned file has drifted from the templates. Wire it into the
  target repo's CI so silent drift becomes a failing build instead of a
  late-discovered incident. Minimal GitHub Actions example:
  ```yaml
  jobs:
    harness-sync:
      runs-on: ubuntu-latest
      steps:
        - uses: actions/checkout@v4
          with: { submodules: recursive }   # if forgekit is a submodule
        - run: .harness/forgekit/scripts/check-harness-sync.sh .
  ```
  Adjust the script path to wherever the target tracks forgekit (submodule,
  vendored copy, or a pinned tag).

If the target repo is missing branch protection at bootstrap time, surface it
as a setup risk in your handback message rather than silently proceeding.

## Intentional deviation (forgekit-override)

If the project legitimately needs to deviate from a harness file, add the
marker `forgekit-override:` to one of the file's first 5 lines and record the
reason inline. Example for a Markdown file:

```markdown
# Workflow
<!-- forgekit-override: project uses a release-train workflow incompatible
     with the default phase loop; see docs/decisions/0007-release-train.md -->
...
```

`check-harness-sync.sh` skips files carrying the marker with a `skip:` note
instead of failing. Use sparingly — every override is a long-term maintenance
debt and a place where downstream agents can diverge from the harness contract.

The same marker also exempts **project-local extensions** — for example, a
custom `docs/review-skills/team-policy-review.md` that templates do not ship.
Without the marker, the sync check flags any file in a harness-owned
directory that templates no longer has as `STALE` (so renamed or removed
upstream files cannot quietly linger in the target).

For JSON harness files such as `docs/PHASE_REFS.json`, use a top-level
`"forgekit-override"` key instead of a comment marker.
Avoid overriding `docs/PHASE_REFS.json` unless the project has a clear
replacement review-routing policy; stale phase refs can cause agents to miss
required review checklists.

## Refusal cases

Stop and ask the user before continuing if:

- The target path does not exist or is not a directory.
- The target is not a git repository and the user did not say to init one.
- The target already contains forgekit files and `--force` was not specified
  or implicitly granted.
- You cannot locate the forgekit `templates/` directory.

## Agent parity check (required)

Codex, Antigravity, and OpenCode auto-load `AGENTS.md`. Claude Code auto-loads
`CLAUDE.md` (and, in some configurations, `AGENTS.md`). If only one of those
files exists, the other hosts will not receive the shared `docs/AGENT_GUIDE.md`
pointer.

### Antigravity constraints

- Antigravity discovers `AGENTS.md` and `GEMINI.md` by walking from `cwd` up to
  the `.git` root, and deduplicates them by resolved path. A separate
  `GEMINI.md` is not required when `AGENTS.md` exists.
- `GEMINI.md` policy (enforced by `scripts/check-harness-sync.sh`):
  - absent: fine (recommended).
  - symlink: it must resolve to `AGENTS.md` (`ln -sfn AGENTS.md GEMINI.md`).
    A symlink to `CLAUDE.md`, another file, outside the repository, or a broken
    link fails, and `update-harness.sh` refuses to run (even with `--force`)
    until it is fixed or removed.
  - regular file: project-managed. ForgeKit does not compare it with the
    `AGENTS.md` template and `update-harness.sh` never writes it; the check
    only warns, but the Antigravity load rules below still apply.
- `AGENTS.md` and `GEMINI.md` must be standalone Markdown without leading YAML
  frontmatter (`---`).
- Antigravity enforces a **24,000-byte per-file cap** (truncating the tail on
  a line boundary) and a **20,000-token aggregate always-on rule budget**.
  Keep root entry points thin and put project-specific detail in
  `docs/PROJECT_CONTEXT.md` and linked `docs/` files.
- The byte cap and the frontmatter rule apply only to files Antigravity
  auto-loads (`AGENTS.md`, `GEMINI.md`), not to `CLAUDE.md`. A
  `forgekit-override` marker does not exempt them: a truncated rule file drops
  rules silently, so exceeding the cap is always drift.
- Any checked file (root entry points, docs, skills) that resolves outside the
  repository through a symlink — its own or a parent directory's — fails the
  sync check as `LINK`; its content is not printed. `bootstrap.sh` and
  `update-harness.sh` check every path they would write first and refuse the
  whole run (even with `--force`) when one resolves outside the repository,
  is a symlink or sits under a symlinked directory (even one resolving inside
  it), or is not a regular file. Every write goes through a sibling temp
  file renamed into place, so a read-only (`0444`/`0555`) managed file or
  `.gitignore` is replaced, never opened for writing; rewritten files keep
  their own mode.
- Skills under `.agents/skills/<name>/SKILL.md` are natively discovered by both
  Codex and Antigravity.

After bootstrap, verify:

```bash
test -f "$TARGET/AGENTS.md" && test -f "$TARGET/CLAUDE.md"
diff "$TARGET/AGENTS.md" "$TARGET/CLAUDE.md"
# Expected: only the title line differs (e.g. "1c1 / # Agent Entry Point / # Claude Entry Point").
# Files Antigravity auto-loads (AGENTS.md, and GEMINI.md if it is a regular
# file) must stay under its 24,000-byte per-file cap. CLAUDE.md has no such cap.
test "$(wc -c < "$TARGET/AGENTS.md")" -le 24000
if [ -f "$TARGET/GEMINI.md" ] && [ ! -L "$TARGET/GEMINI.md" ]; then
  test "$(wc -c < "$TARGET/GEMINI.md")" -le 24000
fi

test -f "$TARGET/docs/AGENT_GUIDE.md"
test -f "$TARGET/docs/PROJECT_CONTEXT.md"
test -f "$TARGET/docs/WORKFLOW.md"
test -f "$TARGET/docs/PHASE_REFS.json"
```

If any check fails, fix it before reporting bootstrap as complete.
