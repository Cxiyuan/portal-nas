"""Audit stack ops-agent (internal only).

Token-protected, allowlisted configuration generator. It never runs a shell
and only restarts the fixed compose services "zeek", "session-collector" and
"freeradius" through the Docker API.

Endpoints:
  GET  /health
  GET  /health/radius
  POST /apply/zeek
  POST /apply/collector
  POST /apply/clickhouse-ttl
  POST /apply/freeradius

Settings are read from audit_ui.settings and can be overridden per request
with {"settings": {...}} (validated, allowlisted keys only).
"""

from __future__ import annotations

import hmac
import json
import logging
import os
import re
import shlex
import subprocess
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlparse

import docker
import pymysql
import requests
from flask import Flask, jsonify, request
from pymysql.cursors import DictCursor

APP_NAME = "ops-agent"
APP_VERSION = "1.0.0"

TOKEN = os.environ.get("OPS_AGENT_TOKEN", "").strip()

DB_HOST = os.environ.get("MARIADB_HOST", "mariadb").strip()
try:
    DB_PORT = int(os.environ.get("MARIADB_PORT", "3306"))
except ValueError:
    DB_PORT = 3306
DB_NAME = os.environ.get("MARIADB_DATABASE", "audit_ui").strip()
DB_USER = os.environ.get("MARIADB_USER", "audit_ui").strip()
DB_PASSWORD = os.environ.get("MARIADB_PASSWORD", "")
RADIUS_DB_NAME = os.environ.get("RADIUS_DB_NAME", "radius").strip() or "radius"

CH_URL = os.environ.get("CLICKHOUSE_URL", "http://clickhouse:8123").rstrip("/")
CH_USER = os.environ.get("CLICKHOUSE_USER", "default").strip() or "default"
CH_PASSWORD = os.environ.get("CLICKHOUSE_PASSWORD", "")
CH_DB = os.environ.get("CH_DB", "audit").strip() or "audit"

RUNTIME_DIR = Path(os.environ.get("RUNTIME_DIR", "/root/data/stack/runtime"))
HOST_NET_DIR = Path(os.environ.get("HOST_NET_DIR", "/host/sys/class/net"))
ZEEK_RUNTIME_DIR = RUNTIME_DIR / "zeek"
COLLECTOR_RUNTIME_DIR = RUNTIME_DIR / "collector"

COMPOSE_PROJECT_NAME = os.environ.get("COMPOSE_PROJECT_NAME", "audit").strip()
ZEEK_CH_HOST = os.environ.get("ZEEK_CH_HOST", "172.30.240.10").strip()
ZEEK_CH_PORT = os.environ.get("ZEEK_CH_PORT", "8123").strip()
OPNSENSE_ZONE_ID = os.environ.get("OPNSENSE_ZONE_ID", "0").strip()

# RADIUS health dimension (/health/radius). The probe client is the SQL nas
# row 127.0.0.1 / audit-health written by bootstrap-freeradius.sh.
RADIUS_PROBE_SECRET = os.environ.get("RADIUS_PROBE_SECRET", "").strip()
RADIUS_LOG_FILE = Path(
    os.environ.get("RADIUS_LOG_FILE", "/host/freeradius-log/radius.log")
)
try:
    RADIUS_INVALID_WINDOW_SECONDS = int(
        os.environ.get("RADIUS_INVALID_WINDOW_SECONDS", "900")
    )
except ValueError:
    RADIUS_INVALID_WINDOW_SECONDS = 900
RADIUS_INVALID_WINDOW_SECONDS = max(60, min(RADIUS_INVALID_WINDOW_SECONDS, 86400))
RADIUS_PROBE_USERNAME = "__audit_health_probe__"
RADIUS_PROBE_PASSWORD = "invalid-password"
RADIUS_PROBE_TIMEOUT_SECONDS = 5
RADIUS_PROBE_CACHE_SECONDS = 10.0
RADIUS_LOG_TAIL_LINES = 5000
# Hard safety cap for pathological logs without newlines; the reader stops as
# soon as it has collected RADIUS_LOG_TAIL_LINES lines.
RADIUS_LOG_TAIL_BYTES = 32 * 1024 * 1024
# radius.log timestamps are local time of the freeradius container
# (TZ=Asia/Shanghai). Asia/Shanghai has no DST, so a fixed offset avoids a
# dependency on tzdata inside the slim image.
RADIUS_LOG_TZ = timezone(timedelta(hours=8))
RADIUS_INVALID_RE = re.compile(
    r"^(?P<ts>\w{3} \w{3} +\d{1,2} \d{2}:\d{2}:\d{2} \d{4}) : "
    r".*invalid Message-Authenticator",
    re.IGNORECASE,
)

DEFAULT_SETTINGS = {
    "zeek.interface": os.environ.get("ZEEK_INTERFACE", "").strip(),
    "zeek.bpfFilter": os.environ.get("ZEEK_BPF_FILTER", "").strip(),
    "zeek.enabledLogs": os.environ.get("ZEEK_ENABLED_LOGS", "conn,dns,ssl,http,quic").strip(),
    "clickhouse.retentionDays": os.environ.get("CH_RETENTION_DAYS", "180").strip(),
    "collector.pollSeconds": os.environ.get("COLLECTOR_POLL_SECONDS", "10").strip(),
    "opnsense.baseUrl": os.environ.get("OPNSENSE_URL", "").strip(),
    "opnsense.apiKey": os.environ.get("OPNSENSE_API_KEY", "").strip(),
    "opnsense.apiSecret": os.environ.get("OPNSENSE_API_SECRET", "").strip(),
    "radius.defaultSessionTimeout": "0",
    "radius.defaultIdleTimeout": "0",
    "radius.interimInterval": "0",
}
ALLOWED_SETTINGS = frozenset(DEFAULT_SETTINGS)
SECRET_SETTINGS = frozenset({"opnsense.apiKey", "opnsense.apiSecret"})

