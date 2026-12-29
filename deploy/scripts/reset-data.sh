#!/usr/bin/env bash
# DESTRUCTIVE: stop the stack and delete all persistent/volume/runtime data.
#
# Usage:
#   reset-data.sh --yes                  # interactive, type RESET to confirm
#   CONFIRM_RESET=RESET reset-data.sh --yes   # non-interactive
#
# The stack source (/root/data/stack/apps, deploy, contracts, ...) is NOT
# deleted. Only /root/data/volumes/*, /root/data/stack/runtime/* and
# /root/data/runtime/* (collector health file).
set -euo pipefail

# shellcheck source=common.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/common.sh"

require_root
if [ -f "$ENV_FILE" ]; then
  load_env
fi

[ "${1:-}" = "--yes" ] || die "refusing to delete data without --yes"

case "$DATA_ROOT" in
  ""|"/"|"/root"|"/home"|"/usr"|"/var"|"/etc") die "unsafe DATA_ROOT: ${DATA_ROOT}" ;;
esac
[ "$DATA_ROOT" != "/" ] || die "unsafe DATA_ROOT"

if [ -t 0 ]; then
  printf 'Type RESET to delete %s/volumes and %s/stack/runtime: ' "$DATA_ROOT" "$DATA_ROOT" >&2
  read -r answer
  [ "$answer" = "RESET" ] || die "confirmation failed"
else
  [ "${CONFIRM_RESET:-}" = "RESET" ] || die "non-interactive reset requires CONFIRM_RESET=RESET"
fi

log "stopping the stack"
if [ -f "$COMPOSE_FILE" ] && [ -f "$ENV_FILE" ]; then
  compose down --remove-orphans || warn "compose down reported an error; continuing"
else
  warn "compose file or .env missing; skipping compose down"
fi

for dir in "${DATA_ROOT}/volumes" "${DATA_ROOT}/stack/runtime" "${DATA_ROOT}/runtime"; do
  if [ -d "$dir" ]; then
    log "deleting contents of ${dir}"
    find "$dir" -mindepth 1 -maxdepth 1 -exec rm -rf -- {} +
  fi
done

log "recreating empty directories"
"${SCRIPT_DIR}/init-data.sh"

log "data reset complete; run deploy.sh to rebuild the stack"
