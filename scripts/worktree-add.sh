#!/usr/bin/env bash
# Create an isolated git worktree and seed its local ForgeKit workflow state.
#
# Usage:
#   scripts/worktree-add.sh <worktree-path> -b <branch-name> [base-ref]
#   scripts/worktree-add.sh <worktree-path> <branch-name> [base-ref]
#
# This supports the standard "new branch" flow. Use raw `git worktree` for
# unusual operations, then seed `.context/workflow-state.json` manually.

set -euo pipefail

usage() {
  cat <<'EOF'
usage:
  scripts/worktree-add.sh <worktree-path> -b <branch-name> [base-ref]
  scripts/worktree-add.sh <worktree-path> <branch-name> [base-ref]

Creates the worktree and writes <worktree>/.context/workflow-state.json.
Default base-ref: origin/main
EOF
}

if [ "$#" -lt 2 ] || [ "$#" -gt 4 ]; then
  usage >&2
  exit 2
fi

REPO_ROOT="$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)"
WORKTREE_PATH="$1"
# `git -C "$REPO_ROOT" worktree add` resolves a relative path against
# REPO_ROOT, so the worktree is located the same way here (A5, follow-ups r1):
# from another working directory a relative path no longer names a different
# place, and "-" or "-P" can never reach cd as $OLDPWD or an option.
case "$WORKTREE_PATH" in
  /*) ;;
  *) WORKTREE_PATH="$REPO_ROOT/$WORKTREE_PATH" ;;
esac

default_branch() {
  # Use origin's default branch, falling back to main if origin/HEAD is unset.
  local d b
  d="${1:-.}"
  b="$(git -C "$d" symbolic-ref --quiet --short refs/remotes/origin/HEAD 2>/dev/null || true)"
  b="${b#origin/}"
  [ -n "$b" ] || b="main"
  printf '%s\n' "$b"
}
DEFAULT_BRANCH="$(default_branch "$REPO_ROOT")"

if [ "${2:-}" = "-b" ]; then
  if [ "$#" -lt 3 ]; then
    usage >&2
    exit 2
  fi
  BRANCH="$3"
  BASE_REF="${4:-origin/$DEFAULT_BRANCH}"
else
  BRANCH="$2"
  BASE_REF="${3:-origin/$DEFAULT_BRANCH}"
fi

if ! command -v jq >/dev/null 2>&1; then
  echo "error: jq is required to seed workflow-state.json safely" >&2
  exit 1
fi

# Refresh the base before branching. Only fast-forward a shared checkout
# on the default branch, using the fetched ref without relying on upstream
# configuration. Leave local commits and other sessions' branches alone.
warn_root() { echo "[worktree-add] $1" >&2; }

refresh_root_before_branch() {
  # Fetch only the default branch and the requested origin base.
  local fetch_refs="$DEFAULT_BRANCH"
  case "$BASE_REF" in
    origin/*) [ "${BASE_REF#origin/}" = "$DEFAULT_BRANCH" ] || fetch_refs="$fetch_refs ${BASE_REF#origin/}" ;;
  esac
  # fetch_refs is a space-separated list.
  # shellcheck disable=SC2086
  if ! git -C "$REPO_ROOT" fetch origin $fetch_refs --quiet 2>/dev/null; then
    warn_root "Could not fetch origin. Branching from the local ref for $BASE_REF."
    return 0
  fi
  local cur
  cur="$(git -C "$REPO_ROOT" symbolic-ref --quiet --short HEAD 2>/dev/null || echo '(detached)')"
  if [ "$cur" != "$DEFAULT_BRANCH" ]; then
    warn_root "Root is on $cur instead of $DEFAULT_BRANCH. Skipping fast-forward and branching from $BASE_REF."
    return 0
  fi
  if ! git -C "$REPO_ROOT" merge-base --is-ancestor HEAD "origin/$DEFAULT_BRANCH" 2>/dev/null; then
    warn_root "Local commits prevent a fast-forward to origin/$DEFAULT_BRANCH. Leaving the root unchanged."
    return 0
  fi
  if git -C "$REPO_ROOT" merge --ff-only --quiet "origin/$DEFAULT_BRANCH" 2>/dev/null; then
    warn_root "Fast-forwarded the root to origin/$DEFAULT_BRANCH."
  else
    if ! git -C "$REPO_ROOT" merge-base --is-ancestor HEAD "origin/$DEFAULT_BRANCH" 2>/dev/null; then
      warn_root "The branches diverged during refresh. Skipping fast-forward and branching from $BASE_REF."
    else
      warn_root "Root fast-forward failed. Check for local changes. Branching from $BASE_REF."
    fi
  fi
}

refresh_root_before_branch

git -C "$REPO_ROOT" worktree add "$WORKTREE_PATH" -b "$BRANCH" "$BASE_REF"

cleanup_incomplete_worktree() {
  echo "error: failed to seed workflow state; removing incomplete worktree" >&2
  git -C "$REPO_ROOT" worktree remove "${ABS_WORKTREE:-$WORKTREE_PATH}" --force >/dev/null 2>&1 || true
  git -C "$REPO_ROOT" branch -D "$BRANCH" >/dev/null 2>&1 || true
}

# Physical cd (A7, follow-ups r2): git resolves "<symlink>/.." through the
# link, so a logical cd would land elsewhere (e.g. REPO_ROOT reached through a
# symlinked alias plus "../wt") and could seed an unrelated directory.
if ! ABS_WORKTREE="$(CDPATH='' cd -P -- "$WORKTREE_PATH" && pwd -P)"; then
  cleanup_incomplete_worktree
  exit 1
fi

CTX_DIR="$ABS_WORKTREE/.context"
STATE_FILE="$CTX_DIR/workflow-state.json"

# The seed temp file this process owns; removed on any exit before the final
# mv so a failed jq, chmod or mv never leaves it behind.
STATE_TMP=""
cleanup_state_tmp() {
  if [ -n "$STATE_TMP" ]; then
    rm -f "$STATE_TMP"
    STATE_TMP=""
  fi
}
trap cleanup_state_tmp EXIT
trap 'exit 1' HUP INT TERM

if ! mkdir -p "$CTX_DIR"; then
  cleanup_incomplete_worktree
  exit 1
fi

# The checkout may contain committed links at .context or at the state file.
# Seeding writes a temp file in .context and renames it onto the state file,
# so .context must physically resolve inside the worktree and the state path
# must be absent, a regular file, or a link to one (mv onto a link to a
# directory would move the temp file into that directory). This script is
# copied into product repos on its own, so the check is inline (cd -P /
# pwd -P, portable to bash 3.2 and BSD) rather than from scripts/lib.
seed_target_problem() {
  local ctx_phys
  ctx_phys="$(CDPATH='' cd -P "$CTX_DIR" 2>/dev/null && pwd -P)" || {
    echo ".context cannot be resolved"
    return 0
  }
  case "$ctx_phys" in
    "$ABS_WORKTREE"/*) ;;
    *)
      echo ".context resolves outside the worktree"
      return 0
      ;;
  esac
  if [ -L "$STATE_FILE" ] && [ ! -f "$STATE_FILE" ]; then
    echo ".context/workflow-state.json is a symlink that does not resolve to a regular file"
    return 0
  fi
  if [ -e "$STATE_FILE" ] && [ ! -f "$STATE_FILE" ]; then
    echo ".context/workflow-state.json exists and is not a regular file"
    return 0
  fi
  return 1
}

if seed_problem="$(seed_target_problem)"; then
  echo "error: refusing to seed workflow state: $seed_problem" >&2
  cleanup_incomplete_worktree
  exit 1
fi

if [ -f "$STATE_FILE" ]; then
  echo "warn: workflow state already exists, leaving it unchanged: $STATE_FILE" >&2
else
  # Exclusive random temp name (O_EXCL); a predictable "$STATE_FILE.tmp.$$"
  # could already exist as a symlink and be truncated through. BSD mktemp
  # needs the template to end in X. The temp file is held at 0600 while it is
  # written (set explicitly: mktemp's mode is masked by the umask), and the
  # umask default a plain redirect would give is applied just before the
  # rename (applied earlier, umask 0222 made it read-only before jq wrote).
  if ! STATE_TMP="$(mktemp "$CTX_DIR/.workflow-state.json.tmp.XXXXXX")"; then
    STATE_TMP=""
    cleanup_incomplete_worktree
    exit 1
  fi
  if ! chmod 600 "$STATE_TMP"; then
    cleanup_state_tmp
    cleanup_incomplete_worktree
    exit 1
  fi
  if ! jq -n \
    --arg task "$BRANCH" \
    --arg branch "$BRANCH" \
    --arg path "$ABS_WORKTREE" \
    --arg updated_at "$(date -Iseconds)" \
    '{
      version: 2,
      task: $task,
      phase: "plan",
      branch: $branch,
      isolation: {
        mode: "worktree",
        path: $path,
        branch: $branch,
        verified_before_edit: true
      },
      resume_protocol: {
        read_this_file_on: [
          "task_start",
          "session_resume",
          "context_compaction",
          "phase_transition",
          "before_final_response"
        ],
        read_phase_refs: "on_phase_entry_only",
        phase_refs_source: "docs/PHASE_REFS.json"
      },
      tracks: {},
      reviews: [],
      reviews_open: 0,
      residuals: [],
      verification: {
        passed: ["git worktree add"],
        pending: [],
        skipped: []
      },
      next_step: "Update this workflow state with the concrete task plan before editing files.",
      updated_at: $updated_at
    }' > "$STATE_TMP"; then
    cleanup_state_tmp
    cleanup_incomplete_worktree
    exit 1
  fi
  # mv -f: never an interactive overwrite prompt (commit_sibling_tmp, r12).
  if ! chmod "$(printf '%o' $((0666 & ~0$(umask))))" "$STATE_TMP" \
    || ! mv -f "$STATE_TMP" "$STATE_FILE"; then
    cleanup_state_tmp
    cleanup_incomplete_worktree
    exit 1
  fi
  STATE_TMP=""
fi

echo "Created worktree: $ABS_WORKTREE"
echo "Seeded state:     $STATE_FILE"
echo ""
git -C "$REPO_ROOT" worktree list
echo ""
git -C "$ABS_WORKTREE" status --short --branch
