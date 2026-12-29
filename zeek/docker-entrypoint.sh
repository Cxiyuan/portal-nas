#!/bin/sh
# Entrypoint for the bare-mode Zeek + ClickHouse writer container.
#
# Required:
#   ZEEK_IFACE            capture interface (host network / SPAN mirror)
# Optional:
#   ZEEK_CAPTURE_FILTER   BPF filter passed as -f
#   ZEEK_LOCAL_SCRIPT     site script (default: the installed site/local.zeek)
#
# Bare mode (-b) means Zeek only loads the essential base scripts plus the
# script passed on the command line. site/local.zeek explicitly @loads the
# protocols it needs and activates the ClickHouseWriter plugin with
# @load-plugin. No Zeek log files are written by this sensor.

set -eu

if [ -z "${ZEEK_IFACE:-}" ]; then
    echo "error: ZEEK_IFACE is required (example: ZEEK_IFACE=eth1)" >&2
    exit 64
fi

LOCAL_SCRIPT="${ZEEK_LOCAL_SCRIPT:-/usr/local/zeek/share/zeek/site/local.zeek}"

if [ ! -f "$LOCAL_SCRIPT" ]; then
    echo "error: site script not found: $LOCAL_SCRIPT" >&2
    exit 66
fi

set -- -C -b -i "$ZEEK_IFACE"

if [ -n "${ZEEK_CAPTURE_FILTER:-}" ]; then
    set -- "$@" -f "$ZEEK_CAPTURE_FILTER"
fi

set -- "$@" "$LOCAL_SCRIPT"

exec zeek "$@"
