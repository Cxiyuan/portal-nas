#!/bin/bash
# MariaDB first-boot init script (sourced by the mariadb image entrypoint).
# Mounted as 20-databases-users.sh so it runs after 10-ui-schema.sql.
#
# The image already created MARIADB_DATABASE and MARIADB_USER from the
# environment. This script adds the RADIUS database/user, grants the UI user
# access to both schemas, and gives the collector's radius user read access to
# audit_ui.assets. bootstrap-freeradius.sh repeats these steps idempotently
# for existing volumes.
set -eo pipefail

if ! command -v docker_process_sql >/dev/null 2>&1; then
  # Fallback when this file is executed rather than sourced.
  docker_process_sql() {
    mariadb --protocol=socket -uroot -hlocalhost -p"${MARIADB_ROOT_PASSWORD:?}" "$@"
  }
fi

: "${UI_DB_NAME:?UI_DB_NAME is required}"
: "${UI_DB_USER:?UI_DB_USER is required}"
: "${UI_DB_PASSWORD:?UI_DB_PASSWORD is required}"
: "${RADIUS_DB_NAME:?RADIUS_DB_NAME is required}"
: "${RADIUS_DB_USER:?RADIUS_DB_USER is required}"
: "${RADIUS_DB_PASSWORD:?RADIUS_DB_PASSWORD is required}"

for value in "$UI_DB_NAME" "$UI_DB_USER" "$RADIUS_DB_NAME" "$RADIUS_DB_USER"; do
  case "$value" in
    *[!A-Za-z0-9_]*) echo "invalid database identifier: $value" >&2; exit 1 ;;
  esac
done

sql_escape() {
  printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e "s/'/''/g"
}

ui_pw="$(sql_escape "$UI_DB_PASSWORD")"
radius_pw="$(sql_escape "$RADIUS_DB_PASSWORD")"

docker_process_sql <<SQL
CREATE DATABASE IF NOT EXISTS \`${UI_DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE DATABASE IF NOT EXISTS \`${RADIUS_DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER IF NOT EXISTS '${UI_DB_USER}'@'%' IDENTIFIED BY '${ui_pw}';
ALTER USER '${UI_DB_USER}'@'%' IDENTIFIED BY '${ui_pw}';
GRANT ALL PRIVILEGES ON \`${UI_DB_NAME}\`.* TO '${UI_DB_USER}'@'%';
GRANT ALL PRIVILEGES ON \`${RADIUS_DB_NAME}\`.* TO '${UI_DB_USER}'@'%';
CREATE USER IF NOT EXISTS '${RADIUS_DB_USER}'@'%' IDENTIFIED BY '${radius_pw}';
ALTER USER '${RADIUS_DB_USER}'@'%' IDENTIFIED BY '${radius_pw}';
GRANT ALL PRIVILEGES ON \`${RADIUS_DB_NAME}\`.* TO '${RADIUS_DB_USER}'@'%';
GRANT SELECT ON \`${UI_DB_NAME}\`.\`assets\` TO '${RADIUS_DB_USER}'@'%';
FLUSH PRIVILEGES;
SQL

echo "audit-stack: radius and audit_ui users/databases ready"
