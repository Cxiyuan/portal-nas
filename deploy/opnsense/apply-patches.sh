#!/bin/sh
#
# One-click OPNsense patch deployment.
#
# Copy this directory to the firewall (for example /root/opnsense-patch) and run
# as root:
#
#   sh apply-patches.sh              apply every patch, then verify the result
#   sh apply-patches.sh --status     report applied / not applied
#   sh apply-patches.sh --revert     undo every applied patch
#   sh apply-patches.sh --dry-run    render the patches without installing
#   sh apply-patches.sh --check      portal preflight (config.xml owner, PHP)
#   sh apply-patches.sh --no-verify  apply without the portal API probe
#
# The patches are plain `git format-patch` files with a/ b/ prefixes rooted at
# the OPNsense core repository (src/...), which is exactly what the stock
# `opnsense-patch` tool consumes: it applies them with `patch -p2 -d /usr/local`.
# Keeping the same layout means the files can also be submitted upstream or
# applied by hand with the official tool.
#
# The base system ships the historical BSD `patch` (2.0), whose dry-run support
# cannot be trusted, so nothing is patched in place: every patch is rendered on
# a throwaway copy, the copy is validated (php -l, marker count, no .rej), and
# only then installed over the real file. The previous file is kept under
# /root/qa-backup.
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
PATCH_DIR="${HERE}/patches"
BACKUP_DIR=/root/qa-backup
# QA_PREFIX lets the flow be rehearsed on a copy of the tree; the default is
# the real install prefix.
PREFIX=${QA_PREFIX:-/usr/local}
PATCHLEVEL=2
CONFIG_XML=/conf/config.xml
WEB_OWNER=wwwonly
VERIFY_URL=http://127.0.0.1:8000/api/captiveportal/access/status/
VERIFY_SPOOF=192.0.2.77

MODE=apply
DO_VERIFY=1
for ARG in "$@"; do
    case "${ARG}" in
        --status) MODE=status ;;
        --revert) MODE=revert ;;
        --dry-run) MODE=dryrun ;;
        --check) MODE=check ;;
        --no-verify) DO_VERIFY=0 ;;
        -h|--help)
            sed -n '2,25p' "$0"
            exit 0
            ;;
        *)
            echo "unknown argument: ${ARG}" >&2
            exit 2
            ;;
    esac
done

[ "$(id -u)" -eq 0 ] || { echo "must run as root" >&2; exit 1; }
[ -d "$PATCH_DIR" ] || { echo "patch directory missing: $PATCH_DIR" >&2; exit 1; }

STAMP=$(date +%Y%m%d%H%M%S)
SANDBOX=$(mktemp -d /tmp/qa-patch.XXXXXX) || exit 1
trap 'rm -rf "$SANDBOX"' EXIT INT TERM

patch_rel() {
    # path of the patched file relative to the installed prefix
    sed -n 's|^+++ b/src/||p' "$1" | head -n 1
}

patch_marker() {
    grep -m 1 '^+.*QA:' "$1" | sed 's/^+//' | sed 's/^[[:space:]]*//'
}

marker_count() {
    grep -cF "$2" "$1" 2>/dev/null || true
}

render() {
    # render <patch> <reverse:0|1> <outdir>; leaves the result at <outdir>/<rel>
    rel=$(patch_rel "$1")
    out="$3"
    mkdir -p "${out}/$(dirname "${rel}")"
    cp -a "$TARGET" "${out}/${rel}"
    if [ "$2" -eq 1 ]; then
        patch -s -R -p"${PATCHLEVEL}" -d "$out" -i "$1" >/dev/null 2>&1 || return 1
    else
        patch -s -p"${PATCHLEVEL}" -d "$out" -i "$1" >/dev/null 2>&1 || return 1
    fi
    [ ! -f "${out}/${rel}.rej" ] || return 1
    return 0
}

preflight_config_xml() {
    rc=0
    if [ ! -f "$CONFIG_XML" ]; then
        echo "preflight: ${CONFIG_XML} missing" >&2
        return 1
    fi
    set -- $(ls -ln "$CONFIG_XML" | awk '{print $3, $4, $1}')
    owner=$(id -un "$1" 2>/dev/null || echo "$1")
    group=$(id -gn "$2" 2>/dev/null || echo "$2")
    echo "preflight: ${CONFIG_XML} ${owner}:${group} $3"
    if [ "$owner" != "$WEB_OWNER" ]; then
        echo "preflight: WARNING ${CONFIG_XML} is not owned by ${WEB_OWNER}; the captive portal PHP runs as ${WEB_OWNER} and answers HTTP 500 when it cannot read the file" >&2
        echo "preflight: fix with: chown ${WEB_OWNER}:wheel ${CONFIG_XML} && chmod 0640 ${CONFIG_XML}" >&2
        rc=1
    fi
    if id -un "$WEB_OWNER" >/dev/null 2>&1; then
        if su -m "$WEB_OWNER" -c "test -r ${CONFIG_XML}" 2>/dev/null; then
            echo "preflight: ${WEB_OWNER} can read ${CONFIG_XML}"
        else
            echo "preflight: WARNING ${WEB_OWNER} cannot read ${CONFIG_XML}" >&2
            rc=1
        fi
    fi
    return $rc
}

