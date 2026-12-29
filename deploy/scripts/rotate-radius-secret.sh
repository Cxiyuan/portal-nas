#!/usr/bin/env bash
# Two-phase RADIUS shared-secret rotation and FreeRADIUS reload.
#
#   rotate-radius-secret.sh --generate-only
#       Generate a 64-hex secret and print it to the terminal only. Writes
#       nothing. Paste it into OPNsense first.
#
#   rotate-radius-secret.sh --apply [--secret-file FILE] [--no-reload]
#       Read the secret that is already configured in OPNsense from stdin
#       (or FILE), update deploy/.env and radius.nas, verify both hashes, and
#       restart FreeRADIUS. Do not pass the secret as an argument: it would
#       land in shell history.
#
#   rotate-radius-secret.sh --reload
#       Restart FreeRADIUS only. Refuses to run if .env and radius.nas differ.
#       --restart is accepted as an alias.
#
#   rotate-radius-secret.sh --check
#       Print the current .env/nas sha256 prefixes and whether they match.
#       Never prints the secret.
set -Eeuo pipefail

# shellcheck source=common.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/common.sh"

usage() {
  sed -n '2,25p' "$0" >&2
}

require_root
load_env
require_cmd openssl
require_cmd sha256sum

: "${RADIUS_DB_NAME:?RADIUS_DB_NAME is required}"
: "${OPNSENSE_NAS_IP:?OPNSENSE_NAS_IP is required}"
validate_identifier "$RADIUS_DB_NAME" "RADIUS_DB_NAME"

MODE=""
SECRET_FILE=""
APPLY_RELOAD=1

while [ $# -gt 0 ]; do
  case "$1" in
    --generate-only) MODE=generate ;;
    --apply) MODE=apply ;;
    --reload|--restart) MODE=reload ;;
    --check) MODE=check ;;
    --no-reload) APPLY_RELOAD=0 ;;
    --secret-file)
      shift
      [ $# -gt 0 ] || die "--secret-file requires a path"
      SECRET_FILE="$1"
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *) die "unknown argument: $1" ;;
  esac
  shift
done

[ -n "$MODE" ] || {
  usage
  exit 2
}

nas_ip_sql="$(sql_escape "$OPNSENSE_NAS_IP")"

mysql_exec() {
  local sql="$1"
  compose exec -T mariadb sh -c 'exec mysql -uroot -p"$MARIADB_ROOT_PASSWORD" -N' <<SQL
$sql
SQL
}

secret_sha12() {
  printf '%s' "$1" | sha256sum | cut -c1-12
}

read_secret() {
  local secret=""
  if [ -n "$SECRET_FILE" ]; then
    [ -f "$SECRET_FILE" ] || die "secret file not found: ${SECRET_FILE}"
    secret="$(cat "$SECRET_FILE")"
  elif [ -t 0 ]; then
    read -r -s -p "New RADIUS shared secret: " secret
    printf '\n' >&2
  else
    IFS= read -r secret
  fi
  secret="${secret%$'\r'}"
  secret="${secret%$'\n'}"
  [ -n "$secret" ] || die "secret is empty"
  validate_shared_secret "$secret"
  printf '%s' "$secret"
}

verify_hashes() {
  local env_secret="$1" db_secret="$2"
  local env_hash db_hash
  env_hash="$(secret_sha12 "$env_secret")"
  db_hash="$(secret_sha12 "$db_secret")"
  if [ "$env_hash" != "$db_hash" ]; then
    die "secret verification failed: .env sha256=${env_hash}, nas sha256=${db_hash}"
  fi
  log "secret verified; sha256=${env_hash}"
}

