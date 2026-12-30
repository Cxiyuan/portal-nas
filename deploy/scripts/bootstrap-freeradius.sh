#!/usr/bin/env bash
# Bootstrap FreeRADIUS for the audit stack.
#
#  1. Detects the raddb directory inside freeradius/freeradius-server:3.2.11
#     and copies it to /root/data/volumes/freeradius/raddb.
#  2. Writes a comment-only clients.conf: NAS clients are managed in the SQL
#     nas table (read_clients = yes), not as static entries.
#  3. Patches mods-available/sql for MariaDB (including read_clients = yes)
#     and enables mods-enabled/sql.
#  4. Removes plaintext user passwords from the SQL post-auth query.
#  5. Adds an unlang block that fills NAS-IP-Address from
#     Packet-Src-IP-Address in the accounting section.
#  6. Enables the SQL session database (Simultaneous-Use) in default and
#     inner-tunnel, and patches the SQL authorize queries so each user gets
#     exactly one effective limit: personal radcheck > strictest valid group
#     (smallest 1-6 across all groups) > default 3.
#     It also bounds simul_count_query/simul_verify_query to radacct rows
#     with a Start/Interim write inside the last 2 hours, so permanently
#     stale open rows cannot lock a user out forever.
#  7. Starts MariaDB if needed, creates radius/audit_ui users and imports
#     both schemas idempotently.
#  8. Widens nas.secret to varchar(128), adds a unique nasname key and
#     upserts the OPNsense NAS row from OPNSENSE_NAS_IP and
#     RADIUS_SHARED_SECRET.
#  9. Generates RADIUS_PROBE_SECRET into .env when missing and upserts the
#     local health-probe NAS row 127.0.0.1 / audit-health.
# 10. Runs `freeradius -XC` against the generated configuration.
#
# Usage: bootstrap-freeradius.sh [--force] [--db-only] [--skip-db]
#   --force    re-extract raddb from the image (old tree is backed up)
#   --db-only  only create users/import schemas (raddb must already exist)
#   --skip-db  only generate/patch configuration; do not touch MariaDB
set -Eeuo pipefail

# shellcheck source=common.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/common.sh"

require_root
load_env

FR_IMAGE="${FREERADIUS_IMAGE:-freeradius/freeradius-server:3.2.11}"
RADDB_HOST="${DATA_ROOT}/volumes/freeradius/raddb"
LOG_HOST="${DATA_ROOT}/volumes/freeradius/log"
RADDB_CONTAINER_PATH="${FREERADIUS_RADDB_CONTAINER_PATH:-/etc/freeradius}"
FORCE=0
DB_ONLY=0
SKIP_DB=0
PROBE_SECRET_GENERATED=0
PROBE_NAS_UPDATED=0

while [ $# -gt 0 ]; do
  case "$1" in
    --force) FORCE=1 ;;
    --db-only) DB_ONLY=1 ;;
    --skip-db) SKIP_DB=1 ;;
    -h|--help)
      awk 'NR == 1 { print; next } /^#/ { print; next } { exit }' "$0"
      exit 0
      ;;
    *) die "unknown argument: $1" ;;
  esac
  shift
done

[ "$DB_ONLY" -eq 1 ] && [ "$SKIP_DB" -eq 1 ] && die "--db-only and --skip-db are mutually exclusive"

: "${MARIADB_ROOT_PASSWORD:?MARIADB_ROOT_PASSWORD is required}"
: "${UI_DB_NAME:?UI_DB_NAME is required}"
: "${UI_DB_USER:?UI_DB_USER is required}"
: "${UI_DB_PASSWORD:?UI_DB_PASSWORD is required}"
: "${RADIUS_DB_NAME:?RADIUS_DB_NAME is required}"
: "${RADIUS_DB_USER:?RADIUS_DB_USER is required}"
: "${RADIUS_DB_PASSWORD:?RADIUS_DB_PASSWORD is required}"
: "${RADIUS_SHARED_SECRET:?RADIUS_SHARED_SECRET is required}"
: "${OPNSENSE_NAS_IP:=10.44.77.254}"

