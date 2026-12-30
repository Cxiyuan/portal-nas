"""MariaDB access: FreeRADIUS accounting (radacct) and audit_ui.assets."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Iterable

import pymysql
from pymysql.cursors import DictCursor

from .config import Config
from .models import Asset, RadAcctRecord
from .util import (
    local_naive_to_utc,
    normalize_mac,
    text,
    to_int,
    truncate,
)

_ACCOUNTING_LIMIT = 20000
_ACCOUNTING_SQL = """
SELECT
    AcctSessionId       AS session_id,
    UserName            AS user_name,
    NASIPAddress        AS nas_ip,
    CallingStationId    AS calling_station,
    FramedIPAddress     AS framed_ip,
    AcctStartTime       AS start_time,
    AcctUpdateTime      AS update_time,
    AcctStopTime        AS stop_time,
    AcctInputOctets     AS bytes_in,
    AcctOutputOctets    AS bytes_out,
    AcctTerminateCause  AS terminate_cause,
    AcctAuthentic       AS authentic
FROM radacct
WHERE AcctSessionId IS NOT NULL
  AND AcctSessionId <> ''
  AND (AcctStopTime IS NULL OR AcctStopTime >= NOW() - INTERVAL %s SECOND)
ORDER BY RadAcctId DESC
LIMIT %s
"""


class RadiusError(RuntimeError):
    """MariaDB was unreachable or answered with an error."""


class RadiusClient:
    def __init__(self, config: Config) -> None:
        self._config = config
        self._conn: pymysql.connections.Connection | None = None
        self._utc_offset_seconds = 0

    def close(self) -> None:
        conn, self._conn = self._conn, None
        if conn is not None:
            try:
                conn.close()
            except Exception:  # noqa: BLE001 - close must never raise
                pass

    def _connection(self) -> pymysql.connections.Connection:
        if self._conn is not None:
            try:
                self._conn.ping(reconnect=True)
            except Exception as exc:  # noqa: BLE001 - driver raises many types
                self.close()
                raise RadiusError(f"MariaDB connection lost: {_db_error(exc)}") from exc
        if self._conn is None:
            try:
                self._conn = pymysql.connect(
                    host=self._config.mariadb_host,
                    port=self._config.mariadb_port,
                    user=self._config.mariadb_user,
                    password=self._config.mariadb_password,
                    database=self._config.mariadb_database,
                    charset="utf8mb4",
                    cursorclass=DictCursor,
                    autocommit=True,
                    connect_timeout=self._config.mariadb_connect_timeout_seconds,
                    read_timeout=self._config.mariadb_read_timeout_seconds,
                    write_timeout=self._config.mariadb_read_timeout_seconds,
                )
            except Exception as exc:  # noqa: BLE001
                self.close()
                raise RadiusError(f"MariaDB connect failed: {_db_error(exc)}") from exc
        return self._conn

    def fetch_accounting(self, lookback_seconds: int) -> dict[str, RadAcctRecord]:
        """Return the best radacct row per Acct-Session-Id.

        Open rows plus rows stopped within ``lookback_seconds`` are returned so
        that a stop/cause observed shortly after the portal session disappears
        can still close the interval with the correct reason.
        """
        try:
            conn = self._connection()
            with conn.cursor() as cursor:
                cursor.execute(
                    "SELECT TIMESTAMPDIFF(SECOND, UTC_TIMESTAMP(), NOW()) AS offset_seconds"
                )
                offset_row = cursor.fetchone() or {}
                self._utc_offset_seconds = to_int(offset_row.get("offset_seconds"), 0)
                cursor.execute(
                    _ACCOUNTING_SQL,
                    (max(0, int(lookback_seconds)), _ACCOUNTING_LIMIT),
                )
                rows = list(cursor.fetchall() or [])
        except RadiusError:
            raise
        except pymysql.MySQLError as exc:
            self.close()
            raise RadiusError(f"radacct query failed: {_db_error(exc)}") from exc

        if len(rows) >= _ACCOUNTING_LIMIT:
            # Someone else's RADIUS data or a very long lookback; refuse to
            # silently use a truncated picture.
            self.close()
            raise RadiusError(
                f"radacct query returned {len(rows)} rows (limit {_ACCOUNTING_LIMIT}); "
                "shorten COLLECTOR_RADIUS_STOP_LOOKBACK_SECONDS"
            )

        records: dict[str, RadAcctRecord] = {}
        for row in rows:
            record = self._map_row(row)
            if record is None:
                continue
            current = records.get(record.session_id)
            if current is None or _prefer(record, current):
                records[record.session_id] = record
        return records

    def close_portal_absent_sessions(
        self,
        targets: Iterable[tuple[str, str, str]],
        *,
        cause: str = "Session-Timeout",
    ) -> int:
        """Close open radacct rows for portal sessions that no longer exist.

        Each target is ``(acct_session_id, user_name, nas_ip)``. The UPDATE is
        guarded by ``AcctStopTime IS NULL`` and, when known, by the exact
        username and NAS address, so it can never close a row that was already
        stopped or that belongs to a different account/NAS. It is idempotent:
        replaying the same target is a no-op once the row is closed.

        This is the write path that keeps FreeRADIUS's Simultaneous-Use count
        (open radacct rows) aligned with the portal/ClickHouse view.
        """
        rows: list[tuple[str, str, str]] = []
        seen: set[str] = set()
        for session_id, user_name, nas_ip in targets:
            session = text(session_id)
            if not session or session in seen:
                continue
            seen.add(session)
            rows.append((session, text(user_name), text(nas_ip)))
        if not rows:
            return 0

        base_sql = (
            "UPDATE radacct SET "
            "AcctStopTime = NOW(), "
            "AcctUpdateTime = NOW(), "
            "AcctSessionTime = CASE "
            "WHEN AcctStartTime IS NULL THEN 0 "
            "ELSE GREATEST(0, TIMESTAMPDIFF(SECOND, AcctStartTime, NOW())) "
            "END, "
            "AcctTerminateCause = %s "
            "WHERE AcctSessionId = %s AND AcctStopTime IS NULL"
        )

        conn = self._connection()
        closed = 0
        try:
            conn.begin()
            with conn.cursor() as cursor:
                for session_id, user_name, nas_ip in rows:
                    sql = base_sql
                    params: list[Any] = [cause, session_id]
                    if user_name:
                        sql += " AND UserName = %s"
                        params.append(user_name)
                    if nas_ip:
                        sql += " AND NASIPAddress = %s"
                        params.append(nas_ip)
                    cursor.execute(sql, params)
                    closed += max(0, cursor.rowcount or 0)
            conn.commit()
        except pymysql.MySQLError as exc:
            try:
                conn.rollback()
            except Exception:  # noqa: BLE001 - rollback must never mask the error
                pass
            self.close()
            raise RadiusError(f"radacct close failed: {_db_error(exc)}") from exc
        return closed

    def fetch_assets(self) -> dict[str, Asset]:
        """Load audit_ui.assets keyed by normalized MAC."""
        sql = (
            f"SELECT mac, asset_id, owner, department, description "
            f"FROM `{self._config.asset_db}`.`assets`"
        )
        try:
            conn = self._connection()
            with conn.cursor() as cursor:
                cursor.execute(sql)
                rows = list(cursor.fetchall() or [])
        except RadiusError:
            raise
        except pymysql.MySQLError as exc:
            self.close()
            raise RadiusError(f"assets query failed: {_db_error(exc)}") from exc

        assets: dict[str, Asset] = {}
        for row in rows:
            mac = normalize_mac(row.get("mac"))
            if not mac:
                continue
            assets[mac] = Asset(
                mac=mac,
                asset_id=truncate(row.get("asset_id"), 128),
                owner=truncate(row.get("owner"), 128),
                department=truncate(row.get("department"), 128),
                description=truncate(row.get("description"), 255),
            )
        return assets

    def _map_row(self, row: dict[str, Any]) -> RadAcctRecord | None:
        session_id = text(row.get("session_id"))
        if not session_id:
            return None
        return RadAcctRecord(
            session_id=session_id,
            user_name=truncate(row.get("user_name"), 128),
            nas_ip=truncate(row.get("nas_ip"), 64),
            calling_station=_normalized_mac_or_text(row.get("calling_station")),
            framed_ip=truncate(row.get("framed_ip"), 64),
            start_ts=self._to_utc(row.get("start_time")),
            update_ts=self._to_utc(row.get("update_time")),
            stop_ts=self._to_utc(row.get("stop_time")),
            bytes_in=max(0, to_int(row.get("bytes_in"), 0)),
            bytes_out=max(0, to_int(row.get("bytes_out"), 0)),
            terminate_cause=truncate(row.get("terminate_cause"), 128),
            authentic=truncate(row.get("authentic"), 32),
        )

    def _to_utc(self, value: Any) -> datetime | None:
        if value is None:
            return None
        if isinstance(value, str):
            from dateutil import parser as dateutil_parser

            try:
                value = dateutil_parser.parse(value)
            except (ValueError, OverflowError, TypeError):
                return None
        if not isinstance(value, datetime):
            return None
        return local_naive_to_utc(value, self._utc_offset_seconds)


def _normalized_mac_or_text(value: Any) -> str:
    raw = text(value)
    if not raw:
        return ""
    mac = normalize_mac(raw)
    return mac if mac else truncate(raw, 64)


def _prefer(new: RadAcctRecord, old: RadAcctRecord) -> bool:
    """Choose between duplicate rows for one session id.

    A stopped row wins over an open one (the stop is terminal); otherwise the
    row with the latest update/stop timestamp wins.
    """
    new_stopped = new.stop_ts is not None
    old_stopped = old.stop_ts is not None
    if new_stopped != old_stopped:
        return new_stopped
    new_ts = new.stop_ts or new.update_ts or new.start_ts
    old_ts = old.stop_ts or old.update_ts or old.start_ts
    if new_ts is None:
        # Rows arrive newest first (ORDER BY RadAcctId DESC); keep the current.
        return False
    if old_ts is None:
        return True
    return new_ts > old_ts


def _db_error(exc: BaseException) -> str:
    message = str(exc)
    if len(message) > 400:
        message = message[:400]
    return f"{type(exc).__name__}: {message}" if message else type(exc).__name__