LOG_NAMES = ("conn", "dns", "ssl", "http", "quic")
IFACE_RE = re.compile(r"^[A-Za-z0-9_.:@-]{1,32}$")
BPF_FORBIDDEN = set("\r\n\x00;$`\"'\\#")
SERVICE_ALLOWLIST = frozenset({"zeek", "session-collector", "freeradius"})
ZEEK_TTL_TABLES = (
    "audit.zeek_conn",
    "audit.zeek_dns",
    "audit.zeek_ssl",
    "audit.zeek_http",
    "audit.zeek_quic",
)

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s: %(message)s",
)
log = logging.getLogger(APP_NAME)


class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message


def _error_response(status: int, code: str, message: str):
    return jsonify({"ok": False, "error": {"code": code, "message": message}}), status


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _string(
    value,
    key: str,
    *,
    max_length: int,
    allow_empty: bool = True,
    pattern: re.Pattern[str] | None = None,
    forbidden: set[str] | None = None,
) -> str:
    if not isinstance(value, str):
        raise ApiError(400, "invalid_setting", f"{key} must be a string")
    value = value.strip()
    if "\r" in value or "\n" in value or "\x00" in value:
        raise ApiError(400, "invalid_setting", f"{key} contains control characters")
    if len(value) > max_length:
        raise ApiError(400, "invalid_setting", f"{key} is longer than {max_length} characters")
    if not allow_empty and not value:
        raise ApiError(400, "invalid_setting", f"{key} must not be empty")
    if forbidden and any(ch in value for ch in forbidden):
        raise ApiError(400, "invalid_setting", f"{key} contains a forbidden character")
    if pattern is not None and value and pattern.fullmatch(value) is None:
        raise ApiError(400, "invalid_setting", f"{key} has an invalid format")
    return value


def _integer(value, key: str, low: int, high: int) -> int:
    if isinstance(value, bool):
        raise ApiError(400, "invalid_setting", f"{key} must be an integer")
    try:
        number = int(str(value).strip())
    except (TypeError, ValueError) as exc:
        raise ApiError(400, "invalid_setting", f"{key} must be an integer") from exc
    if number < low or number > high:
        raise ApiError(400, "invalid_setting", f"{key} must be between {low} and {high}")
    return number


def _url(value, key: str) -> str:
    text = _string(value, key, max_length=255)
    if not text:
        return ""
    parsed = urlparse(text)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ApiError(400, "invalid_setting", f"{key} must be an http(s) URL")
    return text


def _enabled_logs(value, key: str) -> str:
    text = _string(value, key, max_length=128)
    names = [part.strip().lower() for part in text.split(",") if part.strip()]
    if not names:
        raise ApiError(400, "invalid_setting", f"{key} must contain at least one log type")
    unknown = sorted(set(names) - set(LOG_NAMES))
    if unknown:
        raise ApiError(400, "invalid_setting", f"{key} has unknown log types: {', '.join(unknown)}")
    return ",".join(dict.fromkeys(names))


def validate_setting(key: str, value):
    if key not in ALLOWED_SETTINGS:
        raise ApiError(400, "unknown_setting", f"setting is not allowlisted: {key}")
    if key == "zeek.interface":
        return _string(value, key, max_length=32, pattern=IFACE_RE)
    if key == "zeek.bpfFilter":
        return _string(value, key, max_length=512, forbidden=BPF_FORBIDDEN)
    if key == "zeek.enabledLogs":
        return _enabled_logs(value, key)
    if key == "clickhouse.retentionDays":
        return _integer(value, key, 1, 3650)
    if key == "collector.pollSeconds":
        return _integer(value, key, 2, 3600)
    if key == "opnsense.baseUrl":
        return _url(value, key)
    if key in ("opnsense.apiKey", "opnsense.apiSecret"):
        return _string(value, key, max_length=255, forbidden={"\\"})
    if key == "radius.defaultSessionTimeout":
        return _integer(value, key, 0, 86400)
    if key == "radius.defaultIdleTimeout":
        return _integer(value, key, 0, 86400)
    if key == "radius.interimInterval":
        return _integer(value, key, 0, 3600)
    raise ApiError(400, "unknown_setting", f"setting is not allowlisted: {key}")


def _connect():
    return pymysql.connect(
        host=DB_HOST,
        port=DB_PORT,
        user=DB_USER,
        password=DB_PASSWORD,
        database=DB_NAME,
        charset="utf8mb4",
        cursorclass=DictCursor,
        connect_timeout=2,
        read_timeout=3,
        write_timeout=3,
    )


