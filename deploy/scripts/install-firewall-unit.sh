#!/usr/bin/env bash
# Install the persistent systemd hook that applies the RADIUS DOCKER-USER
# rules after Docker (and firewalld) start, and on Docker restarts.
set -euo pipefail

# shellcheck source=common.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/common.sh"

require_root
require_cmd systemctl
[ -d /run/systemd/system ] || die "systemd is not running"
[ -x "${SCRIPT_DIR}/firewall-docker-user.sh" ] || die "firewall-docker-user.sh is not executable"
[ -f "${DEPLOY_DIR}/systemd/audit-radius-firewall.service" ] || die "unit template missing"

UNIT_NAME="audit-radius-firewall.service"
UNIT_PATH="/etc/systemd/system/${UNIT_NAME}"
TMP="$(mktemp)"
sed "s|@FIREWALL_SCRIPT@|${SCRIPT_DIR}/firewall-docker-user.sh|g" \
  "${DEPLOY_DIR}/systemd/audit-radius-firewall.service" >"$TMP"
install -m 0644 "$TMP" "$UNIT_PATH"
rm -f "$TMP"

systemctl daemon-reload
systemctl enable "$UNIT_NAME" >/dev/null
systemctl restart "$UNIT_NAME"
if ! systemctl is-active --quiet "$UNIT_NAME"; then
  systemctl --no-pager --full status "$UNIT_NAME" >&2 || true
  die "${UNIT_NAME} is not active"
fi
log "${UNIT_NAME} installed and active"
