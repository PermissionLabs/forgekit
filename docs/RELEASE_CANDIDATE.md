# First v0.1.0 candidate checklist

This is an unreleased candidate. Use a reviewed local commit. No public tag,
package or release is assumed. Record the exact SHA, OS, tool versions,
failures and skips with the review evidence.

## Verify the candidate

From a clean ForgeKit checkout, compare `git rev-parse HEAD` with the SHA
provided for review. Stop on a mismatch or unexpected `git status --short`
output. Use Bash, Git, jq, Bun and Node 20+ for validation. The document
harness itself needs neither Bun nor Node.

```bash
(
  set -eu
  home="$(mktemp -d)"
  trap 'rm -rf "$home"' EXIT
  env -i PATH="$PATH" HOME="$home" TMPDIR="${TMPDIR:-/tmp}" LANG=en_US.UTF-8 \
    GIT_CONFIG_NOSYSTEM=1 GIT_ALLOW_PROTOCOL=file bash scripts/test-modules.sh
)
```

Check the Ubuntu module job and both macOS Seatbelt runs for the same SHA.
On macOS keep the system per-user TMPDIR for snapshots. Only HOME should
use the `/tmp` alias in the alias test. Confirm the enforcing stand-in passes
and the non-enforcing one stops before execution. Record any optional native
Codex skip separately. A Linux run cannot prove Seatbelt enforcement.

## Trial installation

Use a disposable Git working tree. For an upgrade, start with a copy of the
existing project. Pause other writers and save the starting revision,
status, and a private copy of affected files **outside** the target,
including untracked files, modes, .gitignore and ignored .context state.
Record which paths were absent. Keep backups out of logs and commits.

Use the clean source and reviewed `PIN` from the
[offline procedure](BOOTSTRAP.md#offline-install-or-update). Run these
commands from that source. After verification, follow its cleanup step.

```bash
target="$(mktemp -d)"
git init -q "$target"
scripts/install-pinned.sh "$PIN" bootstrap "$target" --dry-run
scripts/install-pinned.sh "$PIN" bootstrap "$target"
scripts/check-harness-sync.sh "$target"
scripts/install-pinned.sh "$PIN" update "$target" --dry-run --porcelain=v2
scripts/install-pinned.sh "$PIN" update "$target" --porcelain=v2
git -C "$target" status --short
```

Run each step only after checking the previous result. Expect clean sync
and an update with no changed paths and an `unchanged` state result with jq
installed. Investigate skipped state maintenance separately. For an existing install, skip bootstrap
and use the [update procedure](BOOTSTRAP.md#existing-repo-update-path).
Earlier installs can report drift on `scripts/worktree-add.sh` because its
messages changed to English. Inspect every conflict and preview with
`--dry-run --force` before considering force. Compare project context
and active task data with the backup. Only absent resume defaults should
be filled. Verify entrypoint loading in the intended host before acceptance.

## Roll back a trial

Discard a disposable trial after inspection. For an existing installation,
stop writers and compare the [update result](BOOTSTRAP.md#update-results-for-automation),
status, diff and ignored state against the saved baseline, including after
an interruption. Check for newly created empty directories as well. A
failed first write can leave them behind even when Git lists no changes.
Restore changed files and modes from the backup. Remove a new file only
after confirming it was absent before the trial and has no later edits.
Restore the ignored task separately if changed. Avoid blanket resets or
cleaning untracked files. Compare status and contents again and run the
previous checkout's sync checker for a prior installation. Keep the backup
until the original state is confirmed. Publication requires a separate
human decision.
