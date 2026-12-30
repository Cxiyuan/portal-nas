"""Atomic collector health file for /api/admin/health and container checks."""

from __future__ import annotations

import json
import os
from collections import deque
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any, Optional

from .util import iso_utc, truncate, utcnow

SOURCE_NAMES = ("opnsense", "mariadb", "clickhouse")


@dataclass
class SourceHealth:
    ok: bool = False
    last_success_at: Optional[datetime] = None
    last_error_at: Optional[datetime] = None
    last_error: Optional[str] = None
    consecutive_failures: int = 0
    next_retry_at: Optional[datetime] = None

    def as_dict(self) -> dict[str, Any]:
        return {
            "ok": self.ok,
            "lastSuccessAt": iso_utc(self.last_success_at) if self.last_success_at else None,
            "lastErrorAt": iso_utc(self.last_error_at) if self.last_error_at else None,
            "lastError": self.last_error,
            "consecutiveFailures": self.consecutive_failures,
            "nextRetryAt": iso_utc(self.next_retry_at) if self.next_retry_at else None,
        }


class Health:
    def __init__(
        self,
        *,
        path: Path,
        poll_seconds: float,
        version: str,
        logger: Any,
    ) -> None:
        self._path = Path(path)
        self._poll_seconds = float(poll_seconds)
        self._version = version
        self._logger = logger
        self._started_at = utcnow()
        self._last_poll_at: Optional[datetime] = None
        self._last_poll_attempt_at: Optional[datetime] = None
        self._last_poll_duration_ms: Optional[int] = None
        self._sources: dict[str, SourceHealth] = {name: SourceHealth() for name in SOURCE_NAMES}
        self._errors: deque[dict[str, Any]] = deque(maxlen=10)
        self._counts: dict[str, int] = {
            "sessions": 0,
            "activeSessions": 0,
            "sessionIps": 0,
            "activeIps": 0,
            "deviceSessions": 0,
            "radiusEnrichedSessions": 0,
            "radiusStoppedSessions": 0,
            "startedRows": 0,
            "updatedRows": 0,
            "endedRows": 0,
            "suppressedRows": 0,
            "suspectClientIps": 0,
            "multiClientIpSessions": 0,
        }
        self._pending = 0
        self._asset_ok: Optional[bool] = None
        self._asset_count = 0
        self._asset_loaded_at: Optional[datetime] = None
        self._asset_last_error: Optional[str] = None
        self._device_sessions = 0
        self._mapped_device_sessions = 0
        self._recent_device_mappings: list[dict[str, Any]] = []
        self._accounting_ok: Optional[bool] = None
        self._accounting_active_sessions = 0
        self._accounting_matched_sessions = 0
        self._accounting_open_rows = 0
        self._accounting_last_write_at: Optional[datetime] = None
        self._accounting_stale_after_seconds = 0
        self._accounting_detail = ""
        self._stopped = False
        self._write_error_logged = False

    def pulse(self, now: datetime) -> None:
        self._last_poll_attempt_at = now

    def source_ok(self, name: str, now: datetime) -> None:
        source = self._sources[name]
        source.ok = True
        source.last_success_at = now
        source.last_error_at = None
        source.last_error = None
        source.consecutive_failures = 0
        source.next_retry_at = None

    def source_error(
        self,
        name: str,
        now: datetime,
        message: str,
        next_retry_at: Optional[datetime] = None,
    ) -> None:
        source = self._sources[name]
        source.ok = False
        source.last_error_at = now
        source.last_error = truncate(message, 400)
        source.consecutive_failures += 1
        source.next_retry_at = next_retry_at
        self._append_error(name, now, message, source.consecutive_failures)

    def record_error(self, source: str, now: datetime, message: str) -> None:
        self._append_error(source, now, message, 1)

    def _append_error(self, source: str, now: datetime, message: str, failures: int) -> None:
        self._errors.append(
            {
                "ts": iso_utc(now),
                "source": source,
                "message": truncate(message, 400),
                "consecutiveFailures": failures,
            }
        )

    def touch_poll(self, now: datetime, duration_ms: int | None = None) -> None:
        """Refresh poll freshness without changing session counters.

        Used when a successful portal poll is intentionally ignored during the
        empty-list grace window; lastPollAt should still advance while the
        last known session counts remain intact.
        """
        self._last_poll_at = now
        if duration_ms is not None:
            self._last_poll_duration_ms = max(0, int(duration_ms))

    def record_poll(
        self,
        *,
        now: datetime,
        duration_ms: int,
        sessions: int,
        active_sessions: int,
        session_ips: int,
        active_ips: int,
        device_sessions: int,
        radius_enriched: int,
        radius_stopped: int,
        started: int,
        updated: int,
        ended: int,
        suppressed: int,
        suspect_client_ips: int,
        multi_client_ip_sessions: int,
    ) -> None:
        self._last_poll_at = now
        self._last_poll_duration_ms = max(0, int(duration_ms))
        self._counts.update(
            {
                "sessions": sessions,
                "activeSessions": active_sessions,
                "sessionIps": session_ips,
                "activeIps": active_ips,
                "deviceSessions": device_sessions,
                "radiusEnrichedSessions": radius_enriched,
                "radiusStoppedSessions": radius_stopped,
                "startedRows": started,
                "updatedRows": updated,
                "endedRows": ended,
                "suppressedRows": suppressed,
                "suspectClientIps": max(0, int(suspect_client_ips)),
                "multiClientIpSessions": max(0, int(multi_client_ip_sessions)),
            }
        )

    def set_pending(self, pending: int) -> None:
        self._pending = max(0, int(pending))

    def set_assets_ok(self, now: datetime, count: int) -> None:
        self._asset_ok = True
        self._asset_count = max(0, int(count))
        self._asset_loaded_at = now
        self._asset_last_error = None

    def set_assets_error(self, now: datetime, message: str) -> None:
        self._asset_ok = False
        self._asset_last_error = truncate(message, 400)
        self._asset_loaded_at = self._asset_loaded_at or now
        self._append_error("assets", now, message, 1)

    def set_device_snapshot(
        self,
        *,
        device_sessions: int,
        mapped_device_sessions: int,
        recent: list[dict[str, Any]],
    ) -> None:
        self._device_sessions = max(0, int(device_sessions))
        self._mapped_device_sessions = max(0, int(mapped_device_sessions))
        self._recent_device_mappings = recent[:10]

    def set_accounting_snapshot(
        self,
        *,
        ok: bool,
        active_sessions: int,
        matched_sessions: int,
        open_rows: int,
        last_write_at: Optional[datetime],
        stale_after_seconds: int,
        detail: str,
    ) -> None:
        """Record whether radacct Start/Interim writes are flowing.

        A false value makes the collector health payload unhealthy so the web
        health page flags Simultaneous-Use running without accounting data.
        """
        self._accounting_ok = bool(ok)
        self._accounting_active_sessions = max(0, int(active_sessions))
        self._accounting_matched_sessions = max(0, int(matched_sessions))
        self._accounting_open_rows = max(0, int(open_rows))
        self._accounting_last_write_at = last_write_at
        self._accounting_stale_after_seconds = max(0, int(stale_after_seconds))
        self._accounting_detail = truncate(detail, 400)

    def mark_stopped(self, now: datetime) -> None:
        self._stopped = True
        self._last_poll_attempt_at = self._last_poll_attempt_at or now

    def build_payload(self, now: Optional[datetime] = None) -> dict[str, Any]:
        now = now or utcnow()
        fresh_after = max(60.0, 3.0 * self._poll_seconds)
        fresh = (
            self._last_poll_at is not None
            and (now - self._last_poll_at).total_seconds() <= fresh_after
        )
        ok = bool(
            fresh
            and self._sources["opnsense"].ok
            and self._sources["clickhouse"].ok
            and self._accounting_ok is not False
        )
        return {
            "service": "session-collector",
            "version": self._version,
            "ok": ok,
            "startedAt": iso_utc(self._started_at),
            "updatedAt": iso_utc(now),
            "stopped": self._stopped,
            "pollSeconds": self._poll_seconds,
            "lastPollAt": iso_utc(self._last_poll_at) if self._last_poll_at else None,
            "lastPollAttemptAt": (
                iso_utc(self._last_poll_attempt_at) if self._last_poll_attempt_at else None
            ),
            "lastPollDurationMs": self._last_poll_duration_ms,
            "pendingWrites": self._pending,
            **self._counts,
            "opnsense": self._sources["opnsense"].as_dict(),
            "mariadb": self._sources["mariadb"].as_dict(),
            "clickhouse": self._sources["clickhouse"].as_dict(),
            "accounting": {
                "ok": self._accounting_ok,
                "activeSessions": self._accounting_active_sessions,
                "matchedSessions": self._accounting_matched_sessions,
                "openRadacctRows": self._accounting_open_rows,
                "lastWriteAt": (
                    iso_utc(self._accounting_last_write_at)
                    if self._accounting_last_write_at
                    else None
                ),
                "staleAfterSeconds": self._accounting_stale_after_seconds,
                "detail": self._accounting_detail,
            },
            "assets": {
                "ok": self._asset_ok,
                "assetsLoaded": self._asset_count,
                "loadedAt": iso_utc(self._asset_loaded_at) if self._asset_loaded_at else None,
                "lastError": self._asset_last_error,
                "deviceSessions": self._device_sessions,
                "mappedDeviceSessions": self._mapped_device_sessions,
                "unmappedDeviceSessions": max(
                    0, self._device_sessions - self._mapped_device_sessions
                ),
                "recent": self._recent_device_mappings,
            },
            "errors": list(self._errors),
        }

    def write(self, now: Optional[datetime] = None) -> None:
        payload = self.build_payload(now)
        try:
            self._path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self._path.with_name(f"{self._path.name}.{os.getpid()}.tmp")
            with open(tmp, "w", encoding="utf-8") as handle:
                json.dump(payload, handle, ensure_ascii=False, separators=(",", ":"), default=str)
                handle.write("\n")
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(tmp, self._path)
        except OSError as exc:
            if not self._write_error_logged:
                self._logger.warning(
                    "health_write_failed",
                    path=str(self._path),
                    error=f"{type(exc).__name__}: {exc}",
                )
                self._write_error_logged = True
            return
        self._write_error_logged = False


def freshness_window_seconds(poll_seconds: float) -> float:
    return max(60.0, 3.0 * float(poll_seconds))
