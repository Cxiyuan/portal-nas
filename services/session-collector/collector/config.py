"""Environment-based configuration with explicit validation.

Secrets are stored on the dataclass with ``repr=False`` and are never included
in logs or in :meth:`Config.public_summary`.
"""

from __future__ import annotations

import os
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Mapping
from urllib.parse import urlparse
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

_IDENTIFIER = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,63}$")
_TRUE = {"1", "true", "yes", "on"}
_FALSE = {"0", "false", "no", "off"}
_LOG_LEVELS = {"debug", "info", "warning", "error", "critical"}


class ConfigError(ValueError):
    """Raised for invalid or missing environment configuration."""


def _raw(env: Mapping[str, str], name: str, default: str | None = None) -> str:
    value = env.get(name)
    if value is None:
        if default is None:
            return ""
        return default
    return value


def _str(env: Mapping[str, str], name: str, default: str | None = None, *, required: bool = False) -> str:
    value = _raw(env, name, default).strip()
    if required and not value:
        raise ConfigError(f"{name} is required")
    return value


def _secret(env: Mapping[str, str], name: str, default: str = "", *, required: bool = False) -> str:
    value = _raw(env, name, default)
    if required and not value.strip():
        raise ConfigError(f"{name} is required")
    return value


def _int(
    env: Mapping[str, str],
    name: str,
    default: int,
    *,
    minimum: int | None = None,
    maximum: int | None = None,
) -> int:
    raw = env.get(name)
    if raw is None or raw.strip() == "":
        value = default
    else:
        try:
            value = int(raw.strip())
        except ValueError as exc:
            raise ConfigError(f"{name} must be an integer") from exc
    if minimum is not None and value < minimum:
        raise ConfigError(f"{name} must be >= {minimum}")
    if maximum is not None and value > maximum:
        raise ConfigError(f"{name} must be <= {maximum}")
    return value


def _float(
    env: Mapping[str, str],
    name: str,
    default: float,
    *,
    minimum: float | None = None,
    maximum: float | None = None,
) -> float:
    raw = env.get(name)
    if raw is None or raw.strip() == "":
        value = default
    else:
        try:
            value = float(raw.strip())
        except ValueError as exc:
            raise ConfigError(f"{name} must be a number") from exc
    if minimum is not None and value < minimum:
        raise ConfigError(f"{name} must be >= {minimum}")
    if maximum is not None and value > maximum:
        raise ConfigError(f"{name} must be <= {maximum}")
    return value


def _bool(env: Mapping[str, str], name: str, default: bool) -> bool:
    raw = env.get(name)
    if raw is None or raw.strip() == "":
        return default
    value = raw.strip().lower()
    if value in _TRUE:
        return True
    if value in _FALSE:
        return False
    raise ConfigError(f"{name} must be a boolean (true/false/1/0)")


def _identifier(env: Mapping[str, str], name: str, default: str) -> str:
    value = _str(env, name, default, required=True)
    if not _IDENTIFIER.match(value):
        raise ConfigError(f"{name} must be a simple SQL identifier")
    return value


def _url(env: Mapping[str, str], name: str) -> str:
    value = _str(env, name, required=True).rstrip("/")
    parsed = urlparse(value)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        raise ConfigError(f"{name} must be an http(s) URL with a host")
    if parsed.query or parsed.fragment or parsed.username or parsed.password:
        raise ConfigError(f"{name} must not contain credentials, query or fragment")
    return value


def _timezone_name(env: Mapping[str, str]) -> str:
    """Timezone for naive OPNsense startTime strings.

    Explicit OPNSENSE_TIMEZONE must be valid; otherwise fall back to TZ (the
    compose stack sets Asia/Shanghai), then UTC.
    """
    explicit = _str(env, "OPNSENSE_TIMEZONE", "")
    if explicit:
        try:
            ZoneInfo(explicit)
        except (ZoneInfoNotFoundError, ValueError) as exc:
            raise ConfigError("OPNSENSE_TIMEZONE must be a valid IANA timezone") from exc
        return explicit
    candidate = _str(env, "TZ", "UTC") or "UTC"
    try:
        ZoneInfo(candidate)
    except (ZoneInfoNotFoundError, ValueError):
        return "UTC"
    return candidate