def read_settings(overrides: dict) -> dict:
    merged = dict(DEFAULT_SETTINGS)
    try:
        conn = _connect()
    except pymysql.MySQLError as exc:
        raise ApiError(503, "mariadb_unavailable", "cannot connect to MariaDB") from exc
    try:
        with conn.cursor() as cur:
            placeholders = ",".join(["%s"] * len(ALLOWED_SETTINGS))
            cur.execute(
                f"SELECT setting_key, setting_value FROM settings WHERE setting_key IN ({placeholders})",
                tuple(ALLOWED_SETTINGS),
            )
            for row in cur.fetchall():
                merged[row["setting_key"]] = row["setting_value"]
    except pymysql.MySQLError as exc:
        raise ApiError(503, "settings_unavailable", "cannot read audit_ui.settings") from exc
    finally:
        conn.close()

    for key, value in overrides.items():
        if key not in ALLOWED_SETTINGS:
            raise ApiError(400, "unknown_setting", f"setting is not allowlisted: {key}")
        merged[key] = value

    validated = {}
    for key in ALLOWED_SETTINGS:
        try:
            validated[key] = validate_setting(key, merged.get(key, DEFAULT_SETTINGS[key]))
        except ApiError as exc:
            raise ApiError(400, "invalid_setting", f"{key}: {exc.message}") from exc
    return validated


def request_overrides() -> dict:
    if not request.get_data(cache=True):
        return {}
    body = request.get_json(silent=True)
    if body is None:
        raise ApiError(400, "invalid_json", "request body must be valid JSON")
    if not isinstance(body, dict):
        raise ApiError(400, "invalid_json", "request body must be a JSON object")
    raw = body.get("settings", body)
    if not isinstance(raw, dict):
        raise ApiError(400, "invalid_json", "\"settings\" must be an object")
    unknown = sorted(set(raw) - ALLOWED_SETTINGS)
    if unknown:
        raise ApiError(400, "unknown_setting", f"not allowlisted: {', '.join(unknown)}")
    return raw


def _atomic_write(path: Path, content: str, mode: int = 0o644) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.parent / f".{path.name}.tmp.{os.getpid()}.{threading.get_ident()}"
    with open(tmp, "w", encoding="utf-8") as fh:
        fh.write(content)
        fh.flush()
        os.fsync(fh.fileno())
    os.chmod(tmp, mode)
    os.replace(tmp, path)


def _env_text(items: dict, header: str) -> str:
    lines = [
        f"# {header}",
        "# Generated by ops-agent. Manual changes are overwritten.",
    ]
    for key, value in items.items():
        lines.append(f"export {key}={shlex.quote(str(value))}")
    return "\n".join(lines) + "\n"


def _public_settings(settings: dict) -> dict:
    return {
        key: ("***" if key in SECRET_SETTINGS and value not in ("", None) else value)
        for key, value in settings.items()
    }


_docker_client: docker.DockerClient | None = None
_docker_lock = threading.Lock()


def _docker() -> docker.DockerClient:
    global _docker_client
    if _docker_client is None:
        _docker_client = docker.from_env()
    return _docker_client


def restart_service(service: str, verify_seconds: float = 8.0) -> list[str]:
    if service not in SERVICE_ALLOWLIST:
        raise ApiError(400, "service_not_allowed", f"service is not allowlisted: {service}")
    labels = [f"com.docker.compose.service={service}"]
    if COMPOSE_PROJECT_NAME:
        labels.append(f"com.docker.compose.project={COMPOSE_PROJECT_NAME}")
    with _docker_lock:
        try:
            containers = _docker().containers.list(all=True, filters={"label": labels})
        except Exception as exc:  # DockerException, PermissionError, missing socket
            raise ApiError(503, "docker_unavailable", "cannot talk to the Docker socket") from exc
        if not containers:
            raise ApiError(503, "container_not_found", f"no compose container found for {service}")
        names: list[str] = []
        for container in containers:
            try:
                container.restart(timeout=30)
            except Exception as exc:
                raise ApiError(502, "restart_failed", f"failed to restart {container.name}") from exc
            names.append(container.name)

        # A docker restart is not proof that the new config is valid. Require
        # the container(s) to stay running for the whole verification window;
        # an immediate "running" is not enough because Zeek can exit after its
        # first script/config load a second or two later.
        deadline = time.monotonic() + verify_seconds
        last_error = ""
        time.sleep(0.5)
        restart_counts: dict[str, int] = {}
        for container in containers:
            try:
                container.reload()
                restart_counts[container.name] = int(
                    container.attrs.get("State", {}).get("RestartCount", 0) or 0
                )
            except Exception as exc:  # DockerException
                raise ApiError(
                    502,
                    "service_unhealthy",
                    f"{service} could not be inspected after restart: "
                    f"{container.name}: {type(exc).__name__}",
                ) from exc
        while time.monotonic() < deadline:
            for container in containers:
                try:
                    container.reload()
                    state = container.attrs.get("State", {})
                    status = state.get("Status")
                    restarting = state.get("Restarting", False)
                    restarts = int(state.get("RestartCount", 0) or 0)
                    if (
                        status != "running"
                        or restarting
                        or restarts > restart_counts.get(container.name, 0)
                    ):
                        raise ApiError(
                            502,
                            "service_unhealthy",
                            f"{service} did not stay running after restart: "
                            f"{container.name}: {status or 'unknown'}"
                            f" (restarts={restarts})",
                        )
                except ApiError:
                    raise
                except Exception as exc:  # DockerException
                    raise ApiError(
                        502,
                        "service_unhealthy",
                        f"{service} could not be inspected after restart: "
                        f"{container.name}: {type(exc).__name__}",
                    ) from exc
            time.sleep(0.5)
        return sorted(names)