# Local health-probe NAS client (127.0.0.1/audit-health). Generate the secret
# once and write it back to .env; the value is never printed. ops-agent reads
# the same value to run radtest inside the freeradius container.
if [ -z "${RADIUS_PROBE_SECRET:-}" ]; then
  require_cmd openssl
  RADIUS_PROBE_SECRET="$(openssl rand -hex 32)"
  PROBE_SECRET_GENERATED=1
  set_env_value RADIUS_PROBE_SECRET "$RADIUS_PROBE_SECRET"
  log "generated RADIUS_PROBE_SECRET for the local health probe and wrote it to .env"
fi

validate_identifier "$UI_DB_NAME" "UI_DB_NAME"
validate_identifier "$UI_DB_USER" "UI_DB_USER"
validate_identifier "$RADIUS_DB_NAME" "RADIUS_DB_NAME"
validate_identifier "$RADIUS_DB_USER" "RADIUS_DB_USER"
validate_radius_password "$RADIUS_DB_PASSWORD" "RADIUS_DB_PASSWORD"
validate_shared_secret "$RADIUS_SHARED_SECRET"
validate_shared_secret "$RADIUS_PROBE_SECRET" "RADIUS_PROBE_SECRET"
validate_ipv4 "$OPNSENSE_NAS_IP" "OPNSENSE_NAS_IP"

RADDB_SCHEMA="${RADDB_HOST}/mods-config/sql/main/mysql/schema.sql"
SQL_MODULE="${RADDB_HOST}/mods-available/sql"
SQL_QUERIES="${RADDB_HOST}/mods-config/sql/main/mysql/queries.conf"
DEFAULT_SITE="${RADDB_HOST}/sites-available/default"
INNER_TUNNEL_SITE="${RADDB_HOST}/sites-available/inner-tunnel"

detect_raddb_path() {
  docker run --rm --entrypoint /bin/sh "$FR_IMAGE" -c '
    for d in /etc/freeradius /etc/raddb /etc/freeradius/3.0 /usr/local/etc/raddb /opt/freeradius/etc/raddb; do
      if [ -f "$d/radiusd.conf" ]; then
        readlink -f "$d"
        exit 0
      fi
    done
    exit 1
  '
}

extract_raddb() {
  log "inspecting ${FR_IMAGE} for its raddb directory"
  if ! docker image inspect "$FR_IMAGE" >/dev/null 2>&1; then
    log "pulling ${FR_IMAGE}"
    docker pull "$FR_IMAGE" >/dev/null
  fi

  local detected
  detected="$(detect_raddb_path)" || die "could not find radiusd.conf inside ${FR_IMAGE}"
  RADDB_CONTAINER_PATH="$detected"
  set_env_value FREERADIUS_RADDB_CONTAINER_PATH "$RADDB_CONTAINER_PATH"
  log "raddb path inside image: ${RADDB_CONTAINER_PATH}"

  if [ -f "${RADDB_HOST}/radiusd.conf" ] && [ "$FORCE" -ne 1 ]; then
    log "existing raddb found; patching in place (use --force to re-extract)"
    return 0
  fi

  if [ -d "$RADDB_HOST" ] && [ -n "$(ls -A "$RADDB_HOST" 2>/dev/null || true)" ]; then
    local backup
    backup="${RADDB_HOST}.bak.$(date +%Y%m%d%H%M%S)"
    mv "$RADDB_HOST" "$backup"
    log "backed up previous raddb to ${backup}"
  fi
  mkdir -p "$RADDB_HOST"

  local tmp_container
  tmp_container="$(docker create "$FR_IMAGE")"
  # shellcheck disable=SC2064
  trap "docker rm -f ${tmp_container} >/dev/null 2>&1 || true" EXIT
  docker cp "${tmp_container}:${RADDB_CONTAINER_PATH}/." "${RADDB_HOST}/"
  docker rm -f "$tmp_container" >/dev/null
  trap - EXIT
  log "raddb extracted to ${RADDB_HOST}"
}

write_clients_conf() {
  log "writing comment-only clients.conf (NAS clients come from the SQL nas table)"
  umask 077
  cat >"${RADDB_HOST}/clients.conf" <<'EOF'
# Generated by bootstrap-freeradius.sh. Do not edit by hand.
#
# There are no static clients here on purpose. FreeRADIUS reads its clients
# from the SQL `nas` table (mods-available/sql, read_clients = yes); manage
# them in the web console under 认证管理 -> NAS 客户端 and then reload
# FreeRADIUS so the NAS list is refreshed.
EOF
  chmod 600 "${RADDB_HOST}/clients.conf"
}

