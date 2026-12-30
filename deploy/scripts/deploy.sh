#!/usr/bin/env bash
# Full deployment:
#   init data dirs -> FreeRADIUS bootstrap/schema -> build -> compose up ->
#   wait for health -> schema fallback/verification -> DOCKER-USER firewall.
#
# Safe to re-run. The first run requires .env copied from .env.example and
# build contexts in ../apps/web, ../zeek and ../services/session-collector.
set -Eeuo pipefail

# shellcheck source=common.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/common.sh"

require_root
load_env
require_cmd docker
require_cmd curl
docker compose version >/dev/null 2>&1 || die "docker compose v2 is required"
[ -f "$COMPOSE_FILE" ] || die "compose file not found: $COMPOSE_FILE"

check_secrets() {
  local missing=0 placeholder=0 var value
  for var in \
    MARIADB_ROOT_PASSWORD UI_DB_PASSWORD RADIUS_DB_PASSWORD RADIUS_SHARED_SECRET \
    CH_PASSWORD AUTH_SECRET ADMIN_PASSWORD OPS_AGENT_TOKEN \
    OPNSENSE_API_KEY OPNSENSE_API_SECRET; do
    value="${!var:-}"
    if [ -z "$value" ]; then
      warn "$var is empty"
      missing=1
    elif printf '%s' "$value" | grep -q 'change-me'; then
      warn "$var still contains a placeholder"
      placeholder=1
    elif [ "$var" = "ADMIN_PASSWORD" ] && [ "$value" = "admin123" ]; then
      # Deliberately allowed for the first login (owner requirement). The web
      # UI forces a password change before any other page/API is available.
      warn "ADMIN_PASSWORD is the documented first-login default; the admin must change it after login"
    fi
  done
  if [ "$missing" -ne 0 ]; then
    die "fill in the required secrets in ${ENV_FILE}"
  fi
  if [ "$placeholder" -ne 0 ] && [ "${ALLOW_PLACEHOLDER_SECRETS:-0}" != "1" ]; then
    die "replace placeholder secrets in ${ENV_FILE} (or set ALLOW_PLACEHOLDER_SECRETS=1 for a lab)"
  fi
  if [ -z "${ZEEK_INTERFACE:-}" ]; then
    die "ZEEK_INTERFACE is empty; set the host SPAN/mirror interface in ${ENV_FILE}"
  fi
}

clickhouse_table_count() {
  compose exec -T clickhouse sh -c \
    'exec clickhouse-client --user "$CLICKHOUSE_USER" --password "$CLICKHOUSE_PASSWORD" --query "$1"' \
    sh "SELECT count() FROM system.tables WHERE database = 'audit' AND name IN ('zeek_conn','zeek_dns','zeek_ssl','zeek_http','zeek_quic','auth_sessions','auth_sessions_current','events')" \
    2>/dev/null | tr -d '[:space:]' || true
}

clickhouse_required_columns_count() {
  # The events UI depends on these four objects. They are created by
  # ALTER/CREATE VIEW statements that must also run on an existing volume.
  compose exec -T clickhouse sh -c \
    'exec clickhouse-client --user "$CLICKHOUSE_USER" --password "$CLICKHOUSE_PASSWORD" --query "$1"' \
    sh "SELECT count() FROM system.columns WHERE database = 'audit' AND ((table = 'zeek_http' AND name = 'status_code') OR (table = 'zeek_ssl' AND name = 'established') OR (table = 'events' AND name = 'success') OR (table = 'events' AND name = 'server_ip'))" \
    2>/dev/null | tr -d '[:space:]' || true
}

apply_clickhouse_schema() {
  local count columns attempt applied=0
  [ -f "${STACK_ROOT}/contracts/clickhouse-schema.sql" ] || die "ClickHouse schema file missing"
  # The schema file uses CREATE ... IF NOT EXISTS, ALTER ... IF NOT EXISTS and
  # DROP/CREATE VIEW, so it is idempotent. Re-apply it on every deploy: init
  # scripts only run on an empty volume, and skipping an existing volume would
  # leave stale tables/views after an upgrade.
  log "applying ClickHouse schema (idempotent)"
  # The server can answer health checks while /docker-entrypoint-initdb.d is
  # still running on a fresh volume. Retry for up to ~60s so the two DDL
  # streams do not race to a hard failure.
  for attempt in $(seq 1 20); do
    if compose exec -T clickhouse sh -c 'exec clickhouse-client --user "$CLICKHOUSE_USER" --password "$CLICKHOUSE_PASSWORD" --multiquery' \
      <"${STACK_ROOT}/contracts/clickhouse-schema.sql"; then
      applied=1
      break
    fi
    if [ "$attempt" -eq 20 ]; then
      die "ClickHouse schema import failed after ${attempt} attempts"
    fi
    if [ $((attempt % 5)) -eq 1 ]; then
      warn "ClickHouse schema import failed (attempt ${attempt}/20); retrying up to 60s"
    fi
    sleep 3
  done
  [ "$applied" = "1" ] || die "ClickHouse schema import did not complete"

  count="$(clickhouse_table_count)"
  [ "$count" = "8" ] || die "ClickHouse schema is missing objects (found ${count:-0}/8)"
  columns="$(clickhouse_required_columns_count)"
  [ "$columns" = "4" ] || die "ClickHouse schema is missing required columns/view (found ${columns:-0}/4: zeek_http.status_code, zeek_ssl.established, events.success, events.server_ip)"
  log "ClickHouse schema applied (8 objects; required columns/view present)"
}