ZEEK_LOG_IDS = {
    "conn": "Conn::LOG",
    "dns": "DNS::LOG",
    "ssl": "SSL::LOG",
    "http": "HTTP::LOG",
    "quic": "QUIC::LOG",
}


def _write_zeek_overlay(enabled: set[str]) -> bool:
    """Write a wrapper that loads the installed site policy and removes
    ClickHouse filter(s) for disabled logs. Returns True if a wrapper exists.

    The entrypoint accepts ZEEK_LOCAL_SCRIPT, so the wrapper replaces the
    default script path; it loads site/local.zeek first and removes filters by
    the names used there (clickhouse-<log>). QUIC is @ifdef-guarded because a
    Zeek build without Spicy has no QUIC::LOG.
    """
    disabled = [name for name in LOG_NAMES if name not in enabled]
    overlay = ZEEK_RUNTIME_DIR / "site.zeek"
    if not disabled:
        overlay.unlink(missing_ok=True)
        return False

    lines = [
        "# Generated by ops-agent: load the installed site policy, then remove",
        "# ClickHouse filters for disabled log streams.",
        "@load site/local.zeek",
        "",
    ]
    regular = [name for name in disabled if name != "quic"]
    if regular:
        lines.append("event zeek_init() &priority=-100")
        lines.append("\t{")
        for name in regular:
            lines.append(f'\tLog::remove_filter({ZEEK_LOG_IDS[name]}, "clickhouse-{name}");')
        lines.append("\t}")
        lines.append("")
    if "quic" in disabled:
        lines.extend(
            [
                "@ifdef ( QUIC::LOG )",
                "event zeek_init() &priority=-100",
                "\t{",
                '\tLog::remove_filter(QUIC::LOG, "clickhouse-quic");',
                "\t}",
                "@endif",
                "",
            ]
        )
    _atomic_write(overlay, "\n".join(lines))
    return True


def _validate_interface(interface: str) -> None:
    if not interface:
        raise ApiError(400, "invalid_setting", "zeek.interface is empty")
    if IFACE_RE.fullmatch(interface) is None:
        raise ApiError(400, "invalid_setting", "zeek.interface has an invalid format")
    if not HOST_NET_DIR.is_dir():
        raise ApiError(503, "host_net_unavailable", f"host network directory not mounted: {HOST_NET_DIR}")
    # /sys/class/net entries are symlinks into /sys/devices; only the
    # class/net directory is bind-mounted, so the symlink target is not
    # resolvable inside this container. lexists() correctly validates the
    # interface name without following the link.
    if not os.path.lexists(HOST_NET_DIR / interface):
        raise ApiError(400, "invalid_setting", f"network interface does not exist on host: {interface}")


def _validate_bpf_filter(filter_text: str) -> None:
    if not filter_text:
        return
    try:
        proc = subprocess.run(
            ["tcpdump", "-d", filter_text],
            capture_output=True,
            text=True,
            timeout=3,
            check=False,
        )
    except FileNotFoundError as exc:
        raise ApiError(503, "bpf_validator_unavailable", "tcpdump is not installed in ops-agent") from exc
    except subprocess.TimeoutExpired as exc:
        raise ApiError(400, "invalid_bpf_filter", "BPF filter validation timed out") from exc
    if proc.returncode != 0:
        detail = (proc.stderr or proc.stdout or "invalid expression").strip()[:300]
        raise ApiError(400, "invalid_bpf_filter", f"invalid BPF filter: {detail}")


def _apply_zeek() -> dict:
    settings = read_settings(request_overrides())
    if not settings["zeek.interface"]:
        raise ApiError(400, "invalid_setting", "zeek.interface is empty; set the SPAN interface first")
    _validate_interface(settings["zeek.interface"])
    _validate_bpf_filter(settings["zeek.bpfFilter"])

    enabled_logs = set(settings["zeek.enabledLogs"].split(","))
    env_items = {
        "ZEEK_INTERFACE": settings["zeek.interface"],
        "ZEEK_IFACE": settings["zeek.interface"],
        "ZEEK_BPF_FILTER": settings["zeek.bpfFilter"],
        "ZEEK_CAPTURE_FILTER": settings["zeek.bpfFilter"],
        "ZEEK_ENABLED_LOGS": settings["zeek.enabledLogs"],
        "ZEEK_RUNTIME_DIR": "/run/audit/zeek",
        "CLICKHOUSE_URL": f"http://{ZEEK_CH_HOST}:{ZEEK_CH_PORT}",
        "CLICKHOUSE_HOST": ZEEK_CH_HOST,
        "CLICKHOUSE_PORT": ZEEK_CH_PORT,
        "CLICKHOUSE_DB": CH_DB,
        "CLICKHOUSE_DATABASE": CH_DB,
        "CLICKHOUSE_TABLE_PREFIX": "zeek_",
        "CLICKHOUSE_USER": CH_USER,
        "CLICKHOUSE_PASSWORD": CH_PASSWORD,
        "CH_HOST": ZEEK_CH_HOST,
        "CH_PORT": ZEEK_CH_PORT,
        "CH_DB": CH_DB,
        "CH_USER": CH_USER,
        "CH_PASSWORD": CH_PASSWORD,
    }
    generated = {
        "zeek": {
            "interface": settings["zeek.interface"],
            "bpfFilter": settings["zeek.bpfFilter"],
            "enabledLogs": settings["zeek.enabledLogs"].split(","),
        },
        "clickhouse": {
            "host": ZEEK_CH_HOST,
            "port": ZEEK_CH_PORT,
            "database": CH_DB,
            "user": CH_USER,
        },
    }
    files = ["runtime/zeek/zeek.env", "runtime/zeek/zeek.json"]
    if _write_zeek_overlay(enabled_logs):
        env_items["ZEEK_LOCAL_SCRIPT"] = "/run/audit/zeek/site.zeek"
        files.append("runtime/zeek/site.zeek")
    _atomic_write(
        ZEEK_RUNTIME_DIR / "zeek.env",
        _env_text(env_items, "Zeek runtime configuration"),
        mode=0o600,
    )
    _atomic_write(
        ZEEK_RUNTIME_DIR / "zeek.json",
        json.dumps(generated, indent=2, sort_keys=True) + "\n",
    )
    _atomic_write(
        ZEEK_RUNTIME_DIR / "last-applied.json",
        json.dumps(
            {
                "service": "zeek",
                "appliedAt": _now(),
                "settings": _public_settings(settings),
                "files": files,
            },
            indent=2,
            sort_keys=True,
        )
        + "\n",
    )
    restarted = restart_service("zeek")
    log.info("applied zeek config; restarted %s", ",".join(restarted))
    return {
        "ok": True,
        "service": "zeek",
        "appliedAt": _now(),
        "settings": _public_settings(settings),
        "files": files,
        "restarted": restarted,
    }


