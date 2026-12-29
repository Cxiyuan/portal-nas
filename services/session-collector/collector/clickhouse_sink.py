"""ClickHouse writer for audit.auth_sessions."""

from __future__ import annotations

from typing import Any, Sequence

import clickhouse_connect

from .config import Config
from .models import INSERT_COLUMNS, AuthSessionRecord
from .util import ensure_utc

TABLE = "auth_sessions"

_LOAD_COLUMNS = (
    "session_id",
    "account",
    "principal_type",
    "client_ip",
    "mac",
    "start_ts",
    "end_ts",
    "auth_method",
    "zone",
    "nas_id",
    "bytes_in",
    "bytes_out",
    "source",
    "end_reason",
)


class SinkError(RuntimeError):
    """ClickHouse was unreachable or rejected a query/insert."""


class ClickHouseSink:
    def __init__(self, config: Config) -> None:
        self._config = config
        self._client: Any = None

    @property
    def _db(self) -> str:
        # Database name is validated as a SQL identifier in Config.
        return self._config.ch_database

    def _ensure_client(self) -> Any:
        if self._client is not None:
            return self._client
        native_ports = {9000, 9440}
        interface = "native" if self._config.ch_port in native_ports else "http"
        kwargs: dict[str, Any] = {
            "host": self._config.ch_host,
            "port": self._config.ch_port,
            "username": self._config.ch_user,
            "password": self._config.ch_password,
            "database": self._config.ch_database,
            "secure": self._config.ch_port in (8443, 9440),
            "connect_timeout": self._config.ch_connect_timeout_seconds,
            "send_receive_timeout": self._config.ch_send_receive_timeout_seconds,
            # Keep the collector's DESCRIBE/INSERT trackers small so they do
            # not push ClickHouse's server-wide overcommit tracker over budget
            # while the web UI polls.
            "settings": {
                "max_memory_usage": 134217728,
                "max_threads": 1,
            },
        }
        try:
            try:
                self._client = clickhouse_connect.get_client(interface=interface, **kwargs)
            except TypeError:
                # Older clickhouse-connect releases infer the interface from
                # the port; retry without the keyword.
                self._client = clickhouse_connect.get_client(**kwargs)
        except Exception as exc:  # noqa: BLE001 - driver raises many types
            self._client = None
            raise SinkError(f"ClickHouse client creation failed: {_short(exc)}") from exc
        return self._client

    def close(self) -> None:
        client, self._client = self._client, None
        if client is not None:
            try:
                client.close()
            except Exception:  # noqa: BLE001
                pass

    def connect(self) -> None:
        try:
            self._ensure_client().query("SELECT 1")
        except SinkError:
            raise
        except Exception as exc:  # noqa: BLE001
            self.close()
            raise SinkError(f"ClickHouse connect failed: {_short(exc)}") from exc

    def max_updated_ms(self) -> int:
        rows = self._query(f"SELECT max(updated_ms) FROM `{self._db}`.`{TABLE}`")
        if not rows:
            return 0
        return int(rows[0][0] or 0)

    def load_open_sessions(self) -> list[AuthSessionRecord]:
        columns = ", ".join(f"`{column}`" for column in _LOAD_COLUMNS)
        sql = (
            f"SELECT {columns} FROM `{self._db}`.`{TABLE}` FINAL "
            "WHERE end_ts IS NULL"
        )
        rows = self._query(sql)
        records: list[AuthSessionRecord] = []
        for row in rows:
            record = _row_to_record(row)
            if record is not None:
                records.append(record)
        return records

    def insert(self, rows: Sequence[tuple[object, ...]]) -> None:
        if not rows:
            return
        try:
            self._ensure_client().insert(
                table=TABLE,
                database=self._db,
                data=list(rows),
                column_names=list(INSERT_COLUMNS),
            )
        except Exception as exc:  # noqa: BLE001
            self.close()
            raise SinkError(f"ClickHouse insert failed: {_short(exc)}") from exc

    def _query(self, sql: str) -> list[tuple[Any, ...]]:
        try:
            result = self._ensure_client().query(sql)
            return list(result.result_rows or [])
        except SinkError:
            raise
        except Exception as exc:  # noqa: BLE001
            self.close()
            raise SinkError(f"ClickHouse query failed: {_short(exc)}") from exc


def _row_to_record(row: Sequence[Any]) -> AuthSessionRecord | None:
    if len(row) != len(_LOAD_COLUMNS):
        return None
    (
        session_id,
        account,
        principal_type,
        client_ip,
        mac,
        start_ts,
        end_ts,
        auth_method,
        zone,
        nas_id,
        bytes_in,
        bytes_out,
        source,
        end_reason,
    ) = row
    if start_ts is None:
        return None
    return AuthSessionRecord(
        session_id=str(session_id or ""),
        account=str(account or ""),
        principal_type=str(principal_type or ""),
        client_ip=str(client_ip or ""),
        mac=str(mac or ""),
        start_ts=ensure_utc(start_ts),
        end_ts=ensure_utc(end_ts) if end_ts is not None else None,
        auth_method=str(auth_method or ""),
        zone=int(zone or 0),
        nas_id=str(nas_id or ""),
        bytes_in=int(bytes_in or 0),
        bytes_out=int(bytes_out or 0),
        source=str(source or ""),
        end_reason=str(end_reason or ""),
    )


def _short(exc: BaseException) -> str:
    message = str(exc)
    if len(message) > 500:
        message = message[:500]
    return f"{type(exc).__name__}: {message}" if message else type(exc).__name__
