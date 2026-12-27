#!/usr/bin/env bash
# Verify this dedicated, offline ForgeKit checkout before running its installers.
set -euo pipefail

usage() {
  echo 'usage: scripts/install-pinned.sh <full-commit-sha> bootstrap|update <target> [options]' >&2
  exit 2
}
refuse() {
  echo "error: $1" >&2
  exit 1
}

[ "$#" -ge 3 ] || usage
pin="$1"
case "$2" in
  bootstrap) installer=bootstrap.sh ;;
  update) installer=update-harness.sh ;;
  *) usage ;;
esac
shift 2
[[ "$pin" =~ ^[0-9a-f]{40}$ ]] || usage

# Do not refresh the index, substitute another tree or fetch missing objects.
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_OBJECT_DIRECTORY
export GIT_OPTIONAL_LOCKS=0 GIT_NO_REPLACE_OBJECTS=1 GIT_ALLOW_PROTOCOL='' GIT_NO_LAZY_FETCH=1
root="$(CDPATH='' cd -P -- "$(dirname -- "$0")/.." && pwd -P)"
top="$(git -C "$root" rev-parse --show-toplevel)" || refuse 'expected a ForgeKit working tree'
head="$(git -C "$root" rev-parse --verify 'HEAD^{commit}')" || refuse 'missing source commit'
[ "$root" = "$top" ] && [ "$pin" = "$head" ] || refuse 'check the source root and reviewed SHA'

# Even an ignored file can be copied by the templates/docs walk.
changes="$(git -C "$root" -c core.fsmonitor=false -c core.fileMode=true -c core.ignoreCase=false \
  status --porcelain=v1 \
  --untracked-files=all --ignored --ignore-submodules=none 2>&1)" || refuse 'cannot inspect source'
[ -z "$changes" ] || refuse 'use a clean source without staged, modified, untracked or ignored files'

# Index hints and clean filters can hide changes from status. Compare raw
# installer and template bytes with the pinned blobs before loading any helper.
git -C "$root" ls-tree -r HEAD -- scripts templates |
  while read -r mode type oid path; do
    path="$root/$path"
    [ "$type" = blob ] && [ -f "$path" ] && [ ! -L "$path" ] || exit 1
    case "$mode" in
      100644) [ ! -x "$path" ] || exit 1 ;;
      100755) [ -x "$path" ] || exit 1 ;;
      *) exit 1 ;;
    esac
    actual="$(git -C "$root" hash-object --no-filters -- "$path")" && [ "$actual" = "$oid" ] || exit 1
  done || refuse 'cannot verify source files'

exec "$root/scripts/$installer" "$@"