patch_sql_module() {
  [ -f "$SQL_MODULE" ] || die "missing ${SQL_MODULE}"
  log "patching SQL module for MariaDB"

  sed -i -E 's@^[[:space:]]*dialect[[:space:]]*=[[:space:]]*"(sqlite|mysql)"@\tdialect = "mysql"@' "$SQL_MODULE"
  sed -i -E 's@^[[:space:]]*driver[[:space:]]*=[[:space:]]*"rlm_sql_(null|mysql)"@\tdriver = "rlm_sql_mysql"@' "$SQL_MODULE"
  sed -i -E 's@^[[:space:]]*#?[[:space:]]*server[[:space:]]*=[[:space:]]*"(localhost|mariadb)"@\tserver = "mariadb"@' "$SQL_MODULE"
  sed -i -E 's|^[[:space:]]*#?[[:space:]]*port[[:space:]]*=[[:space:]]*3306|\tport = 3306|' "$SQL_MODULE"
  sed -i -E "s|^[[:space:]]*#?[[:space:]]*login[[:space:]]*=[[:space:]]*\"[^\"]*\"|\tlogin = \"${RADIUS_DB_USER}\"|" "$SQL_MODULE"
  sed -i -E 's|^[[:space:]]*#?[[:space:]]*password[[:space:]]*=[[:space:]]*"[^"]*"|\tpassword = "'"${RADIUS_DB_PASSWORD}"'"|' "$SQL_MODULE"
  sed -i -E "s|^[[:space:]]*radius_db[[:space:]]*=[[:space:]]*\"[^\"]*\"|\tradius_db = \"${RADIUS_DB_NAME}\"|" "$SQL_MODULE"

  # NAS clients live in the SQL nas table. Uncomment/append read_clients = yes
  # (the default 3.2.11 file ships it commented out). When the line is absent
  # entirely, insert it just before the final closing brace of the sql block.
  sed -i -E 's@^[[:space:]]*#?[[:space:]]*read_clients[[:space:]]*=[[:space:]]*.*$@\tread_clients = yes@' "$SQL_MODULE"
  if ! grep -qE '^[[:space:]]*read_clients[[:space:]]*=[[:space:]]*yes' "$SQL_MODULE"; then
    local tmp_read_clients
    tmp_read_clients="$(mktemp "${SQL_MODULE}.XXXXXX")"
    if ! awk '
      { lines[NR] = $0 }
      $0 ~ /^}/ { last = NR }
      END {
        if (!last) exit 3
        for (i = 1; i <= NR; i++) {
          if (i == last) print "\tread_clients = yes"
          print lines[i]
        }
      }
    ' "$SQL_MODULE" >"$tmp_read_clients"; then
      rm -f "$tmp_read_clients"
      die "could not insert read_clients = yes into ${SQL_MODULE}"
    fi
    chmod --reference="$SQL_MODULE" "$tmp_read_clients" 2>/dev/null || chmod 644 "$tmp_read_clients"
    mv -f "$tmp_read_clients" "$SQL_MODULE"
    log "inserted read_clients = yes into the SQL module"
  fi

  # The 3.2.11 image ships the mysql { tls { ... } } block enabled with
  # nonexistent /etc/ssl/certs/my_ca.crt, which makes `freeradius -XC` fail.
  # This stack uses a private Docker network, so disable SQL TLS.
  if grep -qE '^[[:space:]]*mysql[[:space:]]*\{' "$SQL_MODULE"; then
    local tmp_sql
    tmp_sql="$(mktemp "${SQL_MODULE}.XXXXXX")"
    awk '
      $0 ~ /^[[:space:]]*mysql[[:space:]]*\{/ { in_mysql = 1 }
      in_mysql && $0 ~ /^[[:space:]]*tls[[:space:]]*\{/ { in_tls = 1 }
      in_tls {
        print "#" $0
        if ($0 ~ /^[[:space:]]*\}/) { in_tls = 0; in_mysql = 0 }
        next
      }
      { print }
    ' "$SQL_MODULE" >"$tmp_sql"
    chmod --reference="$SQL_MODULE" "$tmp_sql" 2>/dev/null || chmod 644 "$tmp_sql"
    mv -f "$tmp_sql" "$SQL_MODULE"
    log "disabled SQL client TLS (mysql { tls { ... } })"
  fi

  grep -qE '^[[:space:]]*dialect = "mysql"' "$SQL_MODULE" || die "failed to set dialect = mysql"
  grep -qE '^[[:space:]]*driver = "rlm_sql_mysql"' "$SQL_MODULE" || die "failed to set driver = rlm_sql_mysql"
  grep -qE '^[[:space:]]*server = "mariadb"' "$SQL_MODULE" || die "failed to set SQL server"
  grep -qE "^[[:space:]]*login = \"${RADIUS_DB_USER}\"" "$SQL_MODULE" || die "failed to set SQL login"
  grep -qE "^[[:space:]]*radius_db = \"${RADIUS_DB_NAME}\"" "$SQL_MODULE" || die "failed to set radius_db"
  grep -qE '^[[:space:]]*read_clients = yes' "$SQL_MODULE" || die "failed to enable read_clients in the SQL module"

  ln -sfn ../mods-available/sql "${RADDB_HOST}/mods-enabled/sql"
  log "mods-enabled/sql -> ../mods-available/sql"
}

