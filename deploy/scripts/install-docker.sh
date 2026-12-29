#!/usr/bin/env bash
# Install/pin Docker CE 26.1.4 and the Compose v2 plugin 2.27.1 on CentOS 7.9.
#
# CentOS 7 is EOL. If the Docker yum repository is unavailable, this script
# falls back to the exact RPMs published by Docker for el7.
set -euo pipefail

DOCKER_VERSION="${DOCKER_VERSION:-26.1.4}"
COMPOSE_VERSION="${COMPOSE_VERSION:-2.27.1}"
CONTAINERD_VERSION="${CONTAINERD_VERSION:-1.6.33-3.1.el7}"
BUILDX_VERSION="${BUILDX_VERSION:-0.14.1-1.el7}"
RPM_BASE="https://download.docker.com/linux/centos/7/x86_64/stable/Packages"

log() { printf '[install-docker] %s\n' "$*" >&2; }
die() { printf '[install-docker] ERROR: %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "run as root"

if [ -r /etc/os-release ]; then
  . /etc/os-release
  if [ "${ID:-}" != "centos" ] || [ "${VERSION_ID:-}" != "7" ]; then
    log "WARN: expected CentOS 7, found ${PRETTY_NAME:-unknown}; continuing"
  fi
else
  log "WARN: /etc/os-release missing; continuing"
fi

case "$(uname -r)" in
  3.10.0-*) ;;
  *) log "WARN: kernel $(uname -r); Docker CE 26 is supported on CentOS 7's 3.10.0-1160+ kernel" ;;
esac

if command -v docker >/dev/null 2>&1 && \
   docker --version 2>/dev/null | grep -q "Docker version ${DOCKER_VERSION}," && \
   docker compose version 2>/dev/null | grep -q "version v${COMPOSE_VERSION}\b"; then
  log "Docker ${DOCKER_VERSION} and Compose ${COMPOSE_VERSION} already installed"
else
  log "installing pinned Docker CE ${DOCKER_VERSION} and compose plugin ${COMPOSE_VERSION}"
  yum install -y yum-utils device-mapper-persistent-data lvm2 curl >/dev/null
  if [ ! -f /etc/yum.repos.d/docker-ce.repo ]; then
    yum-config-manager --add-repo https://download.docker.com/linux/centos/docker-ce.repo >/dev/null
  fi

  if ! yum install -y \
      "docker-ce-${DOCKER_VERSION}-1.el7" \
      "docker-ce-cli-${DOCKER_VERSION}-1.el7" \
      "containerd.io-${CONTAINERD_VERSION}" \
      "docker-buildx-plugin-${BUILDX_VERSION}" \
      "docker-compose-plugin-${COMPOSE_VERSION}-1.el7"; then
    log "repo install failed; falling back to direct el7 RPMs"
    yum install -y \
      "${RPM_BASE}/containerd.io-${CONTAINERD_VERSION}.x86_64.rpm" \
      "${RPM_BASE}/docker-ce-cli-${DOCKER_VERSION}-1.el7.x86_64.rpm" \
      "${RPM_BASE}/docker-ce-${DOCKER_VERSION}-1.el7.x86_64.rpm" \
      "${RPM_BASE}/docker-buildx-plugin-${BUILDX_VERSION}.x86_64.rpm" \
      "${RPM_BASE}/docker-compose-plugin-${COMPOSE_VERSION}-1.el7.x86_64.rpm" || \
      die "package installation failed; check CentOS 7 vault repos / container-selinux and network access"
  fi
fi

install -d -m 755 /etc/docker
if [ ! -f /etc/docker/daemon.json ]; then
  log "writing /etc/docker/daemon.json (selinux + json-file log rotation)"
  cat >/etc/docker/daemon.json <<'JSON'
{
  "selinux-enabled": true,
  "live-restore": true,
  "userland-proxy": true,
  "log-driver": "json-file",
  "log-opts": {
    "max-size": "10m",
    "max-file": "3"
  }
}
JSON
else
  log "WARN: /etc/docker/daemon.json already exists; leaving it untouched"
  if ! grep -q '"selinux-enabled"[[:space:]]*:[[:space:]]*true' /etc/docker/daemon.json; then
    log "WARN: SELinux does not appear enabled in daemon.json; :Z/:z bind mounts may fail"
  fi
fi

systemctl enable docker >/dev/null
systemctl restart docker
systemctl is-active --quiet docker || die "docker.service did not start"

log "docker: $(docker --version)"
log "compose: $(docker compose version)"
if command -v getenforce >/dev/null 2>&1; then
  log "SELinux: $(getenforce)"
fi
if command -v firewall-cmd >/dev/null 2>&1 && firewall-cmd --state >/dev/null 2>&1; then
  log "firewalld: active (RADIUS source restriction is installed by install-firewall-unit.sh)"
fi

cat >&2 <<'EOF'
[install-docker] done.
Next:
  cp .env.example .env      # fill secrets and ZEEK_INTERFACE
  ./scripts/init-data.sh
  ./scripts/deploy.sh
EOF