def _apply_collector() -> dict:
    settings = read_settings(request_overrides())
    missing = [
        key
        for key in ("opnsense.baseUrl", "opnsense.apiKey", "opnsense.apiSecret")
        if not settings[key]
    ]
    if missing:
        raise ApiError(400, "invalid_setting", f"missing collector settings: {', '.join(missing)}")

    env_items = {
        "OPNSENSE_URL": settings["opnsense.baseUrl"],
        "OPNSENSE_API_KEY": settings["opnsense.apiKey"],
        "OPNSENSE_API_SECRET": settings["opnsense.apiSecret"],
        "OPNSENSE_ZONE_ID": OPNSENSE_ZONE_ID,
        "COLLECTOR_POLL_SECONDS": settings["collector.pollSeconds"],
    }
    generated = {
        "opnsense": {
            "baseUrl": settings["opnsense.baseUrl"],
            "zoneId": OPNSENSE_ZONE_ID,
        },
        "collector": {"pollSeconds": settings["collector.pollSeconds"]},
    }
    _atomic_write(
        COLLECTOR_RUNTIME_DIR / "collector.env",
        _env_text(env_items, "session-collector runtime configuration"),
        mode=0o600,
    )
    _atomic_write(
        COLLECTOR_RUNTIME_DIR / "collector.json",
        json.dumps(generated, indent=2, sort_keys=True) + "\n",
    )
    _atomic_write(
        COLLECTOR_RUNTIME_DIR / "last-applied.json",
        json.dumps(
            {
                "service": "session-collector",
                "appliedAt": _now(),
                "settings": _public_settings(settings),
                "files": ["collector.env", "collector.json"],
            },
            indent=2,
            sort_keys=True,
        )
        + "\n",
    )
    restarted = restart_service("session-collector")
    log.info("applied collector config; restarted %s", ",".join(restarted))
    return {
        "ok": True,
        "service": "session-collector",
        "appliedAt": _now(),
        "settings": _public_settings(settings),
        "files": ["runtime/collector/collector.env", "runtime/collector/collector.json"],
        "restarted": restarted,
    }


def _clickhouse_alter(query: str) -> None:
    try:
        response = requests.post(
            f"{CH_URL}/",
            params={"query": query},
            auth=(CH_USER, CH_PASSWORD),
            timeout=15,
        )
    except requests.RequestException as exc:
        raise ApiError(502, "clickhouse_unavailable", "cannot reach ClickHouse") from exc
    if response.status_code != 200 or response.text.lstrip().startswith("Code:"):
        raise ApiError(
            502,
            "clickhouse_error",
            f"ClickHouse returned HTTP {response.status_code}: {response.text[:300]}",
        )


def _apply_clickhouse_ttl() -> dict:
    settings = read_settings(request_overrides())
    days = int(settings["clickhouse.retentionDays"])
    for table in ZEEK_TTL_TABLES:
        _clickhouse_alter(
            f"ALTER TABLE {table} MODIFY TTL toDateTime(ts) + INTERVAL {days} DAY DELETE"
        )
    log.info("applied ClickHouse TTL %s days to %s tables", days, len(ZEEK_TTL_TABLES))
    return {
        "ok": True,
        "service": "clickhouse",
        "appliedAt": _now(),
        "retentionDays": days,
        "tables": list(ZEEK_TTL_TABLES),
    }


def _apply_freeradius() -> dict:
    """Restart FreeRADIUS so it reloads the SQL nas client table.

    No configuration file is generated here: the clients live in the radius
    database and rlm_sql reads them with read_clients = yes.
    """
    restarted = restart_service("freeradius")
    log.info("restarted freeradius to reload SQL clients; restarted %s", ",".join(restarted))
    return {
        "ok": True,
        "service": "freeradius",
        "appliedAt": _now(),
        "restarted": restarted,
        "message": "FreeRADIUS reloaded",
    }


