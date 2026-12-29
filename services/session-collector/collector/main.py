"""Collector daemon entrypoint: poll OPNsense + MariaDB, write ClickHouse."""

from __future__ import annotations

import json
import signal
import threading
import time
from datetime import datetime, timedelta
from typing import Optional

from . import __version__
from .clickhouse_sink import ClickHouseSink, SinkError
from .config import Config, ConfigError
from .health import Health
from .log import JsonLogger, describe_error
from .models import PRINCIPAL_DEVICE, Asset, PortalSession, RadAcctRecord
from .opnsense import (
    OpnsenseAuthError,
    OpnsenseClient,
    OpnsenseError,
    merge_portal_sessions,
)
from .radius import RadiusClient
from .reconcile import (
    TRANSITION_ENDED,
    TRANSITION_STARTED,
    ReconcileResult,
    Reconciler,
    lookup_radius,
    resolve_identity,
)
from .util import (
    Backoff,
    MonotonicMillis,
    is_mac_like,
    iso_utc,
    ms_to_datetime,
    normalize_mac,
    utcnow,
)


class Collector:
    def __init__(self, config: Config, logger: JsonLogger) -> None:
        self.config = config
        self.log = logger
        self.health = Health(
            path=config.health_path,
            poll_seconds=config.poll_seconds,
            version=__version__,
            logger=logger,
        )
        self.opnsense = OpnsenseClient(config, logger)
        self.radius = RadiusClient(config)
        self.sink = ClickHouseSink(config)
        self.reconciler = Reconciler(
            nas_id=config.nas_id,
            grace_polls=config.session_grace_polls,
            max_pending_rows=config.max_pending_rows,
            ended_retention_seconds=config.ended_retention_seconds,
            logger=logger,
        )
        self.clock = MonotonicMillis()
        self.stop_event = threading.Event()

        self._opn_backoff = Backoff(config.backoff_base_seconds, config.backoff_max_seconds)
        self._radius_backoff = Backoff(config.backoff_base_seconds, config.backoff_max_seconds)
        self._ch_backoff = Backoff(config.backoff_base_seconds, config.backoff_max_seconds)

        self._radius_cache: dict[str, RadAcctRecord] = {}
        self._assets: dict[str, Asset] = {}
        self._assets_next_at: Optional[datetime] = None
        self._state_loaded = False
        self._logged_mappings: dict[str, tuple[Optional[str], Optional[str], Optional[str]]] = {}
        self._no_ip_warned: set[str] = set()
        self._poll_count = 0
        self._empty_list_since: Optional[datetime] = None
        self._empty_list_confirmed = False
        self._empty_list_warned = False

    # ------------------------------------------------------------------ loop

    def request_stop(self) -> None:
        self.stop_event.set()

    def run(self) -> None:
        self.log.info(
            "collector_starting",
            version=__version__,
            config=self.config.public_summary(),
        )
        self.health.write()
        # Load open rows from ClickHouse before the first insert so updated_ms
        # never regresses and stale open rows can be closed. Failure is
        # non-fatal; the flush path retries with backoff.
        try:
            self._ensure_state_loaded(utcnow())
        except Exception as exc:  # noqa: BLE001 - startup must not crash
            self.log.exception("startup_state_load_failed", exc)

        try:
            while not self.stop_event.is_set():
                cycle_started = time.monotonic()
                try:
                    self._cycle()
                except Exception as exc:  # noqa: BLE001 - daemon must not die
                    self.log.exception("cycle_failed", exc)
                    self.health.record_error("collector", utcnow(), describe_error(exc))
                    self.health.write()
                elapsed = time.monotonic() - cycle_started
                if elapsed > self.config.poll_seconds:
                    self.log.warning(
                        "poll_overrun",
                        elapsedMs=int(elapsed * 1000),
                        pollSeconds=self.config.poll_seconds,
                    )
                self.stop_event.wait(max(0.2, self.config.poll_seconds - elapsed))
        finally:
            self._shutdown()

    def _cycle(self) -> None:
        now = utcnow()
        cycle_started = time.monotonic()
        self.health.pulse(now)

        sessions: Optional[list[PortalSession]] = None
        suspect_client_ips = 0
        multi_client_ip_sessions = 0
        if self._opn_backoff.ready(now):
            try:
                raw_sessions = self.opnsense.fetch_sessions()
            except OpnsenseAuthError as exc:
                self._note_failure(
                    "opnsense", self._opn_backoff, now, exc, event="opnsense_auth_failed", level="error"
                )
            except OpnsenseError as exc:
                self._note_failure(
                    "opnsense", self._opn_backoff, now, exc, event="opnsense_poll_failed"
                )
            except Exception as exc:  # noqa: BLE001
                self._note_failure(
                    "opnsense",
                    self._opn_backoff,
                    now,
                    exc,
                    event="opnsense_unexpected_failure",
                    level="error",
                )
            else:
                sessions = merge_portal_sessions(raw_sessions)
                suspect_client_ips = sum(
                    1 for session in sessions if session.suspect_client_ip
                )
                multi_client_ip_sessions = sum(
                    1 for session in sessions if session.multi_client_ip
                )
                self._opn_backoff.success()
                self._poll_count += 1
                if sessions:
                    self._empty_list_since = None
                    self._empty_list_confirmed = False
                    self._empty_list_warned = False
                    self.health.source_ok("opnsense", now)
                else:
                    if self._empty_list_since is None:
                        self._empty_list_since = now
                    empty_for = max(
                        0.0, (now - self._empty_list_since).total_seconds()
                    )
                    if empty_for < self.config.empty_list_grace_seconds:
                        # A successful 200 with an empty list can also mean the
                        # portal/zone is temporarily misconfigured or just
                        # restarting. Do not treat it as authoritative until
                        # the time window expires; otherwise every session is
                        # closed as session_expired.
                        if not self._empty_list_warned:
                            self.log.warning(
                                "empty_session_list_suppressed",
                                emptyForSeconds=int(empty_for),
                                graceSeconds=self.config.empty_list_grace_seconds,
                                note="keeping existing sessions open",
                            )
                            self._empty_list_warned = True
                            # Mark the source unhealthy once; do not append the
                            # same error to the health history on every poll.
                            self.health.source_error(
                                "opnsense",
                                now,
                                f"empty session list for {int(empty_for)}s; "
                                f"within {self.config.empty_list_grace_seconds}s grace",
                            )
                        # Keep lastPollAt fresh while preserving the last known
                        # session counters (record_poll would zero them).
                        self.health.touch_poll(
                            now,
                            int((time.monotonic() - cycle_started) * 1000),
                        )
                        sessions = None
                    else:
                        if not self._empty_list_confirmed:
                            self.log.error(
                                "empty_session_list_confirmed",
                                emptyForSeconds=int(empty_for),
                                graceSeconds=self.config.empty_list_grace_seconds,
                            )
                            self._empty_list_confirmed = True
                        # The API is reachable and the empty list is now
                        # authoritative; do not leave opnsense marked failed.
                        self.health.source_ok("opnsense", now)
                missing_ips = [s.session_id for s in sessions if not s.ips] if sessions else []
                new_missing = [
                    session_id
                    for session_id in missing_ips
                    if session_id not in self._no_ip_warned
                ]
                if new_missing:
                    self._no_ip_warned.update(new_missing)
                    self.log.warning(
                        "sessions_without_ip",
                        count=len(new_missing),
                        totalMissing=len(missing_ips),
                        sample=new_missing[:5],
                    )
                if not missing_ips:
                    self._no_ip_warned.clear()

        radius_map = self._refresh_radius(now)
        self._refresh_assets(now)

        if sessions is not None:
            result = self.reconciler.reconcile(sessions, radius_map, now=now)
            self._after_reconcile(sessions, radius_map, result, now)
            self.health.record_poll(
                now=now,
                duration_ms=int((time.monotonic() - cycle_started) * 1000),
                sessions=result.sessions,
                active_sessions=result.active_sessions,
                session_ips=result.session_ips,
                active_ips=result.active_ips,
                device_sessions=result.device_sessions,
                radius_enriched=result.radius_enriched,
                radius_stopped=result.radius_stopped,
                started=result.started,
                updated=result.updated,
                ended=result.ended,
                suppressed=result.suppressed,
                suspect_client_ips=suspect_client_ips,
                multi_client_ip_sessions=multi_client_ip_sessions,
            )
            changed = bool(result.started or result.updated or result.ended or result.suppressed)
            emit_log = self.log.info if (changed or self._poll_count % 6 == 0) else self.log.debug
            emit_log(
                "poll_ok",
                sessions=result.sessions,
                activeSessions=result.active_sessions,
                sessionIps=result.session_ips,
                activeIps=result.active_ips,
                deviceSessions=result.device_sessions,
                radiusEnriched=result.radius_enriched,
                radiusStopped=result.radius_stopped,
                started=result.started,
                updated=result.updated,
                ended=result.ended,
                suppressed=result.suppressed,
                suspectClientIps=suspect_client_ips,
                multiClientIpSessions=multi_client_ip_sessions,
                pendingWrites=self.reconciler.pending_count,
                durationMs=int((time.monotonic() - cycle_started) * 1000),
            )
            if result.dropped_pending:
                self.log.error("pending_rows_dropped", count=result.dropped_pending)
                self.health.record_error(
                    "collector",
                    now,
                    f"pending outbox overflow dropped {result.dropped_pending} rows",
                )

        self.flush(now)
        self.health.set_pending(self.reconciler.pending_count)
        self.health.write()

    def _shutdown(self) -> None:
        now = utcnow()
        self.log.info("collector_stopping", pendingWrites=self.reconciler.pending_count)
        try:
            self.flush(now)
        except Exception as exc:  # noqa: BLE001
            self.log.exception("shutdown_flush_failed", exc)
        if self.reconciler.pending_count:
            self.log.warning(
                "shutdown_pending_remaining",
                pendingWrites=self.reconciler.pending_count,
            )
        self.health.mark_stopped(utcnow())
        self.health.set_pending(self.reconciler.pending_count)
        self.health.write()
        self.opnsense.close()
        self.radius.close()
        self.sink.close()
        self.log.info("collector_stopped")

    # ----------------------------------------------------------- dependencies

    def _note_failure(
        self,
        source: str,
        backoff: Backoff,
        now: datetime,
        exc: BaseException,
        *,
        event: str,
        level: str = "warning",
    ) -> None:
        delay = backoff.fail(now)
        self.health.source_error(source, now, describe_error(exc), backoff.next_retry_at)
        fields = {
            "errorType": type(exc).__name__,
            "error": str(exc)[:500],
            "consecutiveFailures": backoff.failures,
            "retryInSeconds": round(delay, 1),
            "nextRetryAt": iso_utc(backoff.next_retry_at),
        }
        if level == "error":
            self.log.error(event, **fields)
        else:
            self.log.warning(event, **fields)

    def _refresh_radius(self, now: datetime) -> dict[str, RadAcctRecord]:
        if not self._radius_backoff.ready(now):
            return self._radius_cache
        try:
            records = self.radius.fetch_accounting(
                self.config.radius_stop_lookback_seconds
            )
        except Exception as exc:  # noqa: BLE001 - driver/parse failures
            delay = self._radius_backoff.fail(now)
            message = describe_error(exc)
            self.health.source_error("mariadb", now, message, self._radius_backoff.next_retry_at)
            self.log.warning(
                "mariadb_accounting_failed",
                error=message,
                consecutiveFailures=self._radius_backoff.failures,
                retryInSeconds=round(delay, 1),
                nextRetryAt=iso_utc(self._radius_backoff.next_retry_at),
            )
            return self._radius_cache
        self._radius_cache = records
        self._radius_backoff.success()
        self.health.source_ok("mariadb", now)
        self.log.debug("mariadb_accounting_loaded", sessions=len(records))
        return records

    def _refresh_assets(self, now: datetime) -> None:
        if self._assets_next_at is not None and now < self._assets_next_at:
            return
        if not self._radius_backoff.ready(now):
            # Same server as accounting; avoid a second failure storm.
            return
        try:
            assets = self.radius.fetch_assets()
        except Exception as exc:  # noqa: BLE001
            retry_seconds = min(120.0, self.config.asset_refresh_seconds)
            self._assets_next_at = now + timedelta(seconds=retry_seconds)
            message = describe_error(exc)
            self.health.set_assets_error(now, message)
            self.log.warning(
                "asset_refresh_failed",
                error=message,
                retryInSeconds=round(retry_seconds, 1),
            )
            return
        self._assets = assets
        self._assets_next_at = now + timedelta(seconds=self.config.asset_refresh_seconds)
        self.health.set_assets_ok(now, len(assets))
        self.log.info("assets_loaded", assets=len(assets))

    # ------------------------------------------------------------- reconcile

    def _after_reconcile(
        self,
        sessions: list[PortalSession],
        radius_map: dict[str, RadAcctRecord],
        result: ReconcileResult,
        now: datetime,
    ) -> None:
        for transition in result.transitions:
            record = transition.record
            fields = {
                "sessionId": record.session_id,
                "clientIp": record.client_ip,
                "account": record.account,
                "principalType": record.principal_type,
                "authMethod": record.auth_method,
                "startTs": iso_utc(record.start_ts),
                "endTs": iso_utc(record.end_ts) if record.end_ts else None,
                "endReason": record.end_reason or None,
                "bytesIn": record.bytes_in,
                "bytesOut": record.bytes_out,
            }
            if transition.kind == TRANSITION_ENDED:
                self.log.info("session_ended", **fields)
            elif transition.kind == TRANSITION_STARTED:
                self.log.info("session_started", **fields)
            else:
                self.log.debug("session_updated", **fields)

        device_sessions = 0
        mapped_sessions = 0
        recent: list[dict[str, Optional[str]]] = []
        for session in sessions:
            radius = lookup_radius(radius_map, session.session_id)
            account, principal_type = resolve_identity(
                session.user_name, radius.user_name if radius is not None else ""
            )
            if principal_type != PRINCIPAL_DEVICE:
                continue
            device_sessions += 1
            radius_mac = ""
            if radius is not None and is_mac_like(radius.calling_station):
                radius_mac = radius.calling_station.lower()
            mac = normalize_mac(session.mac or radius_mac)
            asset = self._assets.get(mac) if mac else None
            if asset is not None:
                mapped_sessions += 1
            if len(recent) < 10:
                recent.append(
                    {
                        "sessionId": session.session_id,
                        "mac": mac or None,
                        "assetId": asset.asset_id if asset else None,
                        "owner": asset.owner if asset else None,
                        "department": asset.department if asset else None,
                        "observedAt": iso_utc(now),
                    }
                )
            signature = (
                asset.asset_id if asset else None,
                asset.owner if asset else None,
                asset.department if asset else None,
            )
            log_key = mac or session.session_id
            if self._logged_mappings.get(log_key) == signature:
                continue
            self._logged_mappings[log_key] = signature
            fields = {
                "sessionId": session.session_id,
                "mac": mac or None,
                "account": account,
                "principalType": PRINCIPAL_DEVICE,
                "clientIp": session.ips[0] if session.ips else None,
                "assetId": signature[0],
                "owner": signature[1],
                "department": signature[2],
            }
            if asset is not None:
                self.log.info("asset_mapping", **fields)
            else:
                self.log.info("asset_unmapped", **fields)

        if len(self._logged_mappings) > 5000:
            self._logged_mappings.clear()
        self.health.set_device_snapshot(
            device_sessions=device_sessions,
            mapped_device_sessions=mapped_sessions,
            recent=recent,
        )

    # ------------------------------------------------------------ ClickHouse

    def _ensure_state_loaded(self, now: datetime) -> bool:
        if self._state_loaded:
            return True
        if not self._ch_backoff.ready(now):
            return False
        try:
            self.sink.connect()
            max_updated_ms = self.sink.max_updated_ms()
        except SinkError as exc:
            delay = self._ch_backoff.fail(now)
            self.health.source_error("clickhouse", now, str(exc), self._ch_backoff.next_retry_at)
            self.log.warning(
                "clickhouse_state_load_failed",
                error=str(exc)[:500],
                consecutiveFailures=self._ch_backoff.failures,
                retryInSeconds=round(delay, 1),
                nextRetryAt=iso_utc(self._ch_backoff.next_retry_at),
            )
            return False

        self.clock.seed(max_updated_ms)
        if max_updated_ms > int(now.timestamp() * 1000) + 60000:
            self.log.warning(
                "clickhouse_updated_ms_ahead",
                maxUpdatedMs=max_updated_ms,
                note="previous collector clock was ahead; versions stay monotonic",
            )
        try:
            open_rows = self.sink.load_open_sessions()
        except SinkError as exc:
            # The table is reachable (max() worked) but the FINAL scan failed.
            # Proceed without startup dedupe rather than blocking writes.
            self._state_loaded = True
            self._ch_backoff.success()
            self.health.source_ok("clickhouse", now)
            self.log.warning(
                "clickhouse_open_rows_unavailable",
                error=str(exc)[:500],
                maxUpdatedMs=max_updated_ms,
            )
            return True

        seeded = self.reconciler.seed_open_rows(open_rows)
        self._state_loaded = True
        self._ch_backoff.success()
        self.health.source_ok("clickhouse", now)
        self.log.info(
            "clickhouse_state_loaded",
            openSessions=len(open_rows),
            seededStates=seeded,
            maxUpdatedMs=max_updated_ms,
        )
        return True

    def flush(self, now: datetime) -> None:
        if not self.reconciler.has_pending:
            return
        if not self._ensure_state_loaded(now):
            return
        if not self._ch_backoff.ready(now):
            return
        batch = self.reconciler.pending_snapshot(self.config.flush_batch_size)
        if not batch:
            return
        rows: list[tuple[object, ...]] = []
        for _key, record in batch:
            updated_ms = self.clock.next()
            rows.append(record.as_insert_row(ms_to_datetime(updated_ms), updated_ms))
        try:
            self.sink.insert(rows)
        except SinkError as exc:
            delay = self._ch_backoff.fail(now)
            self.health.source_error("clickhouse", now, str(exc), self._ch_backoff.next_retry_at)
            self.log.warning(
                "clickhouse_insert_failed",
                rows=len(rows),
                pendingWrites=self.reconciler.pending_count,
                error=str(exc)[:500],
                consecutiveFailures=self._ch_backoff.failures,
                retryInSeconds=round(delay, 1),
                nextRetryAt=iso_utc(self._ch_backoff.next_retry_at),
            )
            return
        for key, record in batch:
            self.reconciler.ack(key, record)
        self._ch_backoff.success()
        self.health.source_ok("clickhouse", now)
        self.log.debug(
            "clickhouse_flushed",
            rows=len(rows),
            pendingWrites=self.reconciler.pending_count,
        )


def main() -> int:
    try:
        config = Config.from_env()
    except ConfigError as exc:
        print(
            json.dumps(
                {
                    "ts": iso_utc(),
                    "level": "error",
                    "event": "config_invalid",
                    "error": str(exc),
                },
                ensure_ascii=False,
            ),
            flush=True,
        )
        return 2

    logger = JsonLogger(config.log_level)
    collector = Collector(config, logger)

    def _handle_signal(signum: int, _frame: object) -> None:
        logger.info("signal_received", signal=int(signum))
        collector.request_stop()

    signal.signal(signal.SIGTERM, _handle_signal)
    signal.signal(signal.SIGINT, _handle_signal)
    collector.run()
    return 0
