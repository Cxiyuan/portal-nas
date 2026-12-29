"""OPNsense captive portal Session API client and payload parsing."""

from __future__ import annotations

from dataclasses import replace
from typing import Any, Iterable, Optional

import requests
import urllib3

from . import __version__
from .config import Config
from .models import PortalSession
from .util import (
    clamp_start_ts,
    non_negative,
    normalize_ip,
    normalize_mac,
    parse_time_value,
    text,
    to_int,
    truncate,
    utcnow,
)

_ITEM_KEYS = ("rows", "sessions", "data", "items")
_ERROR_KEYS = ("errorMessage", "error", "message")
_TOTAL_KEYS = ("total", "count")


class OpnsenseError(RuntimeError):
    """Any failure polling the OPNsense Session API."""


class OpnsenseAuthError(OpnsenseError):
    """401/403 or an unexpected redirect (API key / URL problem)."""


class OpnsensePayloadError(OpnsenseError):
    """The API answered 200 but not with a recognizable session list."""


class OpnsenseClient:
    def __init__(self, config: Config, logger: Any) -> None:
        self._config = config
        self._logger = logger
        self._session = requests.Session()
        self._session.auth = (config.opnsense_api_key, config.opnsense_api_secret)
        self._session.headers.update(
            {
                "Accept": "application/json",
                "User-Agent": f"session-collector/{__version__}",
            }
        )
        self._session.verify = config.opnsense_verify_tls
        if not config.opnsense_verify_tls:
            urllib3.disable_warnings(urllib3.exceptions.InsecureRequestWarning)

    @property
    def url(self) -> str:
        return (
            f"{self._config.opnsense_url}/api/captiveportal/session/list/"
            f"{self._config.opnsense_zone_id}"
        )

    def close(self) -> None:
        self._session.close()

    def fetch_sessions(self) -> list[PortalSession]:
        try:
            response = self._session.get(
                self.url,
                timeout=(min(5.0, self._config.opnsense_timeout_seconds), self._config.opnsense_timeout_seconds),
                allow_redirects=False,
            )
        except requests.exceptions.SSLError as exc:
            raise OpnsenseError(
                "TLS verification failed for OPNsense (check OPNSENSE_VERIFY_TLS / CA trust)"
            ) from exc
        except requests.exceptions.Timeout as exc:
            raise OpnsenseError("OPNsense Session API request timed out") from exc
        except requests.exceptions.RequestException as exc:
            raise OpnsenseError(
                f"OPNsense Session API request failed: {type(exc).__name__}"
            ) from exc

        status = response.status_code
        if status in (401, 403):
            raise OpnsenseAuthError(f"OPNsense rejected API credentials (HTTP {status})")
        if 300 <= status < 400:
            raise OpnsenseAuthError(
                f"OPNsense API returned a redirect (HTTP {status}); check OPNSENSE_URL"
            )
        if status != 200:
            raise OpnsenseError(f"OPNsense API returned HTTP {status}")

        try:
            payload = response.json()
        except ValueError as exc:
            content_type = (response.headers.get("Content-Type") or "").split(";")[0]
            raise OpnsensePayloadError(
                f"OPNsense API returned non-JSON body (content-type={content_type!r}, "
                f"bytes={len(response.content)})"
            ) from exc

        return parse_sessions_payload(
            payload,
            default_zone=self._config.opnsense_zone_id,
            now=utcnow(),
            naive_tz=self._config.opnsense_tzinfo,
            logger=self._logger,
        )


def extract_session_items(payload: Any) -> list[dict[str, Any]]:
    """Pull session dicts out of the several shapes OPNsense APIs return."""
    if isinstance(payload, list):
        items = [item for item in payload if isinstance(item, dict)]
        if payload and not items:
            raise OpnsensePayloadError("OPNsense session list contained no objects")
        return items
    if isinstance(payload, dict):
        if "sessionId" in payload:  # a single session object
            return [payload]
        for key in _ITEM_KEYS:
            if key in payload:
                value = payload[key]
                if value is None:
                    return []
                if isinstance(value, list):
                    items = [item for item in value if isinstance(item, dict)]
                    if value and not items:
                        raise OpnsensePayloadError(
                            f"OPNsense session list '{key}' contained no objects"
                        )
                    return items
                if isinstance(value, dict):
                    return _items_from_mapping(value, skip_scalars=True)
                raise OpnsensePayloadError(
                    f"unexpected OPNsense payload: '{key}' is {type(value).__name__}"
                )
        for key in _TOTAL_KEYS:
            if key in payload:
                try:
                    if int(payload[key]) == 0:
                        return []
                except (TypeError, ValueError):
                    pass
        items = _items_from_mapping(payload, skip_scalars=True)
        if items:
            return items
        messages = [text(payload.get(key)) for key in _ERROR_KEYS if payload.get(key)]
        if messages:
            raise OpnsensePayloadError(f"OPNsense API error response: {messages[0][:200]}")
    raise OpnsensePayloadError(
        f"unexpected OPNsense session list payload (type={type(payload).__name__})"
    )


