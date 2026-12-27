#!/usr/bin/env bash
# Update ForgeKit-owned files in an already bootstrapped product repo.
# Preserves project-local context and runtime state.

set -euo pipefail

usage() {
  cat <<'EOF'
usage: scripts/update-harness.sh <target-repo-path> [--force] [--dry-run] [--porcelain|--porcelain=v2]

--dry-run previews the preflight and file actions without writing.
--porcelain reserves stdout for a versioned result and changed paths.
--porcelain=v2 also reports the workflow-state decision.
See docs/BOOTSTRAP.md for the tab-separated format and exit codes.

Updates ForgeKit-owned files in <target-repo-path> from this checkout's
templates/. Refuses to change files when drift is present unless --force is
passed.

Always preserves:
  - docs/PROJECT_CONTEXT.md
  - existing .context/workflow-state.json task state, filling missing
    resume events, read policy and phase reference source with jq

Seeds compact v2 only when no state file exists.

Files carrying a forgekit-override marker are skipped.

Every path it would write is checked first. If any is a symlink, sits under
a symlinked directory inside the target, is not a regular file, or resolves
outside the target repository (including a `link/..` path), nothing is
written, even with --force. This holds for symlinks that resolve inside the
repository too.
EOF
}

forgekit_root="$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)"
# shellcheck source=lib/install.sh
. "$forgekit_root/scripts/lib/install.sh"
if [ "$#" = 1 ] && { [ "$1" = -h ] || [ "$1" = --help ]; }; then
  usage
  exit 0
fi
if ! parse_install_args update "$@"; then
  usage >&2
  exit 2
fi
# shellcheck source=lib/repo-paths.sh
. "$forgekit_root/scripts/lib/repo-paths.sh"

# Reserve the original stdout for the final record, including early exits
# under errexit. Never infer writes from preview text or the target Git diff.
stage=preflight
state_result=not_reached
finish_update() {
  local rc="$?" mode=apply result=blocked
  forgekit_tmp_cleanup
  if [ "$dry_run" = 1 ]; then mode=preview; fi
  case "$stage" in
    preview) result=preview_failed; if [ "$rc" = 0 ]; then result=preview; fi ;;
    apply)
      result=apply_failed
      if [ "${#changed_paths[@]}" -gt 0 ]; then result=partial; fi ;;
    verify) result=verification_failed; if [ "$rc" = 0 ]; then result=success; fi ;;
  esac
  if [ "$porcelain" = 2 ]; then
    printf 'forgekit-update-v2\t%s\t%s\t%s\t%s\t%s\n' "$mode" "$result" "$rc" "${#changed_paths[@]}" "$state_result" >&3
  else
    printf 'forgekit-update-v1\t%s\t%s\t%s\t%s\n' "$mode" "$result" "$rc" "${#changed_paths[@]}" >&3
  fi
  if [ "${#changed_paths[@]}" -gt 0 ]; then
    printf 'changed\t%s\n' "${changed_paths[@]}" >&3
  fi
}
if [ "$porcelain" != 0 ]; then
  exec 3>&1 1>&2
  trap finish_update EXIT
  # A signal can arrive between a rename and record_change. Only clean
  # up in that case. A complete-looking result could omit committed files.
  trap 'trap forgekit_tmp_cleanup EXIT; exit 129' HUP
  trap 'trap forgekit_tmp_cleanup EXIT; exit 130' INT
  trap 'trap forgekit_tmp_cleanup EXIT; exit 141' PIPE
  trap 'trap forgekit_tmp_cleanup EXIT; exit 143' TERM
else
  trap forgekit_tmp_cleanup EXIT
  trap 'exit 1' HUP INT TERM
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

# shellcheck source=check-target-paths.sh
. "$forgekit_root/scripts/check-target-paths.sh"
# Refuses a symlinked target, also when spelled "link/" or "link/.".
resolve_target_root "$target" || exit 1

if [ "$(git -C "$target" rev-parse --is-inside-work-tree 2>/dev/null)" != true ]; then
  echo "error: target is not a git repository: $target" >&2
  exit 1
fi

has_override() {
  local f="$1"
  # grep without -q reads all input: under pipefail an early grep -q exit
  # could SIGPIPE head and turn a match into a miss (seen under load).
  [ -f "$f" ] && head -n 5 "$f" 2>/dev/null \
    | grep -E '^[[:space:]]*((<!--|#|//)[[:space:]]*forgekit-override:|"forgekit-override"[[:space:]]*:)' >/dev/null
}

