#!/usr/bin/env bash
# Restrict published RADIUS ports to the OPNsense NAS and open the UI port
# in firewalld (source-restricted). Idempotent; safe to re-run.
#
# Two layers are needed:
#  - DOCKER-USER: filters DNATed/forwarded traffic to the published UDP ports.
#  - firewalld rich rules: filters host-local traffic when docker-proxy
#    accepts the UDP socket (userland-proxy=true).
set -euo pipefail

# shellcheck source=common.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/common.sh"

if [ -f "$ENV_FILE" ]; then
  load_env
fi

require_root

NAS_IP="${OPNSENSE_NAS_IP:-10.44.77.254}"
WEB_ALLOW_CIDR="${WEB_ALLOW_CIDR:-10.44.77.0/24}"
OPEN_WEB_FIREWALL="${OPEN_WEB_FIREWALL:-1}"
WEB_PORT="${WEB_PORT:-80}"
CHAIN="AUDIT_RADIUS"

require_cmd iptables
validate_ipv4 "$NAS_IP" "OPNSENSE_NAS_IP"

log "waiting for the Docker DOCKER-USER chain"
for _ in $(seq 1 60); do
  if iptables -w -n -L DOCKER-USER >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
iptables -w -n -L DOCKER-USER >/dev/null 2>&1 || die "DOCKER-USER chain not found; is Docker running?"

# Rebuild the chain and put its jump first so the policy is deterministic.
iptables -w -N "$CHAIN" 2>/dev/null || true
iptables -w -F "$CHAIN"
iptables -w -A "$CHAIN" -m comment --comment "audit: allow OPNsense RADIUS" \
  -s "${NAS_IP}/32" -p udp -m multiport --dports 1812,1813 -j RETURN
iptables -w -A "$CHAIN" -m comment --comment "audit: drop other RADIUS" \
  -p udp -m multiport --dports 1812,1813 -j DROP
while iptables -w -D DOCKER-USER -j "$CHAIN" 2>/dev/null; do
  :
done
iptables -w -I DOCKER-USER 1 -j "$CHAIN"
log "DOCKER-USER: UDP 1812/1813 allowed only from ${NAS_IP}"

add_rich_rule() {
  local rule="$1"
  if ! firewall-cmd --permanent --query-rich-rule="$rule" >/dev/null 2>&1; then
    firewall-cmd --permanent --add-rich-rule="$rule" >/dev/null || warn "failed to add permanent firewalld rule: $rule"
  fi
  if ! firewall-cmd --query-rich-rule="$rule" >/dev/null 2>&1; then
    firewall-cmd --add-rich-rule="$rule" >/dev/null || warn "failed to add runtime firewalld rule: $rule"
  fi
}

if command -v firewall-cmd >/dev/null 2>&1 && firewall-cmd --state >/dev/null 2>&1; then
  add_rich_rule "rule family=\"ipv4\" source address=\"${NAS_IP}/32\" port port=\"1812\" protocol=\"udp\" accept"
  add_rich_rule "rule family=\"ipv4\" source address=\"${NAS_IP}/32\" port port=\"1813\" protocol=\"udp\" accept"
  log "firewalld: RADIUS accepted from ${NAS_IP}"

  if [ "$OPEN_WEB_FIREWALL" = "1" ]; then
    add_rich_rule "rule family=\"ipv4\" source address=\"${WEB_ALLOW_CIDR}\" port port=\"${WEB_PORT}\" protocol=\"tcp\" accept"
    log "firewalld: web UI ${WEB_PORT}/tcp accepted from ${WEB_ALLOW_CIDR}"
  fi
  # Remove the legacy 3000 rule when the UI moved to another host port.
  if [ "$WEB_PORT" != "3000" ]; then
    legacy_rule="rule family=\"ipv4\" source address=\"${WEB_ALLOW_CIDR}\" port port=\"3000\" protocol=\"tcp\" accept"
    firewall-cmd --permanent --remove-rich-rule="$legacy_rule" >/dev/null 2>&1 || true
    firewall-cmd --remove-rich-rule="$legacy_rule" >/dev/null 2>&1 || true
    log "firewalld: removed legacy web UI 3000/tcp rule (if present)"
  fi
else
  log "firewalld is not active; skipped rich rules"
fi

log "firewall rules applied"
