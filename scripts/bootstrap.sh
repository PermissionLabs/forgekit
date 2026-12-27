#!/usr/bin/env bash
# ForgeKit bootstrap: copy the harness templates into a target product repo.
# See docs/BOOTSTRAP.md for the full procedure (used by agents and humans).

set -euo pipefail

usage() {
  cat <<'EOF'
usage: scripts/bootstrap.sh <target-repo-path> [--force] [--dry-run]

--dry-run previews the preflight and file actions without writing.

Copies AGENTS.md, CLAUDE.md, docs/, and seeds .context/workflow-state.json
into <target-repo-path>. Copies scripts/worktree-add.sh. Adds .context/ to the
target's .gitignore.

Refuses to overwrite existing harness files unless --force is passed.
Existing docs/PROJECT_CONTEXT.md and .context/workflow-state.json are preserved.

Every path it would write is checked first. If any is a symlink, sits under
a symlinked directory inside the target, is not a regular file, or resolves
outside the target (including a `link/..` path), nothing is written, even
with --force. This holds for symlinks that resolve inside the target too.
EOF
}

forgekit_root="$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)"
# shellcheck source=lib/install.sh
. "$forgekit_root/scripts/lib/install.sh"
if [ "$#" = 1 ] && { [ "$1" = -h ] || [ "$1" = --help ]; }; then
  usage
  exit 0
fi
if ! parse_install_args bootstrap "$@"; then
  usage >&2
  exit 2
fi
preview "DRY RUN: proposed actions only. Conflicts block all writes."

if [ ! -d "$target" ]; then
  echo "error: target is not a directory: $target" >&2
  exit 1
fi

templates="$forgekit_root/templates"

if [ ! -d "$templates" ]; then
  echo "error: templates/ not found at $templates" >&2
  exit 1
fi

# shellcheck source=lib/repo-paths.sh
. "$forgekit_root/scripts/lib/repo-paths.sh"
# shellcheck source=check-target-paths.sh
. "$forgekit_root/scripts/check-target-paths.sh"
# Refuses a symlinked target, also when spelled "link/" or "link/.".
resolve_target_root "$target" || exit 1

trap forgekit_tmp_cleanup EXIT
trap 'exit 1' HUP INT TERM

# Outside-target guard: check every path this script writes before writing
# any of them, so a rejected path never leaves a partial bootstrap behind.
write_targets=(
  "AGENTS.md"
  "CLAUDE.md"
  "scripts/worktree-add.sh"
  ".context/workflow-state.json"
  ".gitignore"
)
while IFS= read -r src; do
  rel="${src#"$templates"/}"
  if [ "$rel" = "docs/PROJECT_CONTEXT.md" ] && [ -e "$target/$rel" ]; then
    continue
  fi
  write_targets+=("$rel")
done < <(find "$templates/docs" -type f | sort)

unsafe=0
# No symlink on a managed path, in-repo or not, and no non-regular file (PR #25).
check_managed_destinations || unsafe=1
for rel in "${write_targets[@]}"; do
  if why="$(write_target_problem "$target/$rel" "$target")"; then
    echo "LINK: $rel $why; --force does not override this" >&2
    unsafe=1
  fi
done
if [ "$unsafe" -ne 0 ]; then
  echo "error: bootstrap stopped before changing files. Replace each LINK or managed-" >&2
  echo "       destination path (and any symlinked directory above it) with a regular" >&2
  echo "       file or directory inside the target (or remove it), then re-run." >&2
  exit 1
fi

# Conflict check.
check_readable .gitignore || exit 1
conflicts=()
check_paths=(
  "AGENTS.md"
  "CLAUDE.md"
  "scripts/worktree-add.sh"
  "docs/AGENT_GUIDE.md"
  "docs/WORKFLOW.md"
  "docs/PHASE_REFS.json"
  "docs/HARNESS_NOTES.md"
  "docs/design-skills"
  "docs/review-skills"
  "docs/command-skills"
  "docs/solutions"
  "docs/changes"
  "docs/decisions"
  "docs/audits"
)
for p in "${check_paths[@]}"; do
  if [ -e "$target/$p" ]; then
    conflicts+=("$p")
  fi
done

if [ "${#conflicts[@]}" -gt 0 ] && [ "$force" != "--force" ]; then
  echo "error: target already contains forgekit files. Re-run with --force to overwrite." >&2
  for c in "${conflicts[@]}"; do
    echo "CONFLICT: $c (already exists)" >&2
  done
  exit 3
fi

copy_file() {
  local src="$1" rel="$2" dst="$target/$2"
  if [ "$rel" = docs/PROJECT_CONTEXT.md ] && [ -e "$dst" ]; then
    preview "KEEP: $rel (project-local file)"
    return 0
  elif [ ! -e "$dst" ]; then
    preview "ADD: $rel"
  elif cmp -s "$src" "$dst"; then
    preview "KEEP: $rel (identical)"
    return 0
  else
    preview "CHANGE: $rel (replace with template)"
  fi
  if [ "$dry_run" = 0 ]; then
    safe_copy_file "$src" "$dst"
  fi
}

copy_file "$templates/AGENTS.md" AGENTS.md
copy_file "$templates/CLAUDE.md" CLAUDE.md
copy_file "$forgekit_root/scripts/worktree-add.sh" scripts/worktree-add.sh
install_helper_mode
while IFS= read -r src; do
  copy_file "$src" "${src#"$templates"/}"
done < <(find "$templates/docs" -type f | sort)

install_state bootstrap
install_gitignore
if [ "$dry_run" = 1 ]; then
  if ! "$forgekit_root/scripts/check-harness-sync.sh" "$target" --after-bootstrap; then
    echo "warn: harness sync would report drift after bootstrap" >&2
  fi
  exit 0
fi

# Parity check before declaring success — AGENTS.md and CLAUDE.md must
# both exist; deeper byte-identical verification is done by
# scripts/check-harness-sync.sh below.
if [ ! -f "$target/AGENTS.md" ] || [ ! -f "$target/CLAUDE.md" ]; then
  echo "error: parity check failed — AGENTS.md or CLAUDE.md missing in target" >&2
  exit 4
fi

# Harness sync verification — confirms every harness-owned file in the
# target is byte-identical to templates/. Surfaces silent drift early.
echo ""
echo "Verifying harness sync..."
if ! "$forgekit_root/scripts/check-harness-sync.sh" "$target"; then
  echo "warn: harness sync check reported drift after bootstrap. This usually" >&2
  echo "      means --force overwrote a file the user had locally modified;" >&2
  echo "      review the diff above before continuing." >&2
fi

cat <<EOF

ForgeKit bootstrapped into: $target

Next steps (see docs/BOOTSTRAP.md "Post-bootstrap checklist"):
  - Fill in $target/docs/PROJECT_CONTEXT.md (stack, commands, paths, local rules).
  - Remove unused placeholder dirs under docs/ if they don't apply yet.
  - Suggested first commit: chore: bootstrap forgekit harness
  - Re-run scripts/check-harness-sync.sh "$target" any time to verify sync.
EOF
