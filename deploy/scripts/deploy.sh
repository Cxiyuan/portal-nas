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

apply_clickhouse_schema() {
  local count i
  count="$(clickhouse_table_count)"
  if [ "$count" != "8" ]; then
    # The entrypoint may still be executing /docker-entrypoint-initdb.d just
    # after the server answers /ping. Give it a moment before falling back.
    for i in $(seq 1 30); do
      count="$(clickhouse_table_count)"
      [ "$count" = "8" ] && break
      sleep 2
    done
  fi
  if [ "$count" = "8" ]; then
    log "ClickHouse audit schema present (8 objects)"
    return 0
  fi
  [ -f "${STACK_ROOT}/contracts/clickhouse-schema.sql" ] || die "ClickHouse schema file missing"
  log "ClickHouse initdb did not create the schema; importing contracts/clickhouse-schema.sql"
  compose exec -T clickhouse sh -c 'exec clickhouse-client --user "$CLICKHOUSE_USER" --password "$CLICKHOUSE_PASSWORD" --multiquery' \
    <"${STACK_ROOT}/contracts/clickhouse-schema.sql"
  count="$(clickhouse_table_count)"
  [ "$count" = "8" ] || die "ClickHouse schema import did not create all objects"
  log "ClickHouse audit schema imported"
}

mariadb_users_table_count() {
  compose exec -T mariadb sh -c \
    'exec mysql -N -B -uroot -p"$MARIADB_ROOT_PASSWORD" -e "$1"' \
    sh "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = 'audit_ui' AND table_name IN ('users','settings','audit_log','assets')" \
    2>/dev/null | tr -d '[:space:]' || true
}

apply_mariadb_ui_schema() {
  local count
  count="$(mariadb_users_table_count)"
  if [ "$count" = "4" ]; then
    log "MariaDB audit_ui schema present"
    return 0
  fi
  [ -f "${STACK_ROOT}/contracts/mariadb-ui-schema.sql" ] || die "MariaDB UI schema file missing"
  log "MariaDB audit_ui schema missing; importing contracts/mariadb-ui-schema.sql"
  compose exec -T mariadb sh -c 'exec mysql -uroot -p"$MARIADB_ROOT_PASSWORD"' \
    <"${STACK_ROOT}/contracts/mariadb-ui-schema.sql"
  log "MariaDB audit_ui schema imported"
}

check_secrets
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