@dataclass(frozen=True, slots=True)
class Config:
    # OPNsense
    opnsense_url: str
    opnsense_api_key: str = field(repr=False)
    opnsense_api_secret: str = field(repr=False)
    opnsense_zone_id: int = 0
    opnsense_verify_tls: bool = True
    opnsense_timezone: str = "UTC"
    opnsense_timeout_seconds: float = 10.0

    # Collector loop
    poll_seconds: float = 10.0
    session_grace_polls: int = 2
    empty_list_grace_seconds: int = 120
    radius_stop_lookback_seconds: int = 86400
    # Open radacct rows for sessions that are absent from the portal are
    # closed only after their last accounting write is at least this old.
    # This is the orphan sweep; portal-confirmed endings close immediately.
    radacct_reap_grace_seconds: int = 300
    # Optional explicit NAS IP for the orphan sweep. When OPNSENSE_URL uses a
    # DNS name, nas_id is not an IP and cannot be compared with NASIPAddress;
    # set COLLECTOR_RADACCT_REAP_NAS_IP (compose defaults it to OPNSENSE_NAS_IP)
    # so rows belonging to another NAS are never closed.
    radacct_reap_nas_ip: str = ""
    # Alert when active user sessions have no matching radacct rows, or
    # matched rows have not been updated for this long (Acct-Interim-Interval
    # is 300s in this stack, so 900s tolerates three missed interims).
    accounting_stale_seconds: int = 900
    accounting_alert_polls: int = 6
    asset_refresh_seconds: float = 300.0
    backoff_base_seconds: float = 5.0
    backoff_max_seconds: float = 300.0
    flush_batch_size: int = 500
    max_pending_rows: int = 20000
    ended_retention_seconds: int = 604800
    log_level: str = "info"

    # MariaDB
    mariadb_host: str = ""
    mariadb_port: int = 3306
    mariadb_user: str = ""
    mariadb_password: str = field(default="", repr=False)
    mariadb_database: str = "radius"
    mariadb_connect_timeout_seconds: float = 5.0
    mariadb_read_timeout_seconds: float = 15.0
    asset_db: str = "audit_ui"

    # ClickHouse
    ch_host: str = ""
    ch_port: int = 8123
    ch_user: str = "default"
    ch_password: str = field(default="", repr=False)
    ch_database: str = "audit"
    ch_connect_timeout_seconds: float = 5.0
    ch_send_receive_timeout_seconds: float = 30.0

    # Paths
    data_root: str = "/root/data"

    @property
    def health_path(self) -> Path:
        return Path(self.data_root) / "runtime" / "collector.health.json"

    @property
    def nas_id(self) -> str:
        return urlparse(self.opnsense_url).hostname or ""

    @property
    def opnsense_tzinfo(self) -> ZoneInfo:
        return ZoneInfo(self.opnsense_timezone)

    @classmethod
    def from_env(cls, env: Mapping[str, str] | None = None) -> "Config":
        env = os.environ if env is None else env
        poll_seconds = _float(env, "COLLECTOR_POLL_SECONDS", 10.0, minimum=1.0, maximum=86400.0)
        backoff_base = _float(env, "COLLECTOR_BACKOFF_BASE_SECONDS", 5.0, minimum=0.5, maximum=3600.0)
        backoff_max = _float(
            env, "COLLECTOR_BACKOFF_MAX_SECONDS", 300.0, minimum=backoff_base, maximum=86400.0
        )
        log_level = _str(env, "COLLECTOR_LOG_LEVEL", "info").lower()
        if log_level not in _LOG_LEVELS:
            raise ConfigError(f"COLLECTOR_LOG_LEVEL must be one of {sorted(_LOG_LEVELS)}")

        opnsense_url = _url(env, "OPNSENSE_URL")
        ch_host = _str(env, "CH_HOST", required=True)
        mariadb_host = _str(env, "MARIADB_HOST", required=True)

        return cls(
            opnsense_url=opnsense_url,
            opnsense_api_key=_secret(env, "OPNSENSE_API_KEY", required=True),
            opnsense_api_secret=_secret(env, "OPNSENSE_API_SECRET", required=True),
            opnsense_zone_id=_int(env, "OPNSENSE_ZONE_ID", 0, minimum=0, maximum=65535),
            opnsense_verify_tls=_bool(env, "OPNSENSE_VERIFY_TLS", True),
            opnsense_timezone=_timezone_name(env),
            opnsense_timeout_seconds=_float(
                env, "COLLECTOR_HTTP_TIMEOUT_SECONDS", 10.0, minimum=1.0, maximum=120.0
            ),
            poll_seconds=poll_seconds,
            session_grace_polls=_int(env, "COLLECTOR_SESSION_GRACE_POLLS", 2, minimum=1, maximum=100),
            empty_list_grace_seconds=_int(
                env, "COLLECTOR_EMPTY_LIST_GRACE_SECONDS", 120, minimum=0, maximum=3600
            ),
            radius_stop_lookback_seconds=_int(
                env, "COLLECTOR_RADIUS_STOP_LOOKBACK_SECONDS", 86400, minimum=60, maximum=2592000
            ),
            radacct_reap_grace_seconds=_int(
                env, "COLLECTOR_RADACCT_REAP_GRACE_SECONDS", 300, minimum=30, maximum=86400
            ),
            radacct_reap_nas_ip=_str(env, "COLLECTOR_RADACCT_REAP_NAS_IP", ""),
            accounting_stale_seconds=_int(
                env, "COLLECTOR_ACCOUNTING_STALE_SECONDS", 900, minimum=300, maximum=86400
            ),
            accounting_alert_polls=_int(
                env, "COLLECTOR_ACCOUNTING_ALERT_POLLS", 6, minimum=1, maximum=1000
            ),
            asset_refresh_seconds=_float(
                env, "COLLECTOR_ASSET_REFRESH_SECONDS", 300.0, minimum=10.0, maximum=86400.0
            ),
            backoff_base_seconds=backoff_base,
            backoff_max_seconds=backoff_max,
            flush_batch_size=_int(env, "COLLECTOR_FLUSH_BATCH_SIZE", 500, minimum=1, maximum=50000),
            max_pending_rows=_int(env, "COLLECTOR_MAX_PENDING_ROWS", 20000, minimum=100, maximum=1000000),
            ended_retention_seconds=_int(
                env, "COLLECTOR_ENDED_RETENTION_SECONDS", 604800, minimum=3600, maximum=31536000
            ),
            log_level=log_level,
            mariadb_host=mariadb_host,
            mariadb_port=_int(env, "MARIADB_PORT", 3306, minimum=1, maximum=65535),
            mariadb_user=_str(env, "MARIADB_USER", required=True),
            mariadb_password=_secret(env, "MARIADB_PASSWORD", ""),
            mariadb_database=_identifier(env, "MARIADB_DATABASE", "radius"),
            mariadb_connect_timeout_seconds=_float(
                env, "COLLECTOR_MARIADB_CONNECT_TIMEOUT_SECONDS", 5.0, minimum=1.0, maximum=60.0
            ),
            mariadb_read_timeout_seconds=_float(
                env, "COLLECTOR_MARIADB_READ_TIMEOUT_SECONDS", 15.0, minimum=1.0, maximum=300.0
            ),
            asset_db=_identifier(env, "ASSET_DB", "audit_ui"),
            ch_host=ch_host,
            ch_port=_int(env, "CH_PORT", 8123, minimum=1, maximum=65535),
            ch_user=_str(env, "CH_USER", "default") or "default",
            ch_password=_secret(env, "CH_PASSWORD", ""),
            ch_database=_identifier(env, "CH_DATABASE", "audit"),
            ch_connect_timeout_seconds=_float(
                env, "COLLECTOR_CH_CONNECT_TIMEOUT_SECONDS", 5.0, minimum=1.0, maximum=60.0
            ),
            ch_send_receive_timeout_seconds=_float(
                env, "COLLECTOR_CH_TIMEOUT_SECONDS", 30.0, minimum=1.0, maximum=300.0
            ),
            data_root=_str(env, "DATA_ROOT", "/root/data") or "/root/data",
        )

    def public_summary(self) -> dict[str, object]:
        """Configuration values safe to log (no keys, secrets or passwords)."""
        return {
            "opnsenseUrl": self.opnsense_url,
            "opnsenseHost": self.nas_id,
            "zone": self.opnsense_zone_id,
            "verifyTls": self.opnsense_verify_tls,
            "opnsenseTimezone": self.opnsense_timezone,
            "pollSeconds": self.poll_seconds,
            "mariadb": f"{self.mariadb_host}:{self.mariadb_port}/{self.mariadb_database}",
            "clickhouse": f"{self.ch_host}:{self.ch_port}/{self.ch_database}",
            "assetDb": self.asset_db,
            "dataRoot": self.data_root,
            "healthPath": str(self.health_path),
            "sessionGracePolls": self.session_grace_polls,
            "emptyListGraceSeconds": self.empty_list_grace_seconds,
            "radacctReapGraceSeconds": self.radacct_reap_grace_seconds,
            "radacctReapNasIp": self.radacct_reap_nas_ip,
            "accountingStaleSeconds": self.accounting_stale_seconds,
        }
