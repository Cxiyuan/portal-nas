"""Structured JSON logging to stdout.

Secrets are never passed to this logger. Callers log URLs, hosts, counts and
error classes/messages only. Values are coerced to JSON-safe types and long
strings are truncated so a single bad field cannot bloat a log line.
"""

from __future__ import annotations

import json
import sys
import traceback
from datetime import datetime
from typing import Any, Mapping

from .util import iso_utc

_LEVELS = {"debug": 10, "info": 20, "warning": 30, "error": 40, "critical": 50}
_CORE_KEYS = {"ts", "level", "event"}


def _clean(value: Any, depth: int = 0) -> Any:
    if depth > 5:
        return str(value)[:200]
    if value is None or isinstance(value, (bool, int, float)):
        return value
    if isinstance(value, str):
        return value[:2000]
    if isinstance(value, datetime):
        return iso_utc(value)
    if isinstance(value, Mapping):
        return {str(k): _clean(v, depth + 1) for k, v in value.items()}
    if isinstance(value, (list, tuple, set)):
        return [_clean(v, depth + 1) for v in value]
    return str(value)[:500]


class JsonLogger:
    def __init__(self, level: str = "info", stream: Any = None) -> None:
        self._threshold = _LEVELS.get(str(level).lower(), _LEVELS["info"])
        self._stream = stream or sys.stdout

    def _emit(self, level: str, event: str, fields: Mapping[str, Any]) -> None:
        if _LEVELS.get(level, 0) < self._threshold:
            return
        payload: dict[str, Any] = {
            "ts": iso_utc(),
            "level": level,
            "event": event,
        }
        for key, value in fields.items():
            safe_key = key if key not in _CORE_KEYS else f"field_{key}"
            payload[safe_key] = _clean(value)
        try:
            line = json.dumps(payload, ensure_ascii=False, separators=(",", ":"), default=str)
        except (TypeError, ValueError):  # extremely defensive
            line = json.dumps(
                {"ts": iso_utc(), "level": level, "event": event, "log_error": "unserializable fields"}
            )
        try:
            self._stream.write(line + "\n")
            self._stream.flush()
        except (AttributeError, OSError, ValueError):
            # A closed/broken stdout must not take the collector down.
            pass

    def debug(self, event: str, **fields: Any) -> None:
        self._emit("debug", event, fields)

    def info(self, event: str, **fields: Any) -> None:
        self._emit("info", event, fields)

    def warning(self, event: str, **fields: Any) -> None:
        self._emit("warning", event, fields)

    def error(self, event: str, **fields: Any) -> None:
        self._emit("error", event, fields)

    def exception(self, event: str, exc: BaseException, **fields: Any) -> None:
        fields.setdefault("errorType", type(exc).__name__)
        fields.setdefault("error", f"{type(exc).__name__}: {exc}")
        fields.setdefault("traceback", traceback.format_exc(limit=8))
        self._emit("error", event, fields)


def describe_error(exc: BaseException) -> str:
    return f"{type(exc).__name__}: {exc}"[:800]