patch_queries_postauth() {
  [ -f "$SQL_QUERIES" ] || die "missing ${SQL_QUERIES}"
  log "redacting plaintext passwords from the SQL post-auth query"
  sed -i "s|'%{%{User-Password}:-%{Chap-Password}}'|'[redacted]'|g" "$SQL_QUERIES"
  if grep -Fq "'%{%{User-Password}:-%{Chap-Password}}'" "$SQL_QUERIES"; then
    die "postauth password redaction failed in ${SQL_QUERIES}"
  fi
}

patch_simultaneous_use_queries() {
  [ -f "$SQL_QUERIES" ] || die "missing ${SQL_QUERIES}"

  local query_marker="# audit-stack: effective Simultaneous-Use (user > strictest group > default 3) v2"
  if grep -Fq "$query_marker" "$SQL_QUERIES"; then
    log "effective Simultaneous-Use query already present"
  else
    log "patching authorize_check_query for effective Simultaneous-Use"
    local tmp
    tmp="$(mktemp "${SQL_QUERIES}.XXXXXX")"
    if ! awk -v q="'" -v marker="$query_marker" '
      BEGIN { replaced = 0; skipping = 0 }
      /^authorize_check_query[[:space:]]*=[[:space:]]*"\\[[:space:]]*$/ {
        print marker
        print "# Personal radcheck value wins, then the strictest valid group"
        print "# value (smallest 1-6 across all groups), then 3. Out-of-range"
        print "# values are ignored so the console and RADIUS agree."
        print "authorize_check_query = \"\\"
        print "\tSELECT id, username, attribute, value, op \\"
        print "\tFROM ${authcheck_table} \\"
        print "\tWHERE username = " q "%{SQL-User-Name}" q " \\"
        print "\t  AND attribute <> " q "Simultaneous-Use" q " \\"
        print "\tUNION ALL \\"
        print "\tSELECT 0 AS id, " q "%{SQL-User-Name}" q " AS username, \\"
        print "\t       " q "Simultaneous-Use" q " AS attribute, \\"
        print "\t       COALESCE( \\"
        print "\t         (SELECT value FROM ${authcheck_table} \\"
        print "\t           WHERE username = " q "%{SQL-User-Name}" q " \\"
        print "\t             AND attribute = " q "Simultaneous-Use" q " \\"
        print "\t             AND value REGEXP " q "^[1-6]$" q " \\"
        print "\t           ORDER BY id ASC LIMIT 1), \\"
        print "\t         (SELECT gc.value \\"
        print "\t            FROM ${usergroup_table} ug \\"
        print "\t            JOIN ${groupcheck_table} gc ON gc.groupname = ug.groupname \\"
        print "\t           WHERE ug.username = " q "%{SQL-User-Name}" q " \\"
        print "\t             AND gc.attribute = " q "Simultaneous-Use" q " \\"
        print "\t             AND gc.value REGEXP " q "^[1-6]$" q " \\"
        print "\t           ORDER BY CAST(gc.value AS UNSIGNED) ASC, gc.id ASC \\"
        print "\t           LIMIT 1), \\"
        print "\t         " q "3" q ") AS value, \\"
        print "\t       " q ":=" q " AS op\""
        skipping = 1
        replaced = 1
        next
      }
      skipping {
        if ($0 ~ /"$/) skipping = 0
        next
      }
      { print }
      END { if (!replaced) exit 3 }
    ' "$SQL_QUERIES" >"$tmp"; then
      rm -f "$tmp"
      die "could not replace authorize_check_query in ${SQL_QUERIES}"
    fi
    chmod --reference="$SQL_QUERIES" "$tmp" 2>/dev/null || chmod 644 "$tmp"
    mv -f "$tmp" "$SQL_QUERIES"
  fi

  local group_marker="# audit-stack: exclude Simultaneous-Use from group checks"
  if grep -Fq "$group_marker" "$SQL_QUERIES"; then
    log "group check Simultaneous-Use exclusion already present"
    return 0
  fi

  log "excluding Simultaneous-Use from authorize_group_check_query"
  local tmp
  tmp="$(mktemp "${SQL_QUERIES}.XXXXXX")"
  if ! awk -v q="'" -v marker="$group_marker" '
    BEGIN { in_group = 0; patched = 0 }
    /^authorize_group_check_query[[:space:]]*=[[:space:]]*"\\[[:space:]]*$/ {
      print marker
      in_group = 1
    }
    in_group && /^[[:space:]]*WHERE groupname = / && !patched {
      print
      print "\t  AND attribute <> " q "Simultaneous-Use" q " \\"
      patched = 1
      next
    }
    in_group && /"$/ { in_group = 0 }
    { print }
    END { if (!patched) exit 3 }
  ' "$SQL_QUERIES" >"$tmp"; then
    rm -f "$tmp"
    die "could not patch authorize_group_check_query in ${SQL_QUERIES}"
  fi
  chmod --reference="$SQL_QUERIES" "$tmp" 2>/dev/null || chmod 644 "$tmp"
  mv -f "$tmp" "$SQL_QUERIES"
}