# Pre-check for one write target (relative path $1). Reports the path and
# the reason only; content is never read.
guard_write_target() {
  local rel="$1" why
  why="$(write_target_problem "$target/$rel" "$target")" || return 0
  echo "LINK: $rel $why; --force does not override this. Fix: replace it with a regular file inside the repository" >&2
  return 1
}

same_entrypoint_body() {
  diff <(tail -n +2 "$1") <(tail -n +2 "$2") >/dev/null
}

copy_entrypoint_preserving_title() {
  local src="$1" dst="$2"
  mkdir -p "$(dirname "$dst")"
  if [ ! -s "$dst" ]; then
    safe_copy_file "$src" "$dst"
    return
  fi
  make_sibling_tmp "$dst" || return 1
  # Each step is checked on its own: errexit is off on the left of `||`, so
  # a grouped `{ head; tail; } > tmp || return 1` let a failed head (an
  # unreadable file) commit a body without its title line.
  head -n 1 "$dst" > "$FORGEKIT_TMP" || return 1
  # A one-line title may lack a final newline. Keep the template body
  # separate so the sync check sees the same lines as the preview.
  if [ -n "$(tail -c 1 "$FORGEKIT_TMP")" ]; then
    printf '\n' >> "$FORGEKIT_TMP" || return 1
  fi
  tail -n +2 "$src" >> "$FORGEKIT_TMP" || return 1
  # Replaces an in-repo symlink itself, never the file it points to.
  commit_sibling_tmp "$dst"
}

# Share file decisions between the preflight and apply passes.
# During preflight only --dry-run prints the planned actions.
update_file() {
  local src="$1" rel="$2" mode="${3:-exact}" dst="$target/$2"
  local action=ADD reason=""
  if [ "$pass" = check ]; then
    guard_write_target "$rel" || return 1
    if [ "$rel" != docs/PROJECT_CONTEXT.md ]; then
      check_readable "$rel" || return 1
    fi
  fi

  if [ -e "$dst" ]; then
    if [ "$rel" = docs/PROJECT_CONTEXT.md ]; then
      reason="project-local file preserved"
    elif has_override "$dst"; then
      reason="forgekit-override marker"
    elif [ "$mode" = entrypoint ] && same_entrypoint_body "$src" "$dst"; then
      reason="title-line diff allowed"
    elif [ "$mode" = exact ] && cmp -s "$src" "$dst"; then
      reason=identical
    fi
    if [ -n "$reason" ]; then
      preview "KEEP: $rel ($reason)"
      if [ "$pass" = apply ]; then
        case "$reason" in
          identical) echo "ok:   $rel" ;;
          "title-line diff allowed") echo "ok:   $rel ($reason)" ;;
          *) echo "skip: $rel ($reason)" ;;
        esac
      fi
      return 0
    fi
    if [ "$force" != "--force" ]; then
      echo "DRIFT: $rel (re-run with --force to overwrite, or add forgekit-override)" >&2
      return 1
    fi
    action=CHANGE
    if [ "$mode" = entrypoint ] && [ -s "$dst" ]; then reason=" (body updated, title preserved)"; fi
  fi

  preview "$action: $rel$reason"
  if [ "$pass" = check ]; then return 0; fi
  if [ "$mode" = entrypoint ]; then
    copy_entrypoint_preserving_title "$src" "$dst"
  else
    safe_copy_file "$src" "$dst"
  fi
  record_change "$rel"
  echo "copy: $rel$reason"
}

# GEMINI.md is an optional alias of AGENTS.md that this script never writes.
# A symlink must reach the AGENTS.md path itself (directly or through other
# links): AGENTS.md may be replaced by a new regular file below, so a link
# that only shares its final target (both linking to .harness/AGENTS.md)
# would stop matching. --force cannot repair it, so this blocks even with
# --force, before any file changes. A directory is refused the same way; a
# regular file is project-managed and only warned about. Host load rules
# (byte cap, frontmatter) are enforced by the final check-harness-sync.sh run.
# A chain whose hops pass through another file this script writes (e.g.
# GEMINI.md -> docs/WORKFLOW.md -> ../AGENTS.md) is refused too: that hop is
# replaced by a regular file below, which would break the alias mid-update.

