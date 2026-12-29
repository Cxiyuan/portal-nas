#!/usr/bin/env bash
# Show container health, optionally wait for all services to become healthy.
#
# Usage: healthcheck.sh [--wait] [--timeout SECONDS] [--external]
set -euo pipefail

# shellcheck source=common.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/common.sh"

WAIT=0
TIMEOUT=300
EXTERNAL=0

while [ $# -gt 0 ]; do
  case "$1" in
    --wait) WAIT=1 ;;
    --timeout)
      shift
      [ $# -gt 0 ] || die "--timeout needs a value"
      TIMEOUT="$1"
      ;;
    --external) EXTERNAL=1 ;;
    -h|--help)
      sed -n '2,6p' "$0"
      exit 0
      ;;
    *) die "unknown argument: $1" ;;
  esac
  shift
done

load_env
require_cmd docker

SERVICES=(mariadb clickhouse freeradius zeek session-collector web ops-agent)

collect_status() {
  local service cid status
  STATUS_LINES=()
  FAILED=()
  for service in "${SERVICES[@]}"; do
    cid="$(compose ps -q "$service" 2>/dev/null || true)"
    if [ -z "$cid" ]; then
      status="missing"
    else
      status="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$cid" 2>/dev/null || echo unknown)"
    fi
    STATUS_LINES+=("$(printf '%-18s %s' "$service" "$status")")
    case "$status" in
      healthy) ;;
      *) FAILED+=("$service:$status") ;;
    esac
  done
}

print_status() {
  printf '%-18s %s\n' "SERVICE" "STATUS"
  printf '%-18s %s\n' "-------" "------"
  local line
  for line in "${STATUS_LINES[@]}"; do
    printf '%s\n' "$line"
  done
}

external_checks() {
  local rc=0 code
  if command -v ss >/dev/null 2>&1; then
    if ss -lun 2>/dev/null | grep -Eq "(${RADIUS_BIND_IP:-10.44.77.9}|0\.0\.0\.0):1812"; then
      log "external: RADIUS 1812/udp is listening on ${RADIUS_BIND_IP:-10.44.77.9}"
    else
      warn "external: RADIUS 1812/udp is NOT listening on ${RADIUS_BIND_IP:-10.44.77.9}"
      rc=1
    fi
    if ss -lun 2>/dev/null | grep -Eq "(${RADIUS_BIND_IP:-10.44.77.9}|0\.0\.0\.0):1813"; then
      log "external: RADIUS 1813/udp is listening on ${RADIUS_BIND_IP:-10.44.77.9}"
    else
      warn "external: RADIUS 1813/udp is NOT listening on ${RADIUS_BIND_IP:-10.44.77.9}"
      rc=1
    fi
  fi
  WEB_PORT="${WEB_PORT:-80}"
  if [ "$WEB_PORT" = "80" ]; then
    WEB_URL="http://${WEB_BIND_IP:-10.44.77.9}"
  else
    WEB_URL="http://${WEB_BIND_IP:-10.44.77.9}:${WEB_PORT}"
  fi
  code="$(curl -s -o /dev/null -m 5 -w '%{http_code}' "${WEB_URL}/api/me" 2>/dev/null || true)"
  if [ -n "$code" ] && [ "$code" != "000" ] && [ "$code" -lt 500 ] 2>/dev/null; then
    log "external: web UI answers on ${WEB_URL} (HTTP ${code})"
  else
    warn "external: web UI did not answer on ${WEB_URL}"
    rc=1
  fi
  return "$rc"
}

START=$SECONDS
while :; do
  collect_status
  if [ "${#FAILED[@]}" -eq 0 ]; then
    print_status
    if [ "$EXTERNAL" -eq 1 ]; then
      external_checks || exit 1
    fi
    exit 0
  fi
  if [ "$WAIT" -eq 0 ]; then
    print_status
    warn "unhealthy/missing: ${FAILED[*]}"
    exit 1
  fi
  if [ $((SECONDS - START)) -ge "$TIMEOUT" ]; then
    print_status
    warn "timed out after ${TIMEOUT}s; unhealthy/missing: ${FAILED[*]}"
    local_service=""
    for local_service in "${FAILED[@]%%:*}"; do
      compose logs --tail=80 "$local_service" >&2 || true
    done
    exit 1
  fi
  sleep 5
done