patch_simul_recency_window() {
  [ -f "$SQL_QUERIES" ] || die "missing ${SQL_QUERIES}"

  local marker="# audit-stack: bound Simultaneous-Use to recent radacct rows"
  if grep -Fq "$marker" "$SQL_QUERIES"; then
    log "Simultaneous-Use recency window already present"
    return 0
  fi

  # FreeRADIUS counts open radacct rows. An OPNsense restart can leave rows
  # open without Accounting-Stop; the collector closes them, but this SQL
  # bound is the last-resort guard. 7200s is far above the 300s
  # Acct-Interim-Interval and the 3600s default Session-Timeout, and an active
  # session keeps getting Interim-Update refreshes.
  log "bounding Simultaneous-Use queries to radacct rows updated within 7200s"
  local tmp
  tmp="$(mktemp "${SQL_QUERIES}.XXXXXX")"
  if ! awk -v marker="$marker" '
    BEGIN { in_simul = 0; patched = 0; marker_printed = 0 }
    /^simul_(count|verify)_query[[:space:]]*=/ {
      if (!marker_printed) {
        print marker
        print "# Ignore open rows with no Start/Interim write for 2h. 7200s covers"
        print "# Acct-Interim-Interval=300 and the 3600s default Session-Timeout."
        marker_printed = 1
      }
      in_simul = 1
      print
      next
    }
    in_simul {
      if ($0 ~ /"[[:space:]]*$/) {
        line = $0
        sub(/"[[:space:]]*$/, "", line)
        print line " \\"
        print "\tAND COALESCE(a.acctupdatetime, a.acctstarttime) > NOW() - INTERVAL 7200 SECOND\""
        in_simul = 0
        patched++
        next
      }
      print
      next
    }
    { print }
    END { if (patched != 2) exit 3 }
  ' "$SQL_QUERIES" >"$tmp"; then
    rm -f "$tmp"
    die "could not add the Simultaneous-Use recency window to ${SQL_QUERIES}"
  fi
  chmod --reference="$SQL_QUERIES" "$tmp" 2>/dev/null || chmod 644 "$tmp"
  mv -f "$tmp" "$SQL_QUERIES"
  log "Simultaneous-Use recency window added to simul_count_query and simul_verify_query"
}

enable_site_session_sql() {
  local site="$1"
  local label="$2"
  local required="${3:-0}"
  if [ ! -f "$site" ]; then
    warn "missing ${site}; SQL session checks not enabled in ${label}"
    return 0
  fi

  local marker="# audit-stack: enable SQL session checks (Simultaneous-Use)"
  if grep -Fq "$marker" "$site"; then
    log "SQL session checks already enabled in ${label}"
    return 0
  fi

  log "enabling SQL session checks in ${label}"
  local tmp
  tmp="$(mktemp "${site}.XXXXXX")"
  if ! awk -v marker="$marker" '
    BEGIN { in_session = 0; inserted = 0 }
    /^session[[:space:]]*\{/ { in_session = 1 }
    in_session && /^[[:space:]]*#?[[:space:]]*sql[[:space:]]*$/ {
      print marker
      print "\tsql"
      inserted = 1
      in_session = 0
      next
    }
    in_session && /^[[:space:]]*\}/ && !inserted {
      print marker
      print "\tsql"
      inserted = 1
      in_session = 0
    }
    { print }
    END { if (!inserted) exit 3 }
  ' "$site" >"$tmp"; then
    rm -f "$tmp"
    if [ "$required" -eq 1 ]; then
      die "could not find the session { section in ${site}"
    fi
    warn "could not find a session block in ${site}; SQL session checks not enabled in ${label}"
    return 0
  fi
  chmod --reference="$site" "$tmp" 2>/dev/null || chmod 640 "$tmp"
  mv -f "$tmp" "$site"
}

