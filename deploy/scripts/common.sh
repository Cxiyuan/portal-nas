#!/usr/bin/env bash
# Shared helpers. Source this file from deploy scripts; do not execute it.
# Written for Bash 4.2 (CentOS 7.9).

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEPLOY_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
STACK_ROOT="$(cd "${DEPLOY_DIR}/.." && pwd)"
COMPOSE_FILE="${DEPLOY_DIR}/docker-compose.yml"
ENV_FILE="${DEPLOY_DIR}/.env"

DATA_ROOT="${DATA_ROOT:-/root/data}"
COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-audit}"
export DATA_ROOT COMPOSE_PROJECT_NAME

log() {
  printf '[%s] %s\n' "$(date '+%Y-%m-%dT%H:%M:%S%z')" "$*" >&2
}

warn() {
  log "WARN: $*"
}

die() {
  log "ERROR: $*"
  exit 1
}

require_root() {
  [ "$(id -u)" -eq 0 ] || die "this script must be run as root"
}

require_cmd() {
  command -v "$1" >/dev/null 2>&1 || die "required command not found: $1"
}

load_env() {
  [ -f "$ENV_FILE" ] || die "environment file not found: $ENV_FILE (copy .env.example to .env)"
  chmod 600 "$ENV_FILE" 2>/dev/null || true
  # shellcheck disable=SC1090
  set -a
  . "$ENV_FILE"
  set +a
  : "${DATA_ROOT:=/root/data}"
  : "${COMPOSE_PROJECT_NAME:=audit}"
  export DATA_ROOT COMPOSE_PROJECT_NAME
}

compose() {
  docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" -p "${COMPOSE_PROJECT_NAME:-audit}" "$@"
}

# Replace KEY=... in an env file without printing the value.
set_env_value() {
  local key="$1"
  local value="$2"
  local file="${3:-$ENV_FILE}"
  local tmp
  [ -f "$file" ] || die "env file not found: $file"
  tmp="$(mktemp "${file}.XXXXXX")"
  KEY="$key" VALUE="$value" awk '
    BEGIN { k = ENVIRON["KEY"]; v = ENVIRON["VALUE"]; found = 0 }
    index($0, k "=") == 1 { print k "=" v; found = 1; next }
    { print }
    END { if (!found) print k "=" v }
  ' "$file" >"$tmp"
  chmod 600 "$tmp"
  mv -f "$tmp" "$file"
}

# SQL single-quote/backslash escaping for a single value.
sql_escape() {
  printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e "s/'/''/g"
}

validate_identifier() {
  local value="$1" label="$2"
  [[ "$value" =~ ^[A-Za-z0-9_]+$ ]] || die "$label must match [A-Za-z0-9_]+ (got an invalid value)"
}

# Password embedded in FreeRADIUS sql module (double-quoted) and clients.conf.
# Restricting the alphabet keeps sed/heredoc patching safe and unambiguous.
validate_radius_password() {
  local value="$1" label="$2"
  [ -n "$value" ] || die "$label is empty"
  [[ "$value" =~ ^[A-Za-z0-9._:@%+=-]{8,128}$ ]] || \
    die "$label must be 8-128 characters from [A-Za-z0-9._:@%+=-] (it is written into FreeRADIUS config)"
}

validate_shared_secret() {
  local value="$1" label="${2:-RADIUS_SHARED_SECRET}"
  [ -n "$value" ] || die "$label is empty"
  [[ "$value" =~ ^[A-Za-z0-9._:/@%+=-]{16,128}$ ]] || \
    die "$label must be 16-128 characters from [A-Za-z0-9._:/@%+=-]"
}

validate_ipv4() {
  local value="$1" label="$2"
  [[ "$value" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] || die "$label is not a valid IPv4 address: $value"
}

# Converts a docker/compose memory size (3584m, 6g, 6442450944) to bytes.
# Returns non-zero for values this stack does not use.
mem_limit_to_bytes() {
  local value="$1" number unit multiplier
  [[ "$value" =~ ^([0-9]+)([bBkKmMgG]?)$ ]] || return 1
  number="${BASH_REMATCH[1]}"
  unit="${BASH_REMATCH[2]}"
  case "$unit" in
    ""|b|B) multiplier=1 ;;
    k|K) multiplier=1024 ;;
    m|M) multiplier=1048576 ;;
    g|G) multiplier=1073741824 ;;
    *) return 1 ;;
  esac
  printf '%s' "$(( 10#$number * multiplier ))"
}

service_status() {
  local service="$1" cid
  cid="$(compose ps -q "$service" 2>/dev/null || true)"
  if [ -z "$cid" ]; then
    echo "missing"
    return 0
  fi
  docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$cid" 2>/dev/null || echo "unknown"
}

wait_for_healthy() {
  local service="$1"
  local timeout="${2:-180}"
  local start=$SECONDS
  local status
  while :; do
    status="$(service_status "$service")"
    case "$status" in
      healthy)
        log "service ${service} is healthy"
        return 0
        ;;
      unhealthy|exited|dead|missing)
        compose logs --tail=80 "$service" >&2 || true
        die "service ${service} is ${status}"
        ;;
    esac
    if [ $((SECONDS - start)) -ge "$timeout" ]; then
      die "timed out after ${timeout}s waiting for ${service} (status: ${status})"
    fi
    sleep 3
  done
}