def _check_mariadb() -> bool:
    try:
        conn = _connect()
        try:
            with conn.cursor() as cur:
                cur.execute("SELECT 1")
                cur.fetchone()
            return True
        finally:
            conn.close()
    except Exception:
        return False


def _check_clickhouse() -> bool:
    try:
        return requests.get(f"{CH_URL}/ping", timeout=2).status_code == 200
    except Exception:
        return False


def _check_docker() -> bool:
    try:
        return bool(_docker().ping())
    except Exception:
        return False


def _compose_containers(service: str) -> list:
    labels = [f"com.docker.compose.service={service}"]
    if COMPOSE_PROJECT_NAME:
        labels.append(f"com.docker.compose.project={COMPOSE_PROJECT_NAME}")
    try:
        return _docker().containers.list(filters={"label": labels})
    except Exception as exc:  # DockerException, PermissionError, missing socket
        raise ApiError(503, "docker_unavailable", "cannot talk to the Docker socket") from exc


def _decode_stream(data: bytes | None) -> str:
    if not data:
        return ""
    return data.decode("utf-8", errors="replace")


def _tail_lines(path: Path, max_lines: int, max_bytes: int) -> list[str]:
    """Return up to max_lines from the end of path.

    Reads backwards in 64 KiB chunks and stops once enough newlines are seen,
    so a multi-megabyte radius.log is never loaded in full. max_bytes caps the
    read for pathological files without newlines.
    """
    chunk_size = 64 * 1024
    with open(path, "rb") as fh:
        fh.seek(0, os.SEEK_END)
        pos = fh.tell()
        chunks: list[bytes] = []
        newlines = 0
        read_total = 0
        while pos > 0 and newlines <= max_lines and read_total < max_bytes:
            read_size = min(chunk_size, pos)
            pos -= read_size
            fh.seek(pos)
            chunk = fh.read(read_size)
            chunks.append(chunk)
            read_total += read_size
            newlines += chunk.count(b"\n")
    data = b"".join(reversed(chunks))
    lines = data.decode("utf-8", errors="replace").splitlines()
    if pos > 0 and lines:
        lines = lines[1:]  # first line may be truncated at the read boundary
    return lines[-max_lines:]


def _invalid_authenticator_stats(now: datetime) -> tuple[int, str | None, bool, str]:
    """Count recent `invalid Message-Authenticator` lines in radius.log.

    Returns (count, last_iso, log_available, note). A missing or unreadable log
    never fails the probe; the caller only lowers `logAvailable`.
    """
    try:
        lines = _tail_lines(RADIUS_LOG_FILE, RADIUS_LOG_TAIL_LINES, RADIUS_LOG_TAIL_BYTES)
    except FileNotFoundError:
        return 0, None, False, f"未找到 RADIUS 日志（{RADIUS_LOG_FILE}）"
    except OSError as exc:
        log.warning("cannot read %s: %s", RADIUS_LOG_FILE, type(exc).__name__)
        return 0, None, False, "无法读取 RADIUS 日志"

    window_start = now - timedelta(seconds=RADIUS_INVALID_WINDOW_SECONDS)
    future_limit = now + timedelta(minutes=5)  # tolerate small clock skew
    count = 0
    latest: datetime | None = None
    for line in lines:
        match = RADIUS_INVALID_RE.match(line)
        if match is None:
            continue
        try:
            stamp = datetime.strptime(
                match.group("ts"), "%a %b %d %H:%M:%S %Y"
            ).replace(tzinfo=RADIUS_LOG_TZ)
        except ValueError:
            continue
        if stamp < window_start or stamp > future_limit:
            continue
        count += 1
        if latest is None or stamp > latest:
            latest = stamp

    last_iso = (
        latest.astimezone(timezone.utc).isoformat(timespec="seconds")
        if latest is not None
        else None
    )
    return count, last_iso, True, ""


def _radius_db_connect():
    return pymysql.connect(
        host=DB_HOST,
        port=DB_PORT,
        user=DB_USER,
        password=DB_PASSWORD,
        database=RADIUS_DB_NAME,
        charset="utf8mb4",
        cursorclass=DictCursor,
        connect_timeout=3,
        read_timeout=3,
        write_timeout=3,
    )


def _probe_db_state() -> tuple[bool, int, str | None]:
    """Check the probe account exists and note the last radpostauth id."""
    try:
        with _radius_db_connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT COUNT(*) AS n FROM radcheck "
                    "WHERE username = %s AND attribute = 'Cleartext-Password'",
                    (RADIUS_PROBE_USERNAME,),
                )
                exists = int((cur.fetchone() or {}).get("n") or 0) > 0
                cur.execute(
                    "SELECT COALESCE(MAX(id), 0) AS last_id FROM radpostauth "
                    "WHERE username = %s",
                    (RADIUS_PROBE_USERNAME,),
                )
                last_id = int((cur.fetchone() or {}).get("last_id") or 0)
        return exists, last_id, None
    except Exception as exc:  # noqa: BLE001 - health must report, not crash
        return False, 0, f"{type(exc).__name__}: {exc}"