def _items_from_mapping(
    mapping: dict[str, Any], *, skip_scalars: bool = False
) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    for session_id, value in mapping.items():
        if not isinstance(value, dict):
            if skip_scalars:
                continue
            return []
        item = dict(value)
        item.setdefault("sessionId", session_id)
        items.append(item)
    return items


def parse_sessions_payload(
    payload: Any,
    *,
    default_zone: int,
    now: Any = None,
    naive_tz: Any = None,
    logger: Any = None,
) -> list[PortalSession]:
    items = extract_session_items(payload)
    sessions: list[PortalSession] = []
    skipped = 0
    for item in items:
        parsed = parse_portal_session(
            item, default_zone=default_zone, naive_tz=naive_tz, now=now
        )
        if parsed is None:
            skipped += 1
            continue
        if parsed.suspect_client_ip and logger is not None:
            logger.warning(
                "suspect_client_ip",
                sessionId=parsed.session_id,
                clientIp=", ".join(parsed.ips) or None,
                raw=truncate(_raw_ip_fields(item), 200),
            )
        elif parsed.multi_client_ip and logger is not None:
            logger.debug(
                "multi_client_ip",
                sessionId=parsed.session_id,
                clientIp=", ".join(parsed.ips),
            )
        sessions.append(parsed)
    if skipped and logger is not None:
        logger.warning("opnsense_sessions_skipped", skipped=skipped, received=len(items))
    return sessions


def parse_portal_session(
    item: dict[str, Any],
    *,
    default_zone: int,
    naive_tz: Any = None,
    now: Any = None,
) -> Optional[PortalSession]:
    session_id = text(item.get("sessionId") or item.get("sessionid") or item.get("session_id"))
    if not session_id:
        return None

    user_name = text(item.get("userName") or item.get("username") or item.get("user_name"))
    mac = normalize_mac(
        item.get("macAddress") if item.get("macAddress") is not None else item.get("mac")
    )
    ips, suspect_client_ip, multi_client_ip = _collect_ips(item)

    start_raw = item.get("startTime", item.get("start_time", item.get("starttime")))
    start_ts = parse_time_value(start_raw, naive_tz=naive_tz)
    if start_ts is not None and now is not None:
        # Drop absurd future timestamps early; reconciliation also clamps.
        start_ts = clamp_start_ts(start_ts, now)

    zone_raw = item.get("zoneid", item.get("zoneId", item.get("zone_id")))
    zone = to_int(zone_raw, default_zone) if zone_raw not in (None, "") else default_zone
    zone = max(0, min(65535, zone))

    return PortalSession(
        session_id=session_id,
        user_name=user_name,
        ips=ips,
        mac=mac,
        start_ts=start_ts,
        bytes_in=non_negative(_first(item, "bytes_in", "bytesIn", "bytesin")),
        bytes_out=non_negative(_first(item, "bytes_out", "bytesOut", "bytesout")),
        packets_in=non_negative(_first(item, "packets_in", "packetsIn", "packetsin")),
        packets_out=non_negative(_first(item, "packets_out", "packetsOut", "packetsout")),
        authenticated_via=text(
            item.get("authenticated_via")
            if item.get("authenticated_via") is not None
            else item.get("authenticatedVia")
        ),
        zone=zone,
        suspect_client_ip=suspect_client_ip,
        multi_client_ip=multi_client_ip,
    )


