"""Normalization, parsing and scheduling helpers shared by the collector.

Kept dependency-light (only python-dateutil) so the parsing/reconcile logic can
be unit-tested without network or database drivers.
"""

from __future__ import annotations

import ipaddress
import random
import re
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from dateutil import parser as dateutil_parser

UTC = timezone.utc
MIN_SANE_YEAR = 2000
MAX_SANE_YEAR = 2100

_HEX12 = re.compile(r"^[0-9a-f]{12}$")


class Backoff:
    """Exponential backoff with jitter, tracked with wall-clock datetimes.

    A dependency's backoff is independent from the others so one outage does
    not stall the rest of the collector.
    """

    def __init__(
        self,
        base_seconds: float,
        max_seconds: float,
        *,
        jitter: float = 0.2,
        rng: Any = random,
    ) -> None:
        self._base = max(0.5, float(base_seconds))
        self._max = max(self._base, float(max_seconds))
        self._jitter = min(max(float(jitter), 0.0), 0.9)
        self._rng = rng
        self.failures = 0
        self._next_at: Optional[datetime] = None

    @property
    def next_retry_at(self) -> Optional[datetime]:
        return self._next_at

    def ready(self, now: datetime) -> bool:
        return self._next_at is None or now >= self._next_at

    def remaining_seconds(self, now: datetime) -> float:
        if self._next_at is None:
            return 0.0
        return max(0.0, (self._next_at - now).total_seconds())

    def fail(self, now: datetime) -> float:
        """Record a failure and return the delay applied before the next try."""
        self.failures += 1
        exponent = min(self.failures - 1, 16)
        delay = min(self._max, self._base * (2 ** exponent))
        delay *= 1.0 + self._rng.uniform(-self._jitter, self._jitter)
        delay = max(0.5, delay)
        self._next_at = now + timedelta(seconds=delay)
        return delay

    def success(self) -> None:
        self.failures = 0
        self._next_at = None


class MonotonicMillis:
    """Monotonic epoch-millisecond clock used as the ReplacingMergeTree version.

    Always returns strictly increasing values: if the wall clock jumps backwards
    or two rows are stamped within the same millisecond, the counter advances by
    one instead of regressing.
    """

    __slots__ = ("_last",)

    def __init__(self, seed: int = 0) -> None:
        self._last = max(0, int(seed))

    @property
    def last(self) -> int:
        return self._last

    def seed(self, value: Optional[int]) -> None:
        if value is not None:
            self._last = max(self._last, int(value))

    def next(self) -> int:
        wall = int(time.time() * 1000)
        self._last = max(wall, self._last + 1)
        return self._last


def utcnow() -> datetime:
    return datetime.now(UTC)


