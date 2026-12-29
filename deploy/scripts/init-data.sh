#!/usr/bin/env bash
# Create the /root/data layout, ownership and SELinux labels.
# Idempotent. Safe to re-run.
set -euo pipefail

# shellcheck source=common.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/common.sh"

require_root
if [ -f "$ENV_FILE" ]; then
  load_env
else
  warn ".env not found; using DATA_ROOT=${DATA_ROOT}"
fi

VOL_DIR="${DATA_ROOT}/volumes"
RUNTIME_DIR="${DATA_ROOT}/stack/runtime"
PKG_DIR="${DATA_ROOT}/packages"

log "creating data layout under ${DATA_ROOT}"
mkdir -p \
  "${VOL_DIR}/mariadb" \
  "${VOL_DIR}/clickhouse" \
  "${VOL_DIR}/clickhouse-logs" \
  "${VOL_DIR}/nextjs" \
  "${VOL_DIR}/freeradius/raddb" \
  "${VOL_DIR}/freeradius/log/radacct" \
  "${RUNTIME_DIR}/zeek" \
  "${RUNTIME_DIR}/collector" \
  "${RUNTIME_DIR}/clickhouse" \
  "${RUNTIME_DIR}/state" \
  "${DATA_ROOT}/runtime" \
  "${PKG_DIR}"

chmod 700 "${DATA_ROOT}" 2>/dev/null || true
chmod 755 "${DATA_ROOT}/stack" "${RUNTIME_DIR}" "${DATA_ROOT}/runtime" 2>/dev/null || true
chmod 755 "${RUNTIME_DIR}/zeek" "${RUNTIME_DIR}/collector" "${RUNTIME_DIR}/clickhouse" "${RUNTIME_DIR}/state"
chmod 755 "${PKG_DIR}"

# Container UIDs:
#   mariadb:10.11 image       -> mysql     999
#   clickhouse-server image   -> clickhouse 101
#   freeradius-server image   -> freerad   101
#   Node images commonly use  -> nextjs    1000 (reserved, not mounted)
chown 999:999 "${VOL_DIR}/mariadb"
chown 101:101 "${VOL_DIR}/clickhouse" "${VOL_DIR}/clickhouse-logs"
chown -R 101:101 "${VOL_DIR}/freeradius/raddb" "${VOL_DIR}/freeradius/log"
chown 1000:1000 "${VOL_DIR}/nextjs" 2>/dev/null || true
chown 0:0 "${RUNTIME_DIR}" "${RUNTIME_DIR}/zeek" "${RUNTIME_DIR}/collector" "${RUNTIME_DIR}/clickhouse" "${RUNTIME_DIR}/state"

chmod 750 "${VOL_DIR}" "${VOL_DIR}/mariadb" "${VOL_DIR}/clickhouse" "${VOL_DIR}/clickhouse-logs" \
  "${VOL_DIR}/freeradius" "${VOL_DIR}/freeradius/raddb" "${VOL_DIR}/freeradius/log" 2>/dev/null || true

if command -v selinuxenabled >/dev/null 2>&1 && selinuxenabled; then
  log "applying container_file_t SELinux labels to volume roots"
  for dir in \
    "${VOL_DIR}/mariadb" \
    "${VOL_DIR}/clickhouse" \
    "${VOL_DIR}/clickhouse-logs" \
    "${VOL_DIR}/freeradius/raddb" \
    "${VOL_DIR}/freeradius/log" \
    "${VOL_DIR}/nextjs" \
    "${RUNTIME_DIR}" \
    "${DATA_ROOT}/runtime"; do
    chcon -t container_file_t "$dir" 2>/dev/null || warn "chcon failed for $dir (Docker :Z/:z will relabel at mount time)"
  done
else
  log "SELinux not enforcing; skipping chcon"
fi

log "data layout ready:"
log "  volumes : ${VOL_DIR}"
log "  runtime : ${RUNTIME_DIR}"
log "  health  : ${DATA_ROOT}/runtime"
log "  packages: ${PKG_DIR}"