def _probe_postauth_after(before_id: int) -> tuple[bool, str | None]:
    """Require a fresh Access-Reject row for the probe account."""
    try:
        with _radius_db_connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT id, reply FROM radpostauth "
                    "WHERE username = %s ORDER BY id DESC LIMIT 1",
                    (RADIUS_PROBE_USERNAME,),
                )
                row = cur.fetchone()
        if not row:
            return False, "radpostauth 中没有探测账号记录"
        if int(row.get("id") or 0) <= before_id:
            return False, "radpostauth 未新增本次探测记录"
        reply = str(row.get("reply") or "")
        if reply != "Access-Reject":
            return False, f"radpostauth 最新结果为 {reply or '空'}"
        return True, None
    except Exception as exc:  # noqa: BLE001
        return False, f"radpostauth 校验失败：{type(exc).__name__}"


_last_probe_cleanup = 0.0


def _cleanup_probe_postauth() -> None:
    """Keep the synthetic probe rows bounded (7 days)."""
    global _last_probe_cleanup
    now = time.monotonic()
    if now - _last_probe_cleanup < 86_400:
        return
    _last_probe_cleanup = now
    try:
        with _radius_db_connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "DELETE FROM radpostauth WHERE username = %s "
                    "AND authdate < NOW() - INTERVAL 7 DAY",
                    (RADIUS_PROBE_USERNAME,),
                )
            conn.commit()
    except Exception as exc:  # noqa: BLE001
        log.warning("probe radpostauth cleanup failed: %s", type(exc).__name__)


def _radius_probe() -> dict:
    """Send one radtest to 127.0.0.1 from inside the freeradius container.

    The known-bad credentials must yield Access-Reject within the timeout.
    RADIUS_PROBE_SECRET is only passed as an argv element to radtest; it is
    never logged, cached in a file, or returned in the response.
    """
    if not RADIUS_PROBE_SECRET:
        return {
            "ok": False,
            "probeReply": "unconfigured",
            "latencyMs": 0,
            "error": "RADIUS_PROBE_SECRET 未配置",
        }
    account_exists, before_postauth_id, db_error = _probe_db_state()
    if db_error:
        return {
            "ok": False,
            "probeReply": "db-error",
            "latencyMs": 0,
            "error": f"RADIUS 数据库不可用：{db_error}",
        }
    if not account_exists:
        return {
            "ok": False,
            "probeReply": "probe-account-missing",
            "latencyMs": 0,
            "error": "探测账号未在 radcheck 中初始化（请重新运行 bootstrap）",
        }
    try:
        containers = _compose_containers("freeradius")
    except ApiError as exc:
        return {
            "ok": False,
            "probeReply": "docker-unavailable",
            "latencyMs": 0,
            "error": exc.message,
        }
    if not containers:
        return {
            "ok": False,
            "probeReply": "container-missing",
            "latencyMs": 0,
            "error": "未找到 freeradius 容器",
        }

    cmd = [
        "/usr/bin/timeout",
        str(RADIUS_PROBE_TIMEOUT_SECONDS),
        "/usr/bin/radtest",
        RADIUS_PROBE_USERNAME,
        RADIUS_PROBE_PASSWORD,
        "127.0.0.1",
        "0",
        RADIUS_PROBE_SECRET,
    ]
    started = time.monotonic()
    try:
        exit_code, streams = containers[0].exec_run(cmd, demux=True)
    except Exception as exc:  # DockerException, API mismatch
        return {
            "ok": False,
            "probeReply": "exec-error",
            "latencyMs": int(round((time.monotonic() - started) * 1000)),
            "error": f"无法在 freeradius 容器内执行 radtest: {type(exc).__name__}",
        }
    latency_ms = int(round((time.monotonic() - started) * 1000))
    stdout, stderr = streams if isinstance(streams, tuple) else (streams, None)
    output = _decode_stream(stdout) + "\n" + _decode_stream(stderr)
    lowered = output.lower()

    if exit_code == 124:
        return {
            "ok": False,
            "probeReply": "timeout",
            "latencyMs": latency_ms,
            "error": (
                f"radtest 在 {RADIUS_PROBE_TIMEOUT_SECONDS} 秒内没有收到响应"
                "（FreeRADIUS 可能静默丢包，检查共享密钥）"
            ),
        }
    if "shared secret is incorrect" in lowered:
        return {
            "ok": False,
            "probeReply": "shared-secret-mismatch",
            "latencyMs": latency_ms,
            "error": "radtest 报告共享密钥不正确（Shared secret is incorrect）",
        }
    # radtest prints "Expected Access-Accept got Access-Reject" before the
    # packet, so only the "Received Access-..." line is authoritative.
    reply_match = re.search(
        r"received\s+access-(accept|reject|challenge)", lowered
    )
    if reply_match:
        reply = reply_match.group(1).lower()
        if reply == "reject":
            postauth_ok, postauth_error = _probe_postauth_after(before_postauth_id)
            if not postauth_ok:
                return {
                    "ok": False,
                    "probeReply": "postauth-missing",
                    "latencyMs": latency_ms,
                    "error": postauth_error or "radpostauth 未记录本次 Reject",
                }
            _cleanup_probe_postauth()
            return {
                "ok": True,
                "probeReply": "Access-Reject",
                "latencyMs": latency_ms,
            }
        return {
            "ok": False,
            "probeReply": f"Access-{reply.capitalize()}",
            "latencyMs": latency_ms,
            "error": f"探测账号意外返回 Access-{reply.capitalize()}，预期 Access-Reject",
        }
    if exit_code != 0:
        return {
            "ok": False,
            "probeReply": "no-response",
            "latencyMs": latency_ms,
            "error": f"radtest 退出码 {exit_code}，未收到有效响应",
        }
    return {
        "ok": False,
        "probeReply": "no-response",
        "latencyMs": latency_ms,
        "error": "radtest 未返回 Access-Reject",
    }