mariadb_users_table_count() {
  compose exec -T mariadb sh -c \
    'exec mysql -N -B -uroot -p"$MARIADB_ROOT_PASSWORD" -e "$1"' \
    sh "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = 'audit_ui' AND table_name IN ('users','settings','audit_log','assets')" \
    2>/dev/null | tr -d '[:space:]' || true
}

apply_mariadb_ui_schema() {
  local count attempt applied=0
  [ -f "${STACK_ROOT}/contracts/mariadb-ui-schema.sql" ] || die "MariaDB UI schema file missing"
  # Same rule as ClickHouse: re-apply on every deploy. The file uses
  # CREATE TABLE IF NOT EXISTS; future column additions must be written as
  # ALTER TABLE ... ADD COLUMN IF NOT EXISTS in that file.
  log "applying MariaDB audit_ui schema (idempotent)"
  for attempt in $(seq 1 5); do
    if compose exec -T mariadb sh -c 'exec mysql -uroot -p"$MARIADB_ROOT_PASSWORD"' \
      <"${STACK_ROOT}/contracts/mariadb-ui-schema.sql"; then
      applied=1
      break
    fi
    if [ "$attempt" -eq 5 ]; then
      die "MariaDB audit_ui schema import failed after ${attempt} attempts"
    fi
    warn "MariaDB audit_ui schema import failed (attempt ${attempt}/5); retrying"
    sleep 3
  done
  [ "$applied" = "1" ] || die "MariaDB audit_ui schema import did not complete"
  count="$(mariadb_users_table_count)"
  [ "$count" = "4" ] || die "MariaDB audit_ui schema is missing tables (found ${count:-0}/4)"
  log "MariaDB audit_ui schema applied (4 tables)"
}

configure_clickhouse_server_memory() {
  # ClickHouse must be told a cap below the container cgroup limit; otherwise
  # the kernel OOM-kills the server instead of a query failing with code 241.
  # Derive ~80% of CH_MEM_LIMIT (test 3584m -> ~2.8 GiB, production 6g ->
  # ~4.8 GiB) and persist it so plain `docker compose up` later uses the same
  # value. Idempotent: only rewrites .env when the computed value changed.
  local limit="${CH_MEM_LIMIT:-2560m}" bytes target
  bytes="$(mem_limit_to_bytes "$limit")" || \
    die "CH_MEM_LIMIT is not a valid memory size: ${limit}"
  [ "$bytes" -gt 0 ] || die "CH_MEM_LIMIT must be greater than zero"
  target=$(( bytes * 4 / 5 ))
  if [ "$target" -lt 536870912 ]; then
    die "CH_MEM_LIMIT=${limit} is too small; use at least 640m"
  fi
  if [ "${CH_SERVER_MAX_MEMORY_USAGE:-}" != "$target" ]; then
    log "setting CH_SERVER_MAX_MEMORY_USAGE=${target} (~80% of CH_MEM_LIMIT=${limit})"
    set_env_value CH_SERVER_MAX_MEMORY_USAGE "$target"
    CH_SERVER_MAX_MEMORY_USAGE="$target"
    export CH_SERVER_MAX_MEMORY_USAGE
  fi
}

check_secrets
configure_clickhouse_server_memory
"${SCRIPT_DIR}/init-data.sh"
"${SCRIPT_DIR}/bootstrap-freeradius.sh"

log "installing persistent DOCKER-USER/firewalld rules before exposing RADIUS"
"${SCRIPT_DIR}/install-firewall-unit.sh"

if [ "${USE_CI_IMAGES:-0}" = "1" ]; then
  # CI-built images from GHCR (see .github/workflows/images.yml). Pin the
  # *_IMAGE values in .env to sha-<short> for reproducible deployments.
  log "pulling application images from GHCR"
  compose pull
  log "starting the stack (no local build)"
  compose up -d --remove-orphans --no-build
else
  log "building application images"
  compose build
  log "starting the stack"
  compose up -d --remove-orphans
fi

log "waiting for container health checks"
"${SCRIPT_DIR}/healthcheck.sh" --wait --timeout "${DEPLOY_HEALTH_TIMEOUT:-420}"

log "verifying/importing database schemas"
apply_clickhouse_schema
apply_mariadb_ui_schema

"${SCRIPT_DIR}/healthcheck.sh"

log "deployment complete"
WEB_PORT="${WEB_PORT:-80}"
if [ "$WEB_PORT" = "80" ]; then
  log "UI: http://${WEB_BIND_IP:-10.44.77.9}"
else
  log "UI: http://${WEB_BIND_IP:-10.44.77.9}:${WEB_PORT}"
fi
log "RADIUS: ${RADIUS_BIND_IP:-10.44.77.9}:1812/udp, 1813/udp (NAS ${OPNSENSE_NAS_IP:-10.44.77.254} only)"