case "$MODE" in
  generate)
    { printf '' >/dev/tty; } 2>/dev/null || \
      die "--generate-only requires an interactive terminal (/dev/tty)"
    NEW_SECRET="$(openssl rand -hex 32)"
    validate_shared_secret "$NEW_SECRET"
    {
      printf '\n'
      printf 'New RADIUS shared secret (paste into OPNsense; do not redirect):\n'
      printf '%s\n' "$NEW_SECRET"
      printf '\n'
      printf 'Next: save it in OPNsense System -> Access -> Servers -> RADIUS -> Shared Secret,\n'
      printf 'then run: %s --apply\n' "$0"
      printf '\n'
    } >/dev/tty
    ;;

  check)
    current_db="$(mysql_exec "SELECT secret FROM ${RADIUS_DB_NAME}.nas WHERE nasname = '${nas_ip_sql}';")"
    if [ -z "$current_db" ]; then
      die "no nas row for ${OPNSENSE_NAS_IP}"
    fi
    env_hash="$(secret_sha12 "${RADIUS_SHARED_SECRET:-}")"
    db_hash="$(secret_sha12 "$current_db")"
    log ".env length=${#RADIUS_SHARED_SECRET} sha256=${env_hash}"
    log "nas  length=${#current_db} sha256=${db_hash}"
    if [ "$env_hash" = "$db_hash" ]; then
      log "MATCH"
    else
      die "MISMATCH; run --apply after OPNsense is ready"
    fi
    ;;

  apply)
    NEW_SECRET="$(read_secret)"
    secret_sql="$(sql_escape "$NEW_SECRET")"

    row_count="$(mysql_exec "SELECT COUNT(*) FROM ${RADIUS_DB_NAME}.nas WHERE nasname = '${nas_ip_sql}';")"
    [ "$row_count" = "1" ] || \
      die "expected exactly one nas row for ${OPNSENSE_NAS_IP}, found ${row_count}"

    current_db="$(mysql_exec "SELECT secret FROM ${RADIUS_DB_NAME}.nas WHERE nasname = '${nas_ip_sql}';")"
    current_env="${RADIUS_SHARED_SECRET:-}"

    if [ "$current_env" = "$NEW_SECRET" ] && [ "$current_db" = "$NEW_SECRET" ]; then
      log "secret already applied; no writes needed"
    else
      backup="${ENV_FILE}.bak.$(date +%Y%m%d%H%M%S)"
      cp -a "$ENV_FILE" "$backup"
      chmod 600 "$backup" 2>/dev/null || true
      log "backed up ${ENV_FILE} to ${backup}"
      log "restore with: cp -a ${backup} ${ENV_FILE}"

      restore_on_error() {
        cp -a "$backup" "$ENV_FILE" 2>/dev/null || true
        mysql_exec "UPDATE ${RADIUS_DB_NAME}.nas SET secret = '$(sql_escape "$current_db")' WHERE nasname = '${nas_ip_sql}';" >/dev/null 2>&1 || \
          warn "failed to restore radius.nas; restore the old secret manually"
      }

      set_env_value RADIUS_SHARED_SECRET "$NEW_SECRET"
      if ! mysql_exec "UPDATE ${RADIUS_DB_NAME}.nas SET secret = '${secret_sql}' WHERE nasname = '${nas_ip_sql}';" >/dev/null; then
        restore_on_error
        die "radius.nas update failed; .env restored from ${backup}"
      fi

      new_db="$(mysql_exec "SELECT secret FROM ${RADIUS_DB_NAME}.nas WHERE nasname = '${nas_ip_sql}';")"
      if [ "$new_db" != "$NEW_SECRET" ]; then
        restore_on_error
        die "radius.nas verification failed; .env and nas restored"
      fi
      verify_hashes "$NEW_SECRET" "$new_db"
      log "backup retained at ${backup}; remove it after verification"
    fi

    if [ "$APPLY_RELOAD" -eq 1 ]; then
      log "restarting FreeRADIUS to load the new SQL client secret"
      compose restart freeradius
    else
      log "skipping FreeRADIUS restart (--no-reload)"
    fi
    ;;

  reload)
    current_db="$(mysql_exec "SELECT secret FROM ${RADIUS_DB_NAME}.nas WHERE nasname = '${nas_ip_sql}';")"
    [ -n "$current_db" ] || die "no nas row for ${OPNSENSE_NAS_IP}"
    verify_hashes "${RADIUS_SHARED_SECRET:-}" "$current_db"
    log "restarting FreeRADIUS only; the secret is unchanged"
    compose restart freeradius
    ;;
esac