# Physical paths (one per line) of every file this script may write other
# than AGENTS.md: parent resolved with cd -P, final component kept as is, the
# same form link_chain_reaches compares hops in. Missing parents are skipped
# (no existing hop can live there).
managed_write_paths() {
  local rel dir src
  {
    printf '%s\n' CLAUDE.md scripts/worktree-add.sh .context/workflow-state.json .gitignore
    find "$templates/docs" -type f | while IFS= read -r src; do
      printf '%s\n' "${src#"$templates"/}"
    done
  } | while IFS= read -r rel; do
    dir="$(CDPATH='' cd -P "$(dirname "$target/$rel")" 2>/dev/null && pwd -P)" || continue
    printf '%s\n' "${dir%/}/$(basename "$rel")"
  done
}

# Inode of the directory entry $1 itself (lstat: a final symlink is not
# followed; ls -d does not follow symlink operands on BSD or GNU).
entry_inode() {
  ls -di -- "$1" 2>/dev/null | awk 'NR == 1 { print $1 }'
}

# True when $1 and $2 name the same existing directory entry. Compares
# filesystem identity, not spelling, so case variants on a case-insensitive
# filesystem (docs/workflow.md, DOCS/WORKFLOW.md) match: the parents must be
# the same directory and the entries the same inode, without following a
# final symlink (a link hop is its own entry, distinct from its target).
same_entry() {
  local a="$1" b="$2" ia ib
  { [ -e "$a" ] || [ -L "$a" ]; } || return 1
  { [ -e "$b" ] || [ -L "$b" ]; } || return 1
  [ "$(dirname "$a")" -ef "$(dirname "$b")" ] || return 1
  ia="$(entry_inode "$a")"
  ib="$(entry_inode "$b")"
  [ -n "$ia" ] && [ "$ia" = "$ib" ]
}

