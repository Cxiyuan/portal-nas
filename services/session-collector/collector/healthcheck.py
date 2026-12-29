"""Container healthcheck: fail when the health file is missing or stale.

Deliberately ignores ``ok``: a ClickHouse or MariaDB outage is not fixed by
restarting the collector, and the API already surfaces per-dependency status.
"""

from __future__ import annotations

import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

from .health import freshness_window_seconds


def _parse_iso(value: str) -> datetime | None:
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except (TypeError, ValueError):
        return None
    if parsed.tzinfo is None:
        return parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def main() -> int:
    data_root = os.environ.get("DATA_ROOT", "/root/data")
    path = Path(data_root) / "runtime" / "collector.health.json"
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        print(f"unhealthy: cannot read {path}: {type(exc).__name__}")
        return 1
    updated_at = _parse_iso(payload.get("updatedAt") or "")
    if updated_at is None:
        print("unhealthy: missing updatedAt")
        return 1
    try:
        poll_seconds = float(payload.get("pollSeconds") or 10.0)
    except (TypeError, ValueError):
        poll_seconds = 10.0
    age = (datetime.now(timezone.utc) - updated_at).total_seconds()
    if age > freshness_window_seconds(poll_seconds):
        print(f"unhealthy: health file stale ({int(age)}s)")
        return 1
    print(f"healthy: last update {int(age)}s ago")
    return 0


if __name__ == "__main__":
    sys.exit(main())