def ensure_utc(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value.astimezone(UTC)


def iso_utc(value: Optional[datetime] = None) -> str:
    dt = ensure_utc(value) if value is not None else utcnow()
    return dt.isoformat(timespec="milliseconds").replace("+00:00", "Z")


def datetime_to_ms(value: datetime) -> int:
    """Useful for tests and for comparing ClickHouse versions."""
    return int(ensure_utc(value).timestamp() * 1000)


def ms_to_datetime(value: int) -> datetime:
    return datetime.fromtimestamp(value / 1000.0, UTC)


def local_naive_to_utc(value: datetime, offset_seconds: int) -> datetime:
    """Convert a DATETIME value stored in MariaDB's local zone to UTC.

    ``offset_seconds`` is local time minus UTC, as reported by the server.
    """
    if value.tzinfo is not None:
        return value.astimezone(UTC)
    return value.replace(tzinfo=UTC) - timedelta(seconds=offset_seconds)


def text(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, str):
        return value.strip()
    return str(value).strip()


def truncate(value: Any, limit: int) -> str:
    return text(value)[: max(0, limit)]


def to_int(value: Any, default: int = 0) -> int:
    """Tolerantly parse an integer; OPNsense returns counters as strings."""
    if value is None or isinstance(value, bool):
        return default
    if isinstance(value, int):
        return value
    if isinstance(value, float):
        if value != value or value in (float("inf"), float("-inf")):  # NaN/inf
            return default
        return int(value)
    if isinstance(value, str):
        raw = value.strip().replace(",", "")
        if not raw:
            return default
        try:
            return int(raw)
        except ValueError:
            try:
                return int(float(raw))
            except (ValueError, OverflowError):
                return default
    return default


def non_negative(value: Any) -> int:
    return max(0, to_int(value, 0))


def normalize_ip(value: Any) -> Optional[str]:
    if not isinstance(value, str):
        return None
    raw = value.strip()
    if not raw:
        return None
    if "%" in raw:  # IPv6 zone index is not useful for attribution
        raw = raw.split("%", 1)[0]
    try:
        addr = ipaddress.ip_address(raw)
    except ValueError:
        return None
    if isinstance(addr, ipaddress.IPv6Address) and addr.ipv4_mapped is not None:
        # Zeek reports IPv4-mapped addresses as plain IPv4; keep the join key
        # in the same form.
        addr = addr.ipv4_mapped
    return str(addr)


def normalize_mac(value: Any) -> str:
    """Return a lower-case colon-separated MAC when recognizable, else text."""
    raw = text(value).lower()
    if not raw:
        return ""
    parts = re.split(r"[:\-.]", raw)
    if len(parts) == 6 and all(re.fullmatch(r"[0-9a-f]{1,2}", part) for part in parts):
        return ":".join(part.zfill(2) for part in parts)
    hex12 = re.sub(r"[^0-9a-f]", "", raw)
    if len(hex12) == 12 and _HEX12.match(hex12):
        return ":".join(hex12[i : i + 2] for i in range(0, 12, 2))
    return raw[:64]


def is_mac_like(value: str) -> bool:
    raw = text(value).lower()
    if not raw or raw == "---mac---":
        return False
    hex12 = re.sub(r"[^0-9a-f]", "", raw)
    if len(hex12) != 12:
        return False
    # Require that the string was only hex digits plus common separators, so
    # "0123456789ab" matches but a random word containing 12 hex chars does not.
    return all(ch in "0123456789abcdef:-. " for ch in raw)


def parse_time_value(value: Any, naive_tz: Any = None) -> Optional[datetime]:
    """Parse epoch seconds (or millis) and ISO-ish strings into aware UTC.

    Numeric epochs are unambiguous. Naive datetime strings (some OPNsense
    versions format ``startTime`` locally) are interpreted using ``naive_tz``
    when provided, else UTC.
    """
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, datetime):
        if value.tzinfo is None:
            value = value.replace(tzinfo=naive_tz or UTC)
        dt = ensure_utc(value)
        return dt if _sane_year(dt) else None
    if isinstance(value, (int, float)):
        return _from_epoch(float(value))
    if isinstance(value, str):
        raw = value.strip()
        if not raw:
            return None
        if re.fullmatch(r"[-+]?\d+(?:\.\d+)?", raw):
            return _from_epoch(float(raw))
        try:
            parsed = dateutil_parser.isoparse(raw)
        except (ValueError, OverflowError, TypeError):
            try:
                parsed = dateutil_parser.parse(raw, fuzzy=False)
            except (ValueError, OverflowError, TypeError):
                return None
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=naive_tz or UTC)
        dt = ensure_utc(parsed)
        return dt if _sane_year(dt) else None
    return None


def _from_epoch(value: float) -> Optional[datetime]:
    if not value or value <= 0:
        return None
    if value > 1e11:  # milliseconds (epoch seconds stay below this until 5138)
        value = value / 1000.0
    try:
        dt = datetime.fromtimestamp(value, UTC)
    except (OverflowError, OSError, ValueError):
        return None
    return dt if _sane_year(dt) else None


def _sane_year(value: datetime) -> bool:
    return MIN_SANE_YEAR <= value.year <= MAX_SANE_YEAR


def clamp_start_ts(value: Optional[datetime], now: datetime) -> Optional[datetime]:
    """Reject/clamp starts that are implausible relative to the collector clock."""
    if value is None:
        return None
    dt = ensure_utc(value)
    if not _sane_year(dt):
        return None
    if dt > now:
        # Small clock skew between OPNsense and this host is tolerated; a wildly
        # future timestamp would put the interval in the future and break ASOF.
        if (dt - now).total_seconds() > 300:
            return None
        return now
    return dt


def clamp_end_ts(candidate: Optional[datetime], start_ts: datetime, now: datetime) -> datetime:
    """Clamp a stop time into [start_ts, now] so intervals never regress."""
    start = ensure_utc(start_ts)
    end = ensure_utc(candidate) if candidate is not None else now
    if end > now:
        end = now
    if end <= start:
        # A session first observed after RADIUS already stopped can otherwise
        # produce a zero-length interval, which is useless for ASOF joins.
        end = start + timedelta(milliseconds=1)
    return end
