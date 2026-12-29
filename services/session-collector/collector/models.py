"""Data records shared across the collector."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Optional

SessionKey = tuple[str, str]  # (client_ip, session_id)

PRINCIPAL_USER = "user"
PRINCIPAL_DEVICE = "device"

SOURCE_SESSION_API = "session_api"

END_REASON_SESSION_EXPIRED = "session_expired"
END_REASON_IP_REMOVED = "ip_removed"
END_REASON_RADIUS_STOP = "radius_stop"
END_REASON_STALE_OPEN = "stale_open_session"

MAC_PLACEHOLDER = "---mac---"

# Column order must match contracts/clickhouse-schema.sql -> audit.auth_sessions.
INSERT_COLUMNS: tuple[str, ...] = (
    "session_id",
    "account",
    "principal_type",
    "client_ip",
    "mac",
    "start_ts",
    "end_ts",
    "updated_ts",
    "updated_ms",
    "auth_method",
    "zone",
    "nas_id",
    "bytes_in",
    "bytes_out",
    "source",
    "end_reason",
)


@dataclass(frozen=True, slots=True)
class PortalSession:
    """One logical OPNsense captive-portal session (may cover several IPs)."""

    session_id: str
    user_name: str
    ips: tuple[str, ...]
    mac: str
    start_ts: Optional[datetime]
    bytes_in: int = 0
    bytes_out: int = 0
    packets_in: int = 0
    packets_out: int = 0
    authenticated_via: str = ""
    zone: int = 0
    # True when the raw portal IP fields looked tampered with: an
    # X-Forwarded-For comma chain or malformed tokens. This is the alerting
    # signal.
    suspect_client_ip: bool = False
    # True when the portal returned several distinct valid addresses (e.g.
    # IPv4 + IPv6). Kept separately so dual-stack sessions do not look like
    # XFF tampering.
    multi_client_ip: bool = False


@dataclass(frozen=True, slots=True)
class RadAcctRecord:
    """Best accounting row for one Acct-Session-Id (joined to portal session)."""

    session_id: str
    user_name: str = ""
    nas_ip: str = ""
    calling_station: str = ""
    framed_ip: str = ""
    start_ts: Optional[datetime] = None
    update_ts: Optional[datetime] = None
    stop_ts: Optional[datetime] = None
    bytes_in: int = 0
    bytes_out: int = 0
    terminate_cause: str = ""
    authentic: str = ""


@dataclass(frozen=True, slots=True)
class Asset:
    mac: str
    asset_id: str = ""
    owner: str = ""
    department: str = ""
    description: str = ""


@dataclass(frozen=True, slots=True)
class AuthSessionRecord:
    """One row per (client_ip, session_id), exactly as written to ClickHouse."""

    session_id: str
    account: str
    principal_type: str
    client_ip: str
    mac: str
    start_ts: datetime
    end_ts: Optional[datetime]
    auth_method: str
    zone: int
    nas_id: str
    bytes_in: int
    bytes_out: int
    source: str
    end_reason: str

    @property
    def key(self) -> SessionKey:
        return (self.client_ip, self.session_id)

    @property
    def is_open(self) -> bool:
        return self.end_ts is None

    def as_insert_row(self, updated_ts: datetime, updated_ms: int) -> tuple[object, ...]:
        """Tuple in :data:`INSERT_COLUMNS` order for clickhouse-connect."""
        return (
            self.session_id,
            self.account,
            self.principal_type,
            self.client_ip,
            self.mac,
            self.start_ts,
            self.end_ts,
            updated_ts,
            updated_ms,
            self.auth_method,
            self.zone,
            self.nas_id,
            self.bytes_in,
            self.bytes_out,
            self.source,
            self.end_reason,
        )