# True when a hop of the link chain starting at $1 (before it reaches $2) is
# the same directory entry as one of the newline-separated physical paths in
# $3 (compared by identity, see same_entry). Prints that hop.
link_chain_hop_in() {
  local p="$1" want="$2" set="$3" dir base link m n=0
  while :; do
    dir="$(CDPATH='' cd -P "$(dirname "$p")" 2>/dev/null && pwd -P)" || return 1
    base="$(basename "$p")"
    p="${dir%/}/$base"
    [ "$p" = "$want" ] && return 1
    while IFS= read -r m; do
      [ -n "$m" ] || continue
      if [ "$m" = "$p" ] || same_entry "$p" "$m"; then
        printf '%s\n' "$p"
        return 0
      fi
    done <<EOS
$set
EOS
    [ -L "$p" ] || return 1
    n=$((n + 1))
    [ "$n" -le 40 ] || return 1
    link="$(readlink "$p")" || return 1
    case "$link" in
      /*) p="$link" ;;
      *) p="${dir%/}/$link" ;;
    esac
  done
}

would_keep_gemini_alias() {
  local f="$target/GEMINI.md" root_phys link hop
  if [ -L "$f" ]; then
    root_phys="$(CDPATH='' cd -P "$target" && pwd -P)"
    if link_chain_reaches "$f" "$root_phys/AGENTS.md"; then
      if hop="$(link_chain_hop_in "$f" "$root_phys/AGENTS.md" "$(managed_write_paths)")"; then
        echo "LINK: GEMINI.md reaches AGENTS.md through ${hop#"$root_phys"/}, which update-harness replaces with a regular file; --force does not fix this. Fix: (cd \"$target\" && ln -sfn AGENTS.md GEMINI.md)" >&2
        return 1
      fi
      return 0
    fi
    link="$(readlink "$f")"
    echo "LINK: GEMINI.md is a symlink (-> $link) that does not resolve through AGENTS.md; --force does not fix this. Fix: (cd \"$target\" && ln -sfn AGENTS.md GEMINI.md), or remove it" >&2
    return 1
  fi
  if [ -e "$f" ] && [ ! -f "$f" ]; then
    echo "LINK: GEMINI.md is not a regular file or a symlink to AGENTS.md; --force does not fix this. Fix: remove it, or (cd \"$target\" && ln -sfn AGENTS.md GEMINI.md)" >&2
    return 1
  fi
  if [ -f "$f" ]; then
    echo "warn: GEMINI.md is a project-managed standalone file; update-harness does not update it (prefer: ln -sfn AGENTS.md GEMINI.md)" >&2
  fi
  return 0
}

drift=0

# No symlink on a managed path, in-repo or not, and no non-regular file
# (PR #25). A refusal sets drift, which stops the run below before any write.
# The per-file checks still run so every problem is reported in one pass;
# they read a managed file (has_override/cmp) only after guard_write_target
# has refused any path resolving outside the target, so a refused in-repo
# link is at most read inside the repository, never written.
check_managed_destinations || drift=1
pass=check

for rel in AGENTS.md CLAUDE.md; do
  update_file "$templates/$rel" "$rel" entrypoint || drift=1
done
would_keep_gemini_alias || drift=1

update_file "$forgekit_root/scripts/worktree-add.sh" "scripts/worktree-add.sh" || drift=1

while IFS= read -r src; do
  rel="${src#"$templates"/}"
  update_file "$src" "$rel" || drift=1
done < <(find "$templates/docs" -type f | sort)

# Other files this script writes or appends to.
guard_write_target ".context/workflow-state.json" || drift=1
guard_write_target ".gitignore" && check_readable .gitignore || drift=1

if [ "$drift" -ne 0 ]; then
  echo "" >&2
  echo "update stopped before changing files." >&2
  echo "Review the drift. DRIFT lines: re-run with --force if those harness files should match ForgeKit." >&2
  echo "LINK lines: apply the fix named on the line first (--force does not repair symlinks" >&2
  echo "or allow writes that resolve outside the repository)." >&2
  echo "\"error: symlink in managed destination\" / \"not a regular file\" lines: replace that" >&2
  echo "path (or the symlinked directory above it) with a regular file or directory;" >&2
  echo "--force does not override this." >&2
  exit 1
fi

if [ "$dry_run" = 0 ]; then
  stage=apply
  pass=apply
  for rel in AGENTS.md CLAUDE.md; do
    update_file "$templates/$rel" "$rel" entrypoint
  done
  update_file "$forgekit_root/scripts/worktree-add.sh" "scripts/worktree-add.sh"
  while IFS= read -r src; do
    update_file "$src" "${src#"$templates"/}"
  done < <(find "$templates/docs" -type f | sort)
fi

install_helper_mode
install_state update
install_gitignore
if [ "$dry_run" = 1 ]; then
  stage=preview
  "$forgekit_root/scripts/check-harness-sync.sh" "$target" --after-update
  exit 0
fi

echo ""
stage=verify
echo "Verifying harness sync..."
if sync_out="$("$forgekit_root/scripts/check-harness-sync.sh" "$target" 2>&1)"; then
  printf '%s\n' "$sync_out"
else
  printf '%s\n' "$sync_out" >&2
  cat <<EOF >&2

ForgeKit harness files were updated in: $target

Harness sync still reports drift. Fix each cause listed above:
EOF
  # Hints follow the checker's drift classes; forgekit-override only helps
  # template drift, never host load rules or symlinks.
  if printf '%s\n' "$sync_out" | grep -E '^(DRIFT|MISSING|STALE):' >/dev/null; then
    echo "hint: DRIFT/MISSING/STALE: remove stale harness files, or add a forgekit-override" >&2
    echo "      marker where the target should intentionally diverge." >&2
  fi
  if printf '%s\n' "$sync_out" | grep -E '^(SIZE|FORMAT):' >/dev/null; then
    echo "hint: SIZE/FORMAT: shrink the entrypoint (move detail into docs/) or remove its" >&2
    echo "      leading YAML frontmatter; forgekit-override does not exempt host load rules." >&2
  fi
  if printf '%s\n' "$sync_out" | grep -E '^LINK:' >/dev/null; then
    echo "hint: LINK: apply the fix named on each LINK line; forgekit-override and --force" >&2
    echo "      do not repair symlinks." >&2
  fi
  exit 1
fi

cat <<EOF

ForgeKit harness updated in: $target

Next steps:
  - Review git diff in the target repo.
  - Commit the harness update in the target repo.
  - For existing task worktrees, confirm .context/workflow-state.json has
    resume_protocol.phase_refs_source = "docs/PHASE_REFS.json".
EOF
