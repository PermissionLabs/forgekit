# shellcheck shell=bash
# Shared by bootstrap and update-harness. Keep path checks in the callers,
# before any content comparison, including in preview mode.
parse_install_args() {
  local installer="$1" arg
  shift
  porcelain=0
  target=""
  force=""
  dry_run=0
  for arg in "$@"; do
    case "$arg" in
      --force) [ -z "$force" ] || return 1; force=--force ;;
      --dry-run) [ "$dry_run" = 0 ] || return 1; dry_run=1 ;;
      --porcelain) [ "$installer" = update ] && [ "$porcelain" = 0 ] || return 1; porcelain=1 ;;
      -h|--*) return 1 ;;
      *) [ -z "$target" ] && [ -n "$arg" ] || return 1; target="$arg" ;;
    esac
  done
  [ -n "$target" ]
}

# Record completed writes only. A helper copy followed by chmod is one path.
changed_paths=()
record_change() {
  local rel
  if [ "${porcelain:-0}" != 1 ]; then return 0; fi
  if [ "${#changed_paths[@]}" -gt 0 ]; then
    for rel in "${changed_paths[@]}"; do
      if [ "$rel" = "$1" ]; then return 0; fi
    done
  fi
  changed_paths+=("$1")
}

preview() {
  if [ "$dry_run" = 1 ]; then
    printf '%s\n' "$1"
  fi
}

# Only the update helper maintains missing resume defaults. Never reformat
# an otherwise unchanged file. An empty input or JSON stream is not a task.
updated_state() {
  jq -s '
    if length != 1 or (.[0] | type) != "object" then error("invalid state") else . end
    | .[0] as $old | $old
    | def missing($v): if . == null then $v else . end;
    def append_missing($v): if index($v) then . else . + [$v] end;
    .resume_protocol.read_this_file_on = (
      (.resume_protocol.read_this_file_on | missing([]))
      | if type == "array" then . else error("invalid resume events") end
      | append_missing("task_start")
      | append_missing("session_resume")
      | append_missing("context_compaction")
      | append_missing("phase_transition")
      | append_missing("before_final_response")
    )
    | .resume_protocol.read_phase_refs |= missing("on_phase_entry_only")
    | .resume_protocol.phase_refs_source |= missing("docs/PHASE_REFS.json")
    | select(. != $old)
  ' "$1" 2>/dev/null
}

install_state() {
  local rel=.context/workflow-state.json next
  local file="$target/$rel"
  if [ ! -e "$file" ]; then
    preview "ADD: $rel (compact v2 seed)"
    if [ "$dry_run" = 0 ]; then
      safe_copy_file "${templates:?}/.context/workflow-state.compact.example.json" "$file"
      record_change "$rel"
      echo "copy: $rel"
    fi
    return 0
  fi

  if [ "$1" = bootstrap ]; then
    preview "KEEP: $rel (existing task state)"
  elif ! command -v jq >/dev/null 2>&1; then
    echo "warn: jq not found; leaving existing $rel unchanged" >&2
    preview "KEEP: $rel (jq unavailable)"
  elif ! next="$(updated_state "$file")"; then
    echo "warn: could not update $rel" >&2
    preview "KEEP: $rel (could not read resume protocol)"
  elif [ -z "$next" ]; then
    preview "KEEP: $rel (resume protocol complete)"
  elif [ "$dry_run" = 1 ]; then
    echo "CHANGE: $rel (add missing resume_protocol defaults)"
  else
    make_sibling_tmp "$file"
    printf '%s\n' "$next" > "$FORGEKIT_TMP"
    commit_sibling_tmp "$file"
    record_change "$rel"
    echo "update: $rel resume_protocol"
  fi
}

check_readable() {
  if [ -f "$target/$1" ] && [ ! -r "$target/$1" ]; then
    echo "error: cannot read $1" >&2
    return 1
  fi
}

install_gitignore() {
  local file="$target/.gitignore" action=ADD why
  # A link may have appeared after the write preflight (e.g. during chmod).
  if [ -L "$file" ] && why="$(write_target_problem "$file" "$target")"; then
    echo "LINK: $file $why; refusing to write it" >&2
    return 1
  fi
  if [ -e "$file" ]; then
    if grep -qxF ".context/" "$file"; then
      preview "KEEP: .gitignore (.context/ already listed)"
      return 0
    elif [ "$?" -ne 1 ]; then
      echo "error: cannot read .gitignore" >&2
      return 1
    fi
    action=CHANGE
  fi
  if [ "$dry_run" = 1 ]; then
    echo "$action: .gitignore (append .context/)"
  else
    append_line_via_tmp "$file" ".context/" "$target"
    record_change .gitignore
    echo "update: .gitignore"
  fi
}

install_helper_mode() {
  local helper="$target/scripts/worktree-add.sh"
  if [ ! -x "$helper" ]; then
    if [ "$dry_run" = 1 ]; then
      echo "MODE: scripts/worktree-add.sh (make executable)"
    else
      # Permit owner execution even under a restrictive umask. Keep the
      # caller's group/other mask and complete the mode change in one step.
      (umask u+x && chmod +x "$helper")
      record_change scripts/worktree-add.sh
    fi
  fi
}