def _build_radius_health() -> dict:
    now = datetime.now(RADIUS_LOG_TZ)
    probe = _radius_probe()
    count, last_iso, log_available, log_note = _invalid_authenticator_stats(now)
    ok = bool(probe.get("ok")) and count == 0

    window_minutes = max(1, RADIUS_INVALID_WINDOW_SECONDS // 60)
    details: list[str] = []
    if probe.get("ok"):
        details.append(
            "本地探测返回 Access-Reject，radpostauth 已新增该账号记录"
        )
    elif probe.get("error"):
        details.append(str(probe["error"]))
    if count > 0:
        details.append(
            f"最近 {window_minutes} 分钟出现 {count} 次 invalid Message-Authenticator，"
            "OPNsense 与 nas.secret 可能不一致"
        )
    elif log_available:
        details.append(f"最近 {window_minutes} 分钟无 invalid Message-Authenticator")
    else:
        details.append(log_note)

    payload = {
        "ok": ok,
        "service": "freeradius",
        "checkedAt": _now(),
        "latencyMs": probe.get("latencyMs", 0),
        "probeReply": probe.get("probeReply", "unknown"),
        "invalidAuthenticatorCount": count,
        "lastInvalidAuthenticatorAt": last_iso,
        "logAvailable": log_available,
        "detail": "；".join(part for part in details if part),
    }
    if probe.get("error"):
        payload["error"] = probe["error"]

    if ok:
        log.info(
            "radius probe ok (%sms); invalid Message-Authenticator in window=%s",
            payload["latencyMs"],
            count,
        )
    else:
        log.warning("radius probe unhealthy: %s", payload.get("error") or payload["detail"])
    return payload


_radius_cache: dict | None = None
_radius_cache_at = 0.0
_radius_lock = threading.Lock()


def _radius_health() -> dict:
    """Return the radius health payload (10 s single-flight cache).

    The admin health page polls every 15 s and several operators may have it
    open; the cache keeps one radtest per window instead of one per request.
    Cached responses keep their original checkedAt.
    """
    global _radius_cache, _radius_cache_at
    with _radius_lock:
        if (
            _radius_cache is not None
            and time.monotonic() - _radius_cache_at < RADIUS_PROBE_CACHE_SECONDS
        ):
            return dict(_radius_cache)
        try:
            payload = _build_radius_health()
        except Exception as exc:  # never leak a traceback to the caller
            log.exception("radius health probe crashed")
            payload = {
                "ok": False,
                "service": "freeradius",
                "checkedAt": _now(),
                "latencyMs": 0,
                "probeReply": "error",
                "invalidAuthenticatorCount": 0,
                "lastInvalidAuthenticatorAt": None,
                "logAvailable": False,
                "detail": "RADIUS 健康探测内部错误",
                "error": type(exc).__name__,
            }
        _radius_cache = payload
        _radius_cache_at = time.monotonic()
        return dict(payload)


app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 16 * 1024


@app.before_request
def _require_token():
    if request.path == "/health":
        return None
    if not TOKEN:
        return _error_response(503, "token_not_configured", "OPS_AGENT_TOKEN is not set")
    header = request.headers.get("Authorization", "")
    prefix = "Bearer "
    if not header.startswith(prefix):
        return _error_response(401, "unauthorized", "missing Authorization: Bearer token")
    try:
        supplied = header[len(prefix):].encode("utf-8")
        expected = TOKEN.encode("utf-8")
    except UnicodeEncodeError:
        return _error_response(401, "unauthorized", "invalid token")
    if not hmac.compare_digest(supplied, expected):
        return _error_response(401, "unauthorized", "invalid token")
    return None


@app.errorhandler(ApiError)
def _handle_api_error(exc: ApiError):
    return _error_response(exc.status, exc.code, exc.message)


@app.errorhandler(413)
def _handle_too_large(_exc):
    return _error_response(413, "payload_too_large", "request body is too large")


@app.get("/health")
def health():
    dependencies = {
        "mariadb": _check_mariadb(),
        "clickhouse": _check_clickhouse(),
        "docker": _check_docker(),
    }
    all_ok = all(dependencies.values())
    return (
        jsonify(
            {
                "ok": all_ok,
                "service": APP_NAME,
                "version": APP_VERSION,
                "time": _now(),
                "dependencies": dependencies,
            }
        ),
        200 if all_ok else 503,
    )


@app.get("/health/radius")
def health_radius():
    # Always 200 (even when ok=false) so the web UI can parse the details.
    return jsonify(_radius_health()), 200


@app.post("/apply/zeek")
def apply_zeek():
    return jsonify(_apply_zeek())


@app.post("/apply/collector")
def apply_collector():
    return jsonify(_apply_collector())


@app.post("/apply/clickhouse-ttl")
def apply_clickhouse_ttl():
    return jsonify(_apply_clickhouse_ttl())


@app.post("/apply/freeradius")
def apply_freeradius():
    return jsonify(_apply_freeradius())


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=8080)