patch_accounting_nas_ip() {
  [ -f "$DEFAULT_SITE" ] || die "missing ${DEFAULT_SITE}"
  if grep -q 'audit-stack: fill missing NAS-IP-Address' "$DEFAULT_SITE"; then
    log "accounting NAS-IP-Address unlang block already present"
  else
    log "adding accounting unlang block (NAS-IP-Address from Packet-Src-IP-Address)"
    local tmp
    tmp="$(mktemp "${DEFAULT_SITE}.XXXXXX")"
    if ! awk '
      BEGIN { inserted = 0 }
      {
        print
        if (!inserted && $0 ~ /^accounting[[:space:]]*\{/) {
          print "\t# audit-stack: fill missing NAS-IP-Address from the UDP source"
          print "\tif (!&NAS-IP-Address) {"
          print "\t\tupdate request {"
          print "\t\t\tNAS-IP-Address := \"%{Packet-Src-IP-Address}\""
          print "\t\t}"
          print "\t}"
          inserted = 1
        }
      }
      END { if (!inserted) exit 3 }
    ' "$DEFAULT_SITE" >"$tmp"; then
      rm -f "$tmp"
      die "could not find the accounting { section in ${DEFAULT_SITE}"
    fi
    chmod --reference="$DEFAULT_SITE" "$tmp" 2>/dev/null || chmod 640 "$tmp"
    mv -f "$tmp" "$DEFAULT_SITE"
  fi

  if [ ! -e "${RADDB_HOST}/sites-enabled/default" ] && [ ! -L "${RADDB_HOST}/sites-enabled/default" ]; then
    ln -s ../sites-available/default "${RADDB_HOST}/sites-enabled/default"
  fi
}

patch_configuration() {
  write_clients_conf
  patch_sql_module
  patch_queries_postauth
  patch_simultaneous_use_queries
  patch_simul_recency_window
  enable_site_session_sql "$DEFAULT_SITE" "default" 1
  enable_site_session_sql "$INNER_TUNNEL_SITE" "inner-tunnel" 0
  patch_accounting_nas_ip
  chown -R 101:101 "$RADDB_HOST" "$LOG_HOST"
  mkdir -p "${LOG_HOST}/radacct"
  chown -R 101:101 "$LOG_HOST"
  chmod 750 "$RADDB_HOST" "$LOG_HOST"
  log "configuration patched; raddb owned by freerad (101:101)"
}

init_database() {
  local ui_pw radius_pw
  ui_pw="$(sql_escape "$UI_DB_PASSWORD")"
  radius_pw="$(sql_escape "$RADIUS_DB_PASSWORD")"

  log "starting MariaDB and waiting for it to become healthy"
  compose up -d mariadb
  wait_for_healthy mariadb 180

  log "creating databases/users and granting privileges"
  compose exec -T mariadb sh -c 'exec mysql -uroot -p"$MARIADB_ROOT_PASSWORD"' <<SQL
CREATE DATABASE IF NOT EXISTS \`${UI_DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE DATABASE IF NOT EXISTS \`${RADIUS_DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER IF NOT EXISTS '${UI_DB_USER}'@'%' IDENTIFIED BY '${ui_pw}';
ALTER USER '${UI_DB_USER}'@'%' IDENTIFIED BY '${ui_pw}';
GRANT ALL PRIVILEGES ON \`${UI_DB_NAME}\`.* TO '${UI_DB_USER}'@'%';
GRANT ALL PRIVILEGES ON \`${RADIUS_DB_NAME}\`.* TO '${UI_DB_USER}'@'%';
CREATE USER IF NOT EXISTS '${RADIUS_DB_USER}'@'%' IDENTIFIED BY '${radius_pw}';
ALTER USER '${RADIUS_DB_USER}'@'%' IDENTIFIED BY '${radius_pw}';
GRANT ALL PRIVILEGES ON \`${RADIUS_DB_NAME}\`.* TO '${RADIUS_DB_USER}'@'%';
FLUSH PRIVILEGES;
SQL

  [ -f "$RADDB_SCHEMA" ] || die "FreeRADIUS MySQL schema not found at ${RADDB_SCHEMA} (run without --db-only first)"
  log "importing FreeRADIUS schema (idempotent)"
  compose exec -T mariadb sh -c 'exec mysql -uroot -p"$MARIADB_ROOT_PASSWORD" "$RADIUS_DB_NAME"' <"$RADDB_SCHEMA"

  # The FreeRADIUS schema still ships nas.secret as varchar(60), too short for
  # the 64-char hex shared secret. The nasname index is non-unique there, so
  # add a unique key idempotently (checked via information_schema).
  log "widening nas.secret and ensuring a unique nasname key"
  compose exec -T mariadb sh -c 'exec mysql -uroot -p"$MARIADB_ROOT_PASSWORD" "$RADIUS_DB_NAME"' <<'SQL'
ALTER TABLE nas MODIFY secret varchar(128) NOT NULL DEFAULT 'secret';
SET @has_nasname_unique := (
  SELECT COUNT(*)
    FROM information_schema.statistics
   WHERE table_schema = DATABASE()
     AND table_name = 'nas'
     AND index_name = 'nasname_unique'
);
SET @add_nasname_unique := IF(
  @has_nasname_unique = 0,
  'ALTER TABLE nas ADD UNIQUE KEY nasname_unique (nasname)',
  'SELECT 1'
);
PREPARE add_nasname_unique FROM @add_nasname_unique;
EXECUTE add_nasname_unique;
DEALLOCATE PREPARE add_nasname_unique;
SQL

  local nas_ip_sql secret_sql probe_secret_sql
  nas_ip_sql="$(sql_escape "$OPNSENSE_NAS_IP")"
  secret_sql="$(sql_escape "$RADIUS_SHARED_SECRET")"
  probe_secret_sql="$(sql_escape "$RADIUS_PROBE_SECRET")"

  # OPNsense is now a SQL client. Delete-then-insert keeps reruns idempotent
  # even if the row was edited in the console.
  log "upserting OPNsense NAS row into ${RADIUS_DB_NAME}.nas"
  compose exec -T mariadb sh -c 'exec mysql -uroot -p"$MARIADB_ROOT_PASSWORD" "$RADIUS_DB_NAME"' <<SQL
DELETE FROM nas WHERE nasname = '${nas_ip_sql}';
INSERT INTO nas (nasname, shortname, type, secret, description)
VALUES ('${nas_ip_sql}', 'opnsense', 'other', '${secret_sql}', 'OPNsense captive portal');
SQL

  # Local probe client used by ops-agent GET /health/radius. It is a real
  # client row (the probe is sent from inside the freeradius container), so it
  # must stay in the nas table; it is not a NAS and the OPNsense row above is
  # never touched.
  log "upserting local health-probe NAS row (127.0.0.1/audit-health)"
  compose exec -T mariadb sh -c 'exec mysql -uroot -p"$MARIADB_ROOT_PASSWORD" "$RADIUS_DB_NAME"' <<SQL
DELETE FROM nas WHERE nasname = '127.0.0.1';
INSERT INTO nas (nasname, shortname, type, secret, description)
VALUES ('127.0.0.1', 'audit-health', 'other', '${probe_secret_sql}', 'audit health probe (localhost)');
DELETE FROM radcheck WHERE username = '__audit_health_probe__';
INSERT INTO radcheck (username, attribute, op, value)
VALUES ('__audit_health_probe__', 'Cleartext-Password', ':=', 'probe-disabled-password');
SQL
  PROBE_NAS_UPDATED=1

  if [ -f "${STACK_ROOT}/contracts/mariadb-ui-schema.sql" ]; then
    log "importing audit_ui schema (idempotent)"
    compose exec -T mariadb sh -c 'exec mysql -uroot -p"$MARIADB_ROOT_PASSWORD"' <"${STACK_ROOT}/contracts/mariadb-ui-schema.sql"
  else
    warn "contracts/mariadb-ui-schema.sql not found; UI schema not imported"
  fi

  # session-collector reads audit_ui.assets for device labels with the same
  # radius credentials it uses for radacct.
  log "granting collector read access to ${UI_DB_NAME}.assets"
  compose exec -T mariadb sh -c 'exec mysql -uroot -p"$MARIADB_ROOT_PASSWORD"' <<SQL
GRANT SELECT ON \`${UI_DB_NAME}\`.\`assets\` TO '${RADIUS_DB_USER}'@'%';
FLUSH PRIVILEGES;
SQL
}

run_config_check() {
  local logfile network
  logfile="$(mktemp)"
  network="${COMPOSE_PROJECT_NAME}_core"
  log "running freeradius -XC against the generated configuration"
  if ! timeout 90 docker run --rm \
      --network "$network" \
      -e "TZ=${TZ:-Asia/Shanghai}" \
      -v "${RADDB_HOST}:${RADDB_CONTAINER_PATH}:z" \
      --entrypoint freeradius \
      "$FR_IMAGE" -XC >"$logfile" 2>&1; then
    tail -n 80 "$logfile" >&2 || true
    rm -f "$logfile"
    die "FreeRADIUS configuration check failed"
  fi
  rm -f "$logfile"
  log "FreeRADIUS configuration check passed"
}

if [ "$DB_ONLY" -eq 0 ]; then
  extract_raddb
  patch_configuration
fi

if [ "$SKIP_DB" -eq 0 ]; then
  init_database
  if [ "$DB_ONLY" -eq 0 ]; then
    run_config_check
  fi
fi

log "FreeRADIUS bootstrap complete"
log "  raddb mount target: ${RADDB_CONTAINER_PATH}"
log "  raddb on host     : ${RADDB_HOST}"
log "  NAS (SQL nas)     : ${OPNSENSE_NAS_IP}"
log "  NAS (probe)       : 127.0.0.1/audit-health (local health probe)"
if [ "$PROBE_NAS_UPDATED" -eq 1 ]; then
  if [ "$PROBE_SECRET_GENERATED" -eq 1 ]; then
    log "NOTE: generated a new RADIUS_PROBE_SECRET and wrote the 127.0.0.1/audit-health NAS row."
  else
    log "NOTE: refreshed the 127.0.0.1/audit-health NAS row."
  fi
  log "NOTE: FreeRADIUS loads the nas table at startup; restart it to pick up the probe client"
  log "      (this script does not restart anything): docker compose -f ${COMPOSE_FILE} --env-file ${ENV_FILE} restart freeradius"
elif [ "$SKIP_DB" -eq 1 ] && [ "$PROBE_SECRET_GENERATED" -eq 1 ]; then
  warn "wrote a new RADIUS_PROBE_SECRET to .env but --skip-db did not create the 127.0.0.1 nas row; rerun without --skip-db"
fi