verify_portal() {
    command -v curl >/dev/null 2>&1 || { echo "verify: curl not available, skipped" >&2; return 0; }
    body=$(curl -s -m 10 -H "X-Forwarded-For: ${VERIFY_SPOOF}" "$VERIFY_URL" 2>/dev/null || true)
    if [ -z "$body" ]; then
        echo "verify: portal API did not answer ${VERIFY_URL}" >&2
        return 1
    fi
    case "$body" in
        *"Unexpected error"*)
            echo "verify: portal API returned an error: $body" >&2
            return 1
            ;;
        *"$VERIFY_SPOOF"*)
            echo "verify: portal API echoed the spoofed address ${VERIFY_SPOOF}: $body" >&2
            return 1
            ;;
        *'"ipAddress"'*)
            echo "verify: spoofed ${VERIFY_SPOOF} ignored, portal reports $(echo "$body" | sed -n 's/.*"ipAddress":"\([^"]*\)".*/\1/p')"
            return 0
            ;;
    esac
    echo "verify: unexpected portal answer: $body" >&2
    return 1
}

if [ "$MODE" = check ]; then
    preflight_config_xml
    exit $?
fi

FAILED=0
CHANGED=0

for PATCH_FILE in "$PATCH_DIR"/*.patch; do
    [ -f "$PATCH_FILE" ] || continue
    NAME=$(basename "$PATCH_FILE")
    REL=$(patch_rel "$PATCH_FILE")
    TARGET="${PREFIX}/${REL}"
    MARKER=$(patch_marker "$PATCH_FILE")

    if [ -z "$REL" ] || [ -z "$MARKER" ]; then
        echo "${NAME}: unreadable patch (missing +++ b/src/ path or QA marker)" >&2
        FAILED=1
        continue
    fi
    if [ ! -f "$TARGET" ]; then
        echo "${NAME}: target missing: ${TARGET}" >&2
        FAILED=1
        continue
    fi

    APPLIED=0
    if [ "$(marker_count "$TARGET" "$MARKER")" -gt 0 ]; then
        APPLIED=1
    fi

    if [ "$MODE" = status ]; then
        if [ "$APPLIED" -eq 1 ]; then
            echo "${NAME}: applied"
        else
            echo "${NAME}: not applied"
        fi
        continue
    fi

    if [ "$MODE" = revert ]; then
        if [ "$APPLIED" -eq 0 ]; then
            echo "${NAME}: not applied, nothing to revert"
            continue
        fi
        if ! render "$PATCH_FILE" 1 "$SANDBOX"; then
            echo "${NAME}: cannot render a clean revert (file drifted since the patch?)" >&2
            FAILED=1
            continue
        fi
        if [ "$(marker_count "${SANDBOX}/${REL}" "$MARKER")" -ne 0 ]; then
            echo "${NAME}: revert left the marker in place" >&2
            FAILED=1
            continue
        fi
        if ! php -l "${SANDBOX}/${REL}" >/dev/null 2>&1; then
            echo "${NAME}: php -l failed after revert" >&2
            FAILED=1
            continue
        fi
        mkdir -p "$BACKUP_DIR"
        chmod 700 "$BACKUP_DIR"
        backup="${BACKUP_DIR}/$(basename "$TARGET").revert.${STAMP}"
        cp -a "$TARGET" "$backup"
        cp -a "${SANDBOX}/${REL}" "$TARGET"
        CHANGED=1
        echo "${NAME}: reverted (backup ${backup})"
        continue
    fi

    if [ "$APPLIED" -eq 1 ]; then
        echo "${NAME}: already applied, nothing to do"
        continue
    fi

    if ! render "$PATCH_FILE" 0 "$SANDBOX"; then
        echo "${NAME}: does not apply cleanly (OPNsense version drift?)" >&2
        echo "inspect with: patch -p${PATCHLEVEL} -d <copy> -i ${PATCH_FILE}" >&2
        FAILED=1
        continue
    fi
    if [ "$(marker_count "${SANDBOX}/${REL}" "$MARKER")" -ne 1 ]; then
        echo "${NAME}: rendered file does not contain exactly one marker" >&2
        FAILED=1
        continue
    fi
    if ! php -l "${SANDBOX}/${REL}" >/dev/null 2>&1; then
        echo "${NAME}: php -l failed on the rendered file" >&2
        FAILED=1
        continue
    fi

    if [ "$MODE" = dryrun ]; then
        echo "${NAME}: applies cleanly"
        continue
    fi

    mkdir -p "$BACKUP_DIR"
    chmod 700 "$BACKUP_DIR"
    backup="${BACKUP_DIR}/$(basename "$TARGET").pre-patch.${STAMP}"
    cp -a "$TARGET" "$backup"
    cp -a "${SANDBOX}/${REL}" "$TARGET"
    if [ "$(marker_count "$TARGET" "$MARKER")" -ne 1 ]; then
        echo "${NAME}: install check failed; restoring ${backup}" >&2
        cp -a "$backup" "$TARGET"
        FAILED=1
        continue
    fi
    CHANGED=1
    echo "${NAME}: applied (backup ${backup})"
done

if [ "$MODE" = apply ] && [ "$CHANGED" -eq 1 ]; then
    if command -v pluginctl >/dev/null 2>&1; then
        pluginctl -cq cache_flush >/dev/null 2>&1 || echo "warning: pluginctl cache_flush failed" >&2
    fi
    for refresh in /usr/local/www/csrf/refresh /var/run/lighttpd-refresh; do
        if [ -e "$refresh" ]; then
            touch "$refresh" 2>/dev/null || true
        fi
    done
fi

if [ "$FAILED" -ne 0 ]; then
    echo "result: FAILED" >&2
    exit 1
fi

if [ "$MODE" = apply ]; then
    preflight_config_xml || FAILED=1
    if [ "$DO_VERIFY" -eq 1 ]; then
        verify_portal || FAILED=1
    fi
fi

if [ "$FAILED" -ne 0 ]; then
    echo "result: FAILED" >&2
    exit 1
fi

echo "result: OK"
