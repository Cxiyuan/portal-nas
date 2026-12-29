#!/usr/bin/env bash
# Create a migration tarball of the stack (code/config/scripts), excluding
# secrets, runtime state, dependency caches and test data.
#
# The archive contains a top-level "stack/" directory and is written to
# /root/data/packages by default (outside the stack, so it is never included).
set -euo pipefail

# shellcheck source=common.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/common.sh"

require_root
if [ -f "$ENV_FILE" ]; then
  load_env
fi

[ -d "$STACK_ROOT" ] || die "stack root not found: ${STACK_ROOT}"
PKG_DIR="${PKG_DIR:-${DATA_ROOT}/packages}"
mkdir -p "$PKG_DIR"

STAMP="$(date +%Y%m%d-%H%M%S)"
OUT="${PKG_DIR}/audit-stack-${STAMP}.tar.gz"
BASE="$(basename "$STACK_ROOT")"
PARENT="$(dirname "$STACK_ROOT")"

[ -d "$PARENT" ] || die "parent directory not found: ${PARENT}"

log "packaging ${STACK_ROOT} -> ${OUT}"
tar -C "$PARENT" -czf "$OUT" \
  --exclude="${BASE}/.env" \
  --exclude="${BASE}/deploy/.env" \
  --exclude="${BASE}/volumes" \
  --exclude="${BASE}/runtime" \
  --exclude="${BASE}/packages" \
  --exclude="${BASE}/node_modules" \
  --exclude="${BASE}/apps/web/node_modules" \
  --exclude="${BASE}/apps/web/.next" \
  --exclude="${BASE}/services/session-collector/__pycache__" \
  --exclude="${BASE}/deploy/ops-agent/__pycache__" \
  --exclude="${BASE}/test-data" \
  --exclude="${BASE}/testdata" \
  --exclude="${BASE}/tests/fixtures" \
  --exclude="*/node_modules" \
  --exclude="*/node_modules/*" \
  --exclude="*/.next" \
  --exclude="*/.next/*" \
  --exclude="*/.env" \
  --exclude="*/.env.local" \
  --exclude="*/.env.development" \
  --exclude="*/.env.production" \
  --exclude="*/.env.test" \
  --exclude="*/.env.*.local" \
  --exclude="*.pcap" \
  --exclude="*.pcapng" \
  --exclude="*.pyc" \
  --exclude="*/__pycache__" \
  --exclude="*/.git" \
  --exclude="*/.git/*" \
  "$BASE"

if ! tar -tzf "$OUT" >/dev/null 2>&1; then
  rm -f "$OUT"
  die "created archive could not be read back"
fi
if tar -tzf "$OUT" | grep -E '(^|/)\.env($|\.)' | grep -v '\.env\.example$' >/dev/null; then
  rm -f "$OUT"
  die "refusing to keep a package that contains an .env file"
fi

chmod 600 "$OUT"
log "package created: ${OUT}"
log "sha256: $(sha256sum "$OUT" | awk '{print $1}')"
log "size:   $(du -h "$OUT" | awk '{print $1}')"
log "restore: tar -C /root/data -xzf ${OUT}"