def _collect_ips(item: dict[str, Any]) -> tuple[tuple[str, ...], bool, bool]:
    """Return trusted client IPs, a tamper flag, and a multi-address flag.

    OPNsense copies a client-supplied ``X-Forwarded-For`` into ``ipAddress``
    as an ``"a, b"`` chain. A comma separated value is therefore a proxy
    chain, not several sessions: only its last valid hop (the address the
    portal actually saw) is kept, and earlier client-chosen values are
    dropped.

    ``ipAddresses`` (list/dict) is normalized item by item and deduplicated.
    Several *distinct* valid addresses are all kept (never silently drop a
    real IPv4/IPv6 address); that is reported as ``multi`` (possible dual
    stack), not as ``suspect``. Malformed tokens are skipped and do mark the
    session ``suspect``. Empty or missing values count as neither.
    """
    raw_values: list[Any] = []
    addresses = item.get("ipAddresses", item.get("ip_addresses"))
    if addresses is not None:
        raw_values.extend(_flatten_ip_values(addresses))
    primary = item.get("ipAddress", item.get("ip_address"))
    if primary is not None:
        raw_values.append(primary)

    suspect = False
    result: list[str] = []
    for raw in raw_values:
        if not isinstance(raw, str):
            suspect = True
            continue
        value = raw.strip()
        if not value:
            continue
        if "," in value:
            suspect = True
            ip = _last_valid_ip(value)
            if ip is None:
                continue
        else:
            ip = normalize_ip(value)
            if ip is None:
                suspect = True
                continue
        if ip not in result:
            result.append(ip)

    multi = len(result) > 1 and not suspect
    return tuple(result), suspect, multi


def _flatten_ip_values(value: Any, depth: int = 0) -> list[Any]:
    """Flatten ipAddresses list/dict containers into individual raw values."""
    if depth > 2:
        return [value]
    if isinstance(value, (list, tuple)):
        flattened: list[Any] = []
        for item in value:
            flattened.extend(_flatten_ip_values(item, depth + 1))
        return flattened
    if isinstance(value, dict):
        flattened = []
        for item in value.values():
            flattened.extend(_flatten_ip_values(item, depth + 1))
        return flattened
    return [value]


def _last_valid_ip(value: str) -> Optional[str]:
    """Last valid IP in a comma separated proxy chain, or None."""
    last: Optional[str] = None
    for token in value.split(","):
        ip = normalize_ip(token)
        if ip is not None:
            last = ip
    return last


def _raw_ip_fields(item: dict[str, Any]) -> str:
    """Compact reproduction of the raw client-IP fields for one log line."""
    parts: list[str] = []
    addresses = item.get("ipAddresses", item.get("ip_addresses"))
    if addresses is not None:
        parts.append(f"ipAddresses={addresses!r}")
    primary = item.get("ipAddress", item.get("ip_address"))
    if primary is not None:
        parts.append(f"ipAddress={primary!r}")
    return " ".join(parts)


def _first(item: dict[str, Any], *keys: str) -> Any:
    for key in keys:
        if key in item and item[key] is not None:
            return item[key]
    return None


def merge_portal_sessions(sessions: Iterable[PortalSession]) -> list[PortalSession]:
    """Merge duplicate session ids (e.g. one entry per IP) deterministically."""
    merged: dict[str, PortalSession] = {}
    for session in sessions:
        previous = merged.get(session.session_id)
        if previous is None:
            merged[session.session_id] = session
            continue
        ips = tuple(dict.fromkeys((*previous.ips, *session.ips)))
        starts = [value for value in (previous.start_ts, session.start_ts) if value is not None]
        merged[session.session_id] = replace(
            previous,
            user_name=previous.user_name or session.user_name,
            ips=ips,
            mac=previous.mac or session.mac,
            start_ts=min(starts) if starts else None,
            bytes_in=max(previous.bytes_in, session.bytes_in),
            bytes_out=max(previous.bytes_out, session.bytes_out),
            packets_in=max(previous.packets_in, session.packets_in),
            packets_out=max(previous.packets_out, session.packets_out),
            authenticated_via=previous.authenticated_via or session.authenticated_via,
            zone=previous.zone if previous.zone else session.zone,
            suspect_client_ip=previous.suspect_client_ip or session.suspect_client_ip,
            multi_client_ip=previous.multi_client_ip or session.multi_client_ip,
        )
    return [merged[key] for key in sorted(merged)]
