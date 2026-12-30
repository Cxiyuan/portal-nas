"""Reconcile OPNsense sessions + RADIUS accounting into auth_sessions rows.

The reconciler is pure in-memory logic: it receives the current portal view and
accounting map, and produces ``AuthSessionRecord`` updates in a pending outbox.
It never talks to the network, which keeps it unit-testable.

Key invariants:
  * one logical row per (client_ip, session_id);
  * updates are only emitted when the row content changes;
  * a session that disappears from the portal is closed after ``grace_polls``
    consecutive successful polls (protecting against one flaky API response);
  * a RADIUS stop closes the row immediately and suppresses any stale portal
    listing that still shows the session;
  * byte counters and start timestamps never move backwards for a live row.
"""

from __future__ import annotations

import logging
import re
from collections import OrderedDict
from dataclasses import dataclass, field, replace
from datetime import datetime, timedelta
from typing import Callable, Iterable, Mapping, Optional, Sequence

from .models import (
    END_REASON_IP_REMOVED,
    END_REASON_RADIUS_STOP,
    END_REASON_SESSION_EXPIRED,
    END_REASON_STALE_OPEN,
    MAC_PLACEHOLDER,
    PRINCIPAL_DEVICE,
    PRINCIPAL_USER,
    SOURCE_SESSION_API,
    AuthSessionRecord,
    PortalSession,
    RadAcctRecord,
    SessionKey,
)
from .util import (
    clamp_end_ts,
    ensure_utc,
    is_mac_like,
    text,
    truncate,
)

TRANSITION_STARTED = "started"
TRANSITION_UPDATED = "updated"
TRANSITION_ENDED = "ended"

_AUTH_METHOD_MAP = {
    "radius": "radius",
    "freeradius": "radius",
    "ldap": "ldap",
    "ldap database": "ldap",
    "local": "local",
    "local database": "local",
    "api": "api",
    "mac": "mac",
    "mab": "mab",
    "---mac---": "mac",
}


def resolve_identity(portal_user: str, radius_user: str) -> tuple[str, str]:
    """Map portal/accounting usernames to (account, principal_type).

    ``---mac---`` is OPNsense's marker for MAC-authenticated devices: keep the
    account empty and label the row as a device. An asset mapping never becomes
    an account.
    """
    portal = text(portal_user)
    radius = text(radius_user)
    if portal:
        if portal.lower() == MAC_PLACEHOLDER:
            return "", PRINCIPAL_DEVICE
        if is_mac_like(portal):
            return "", PRINCIPAL_DEVICE
        return portal[:128], PRINCIPAL_USER
    # Portal returned no username at all. Accounting may still know the login
    # (e.g. OPNsense did not populate userName); use it unless it is a MAC.
    if radius and not is_mac_like(radius) and radius.lower() != MAC_PLACEHOLDER:
        return radius[:128], PRINCIPAL_USER
    return "", PRINCIPAL_DEVICE


def map_auth_method(authenticated_via: str, principal_type: str, has_radius: bool) -> str:
    raw = " ".join(text(authenticated_via).lower().split())
    explicit = _AUTH_METHOD_MAP.get(raw)
    if explicit:
        return explicit
    if raw:
        token = re.sub(r"[^a-z0-9_.-]+", "_", raw).strip("_")
        if token:
            return token[:32]
    if principal_type == PRINCIPAL_DEVICE:
        return "mac"
    if has_radius:
        return "radius"
    return "unknown"


@dataclass(slots=True)
class _KeyState:
    record: AuthSessionRecord
    misses: int = 0
    ended: bool = False
    radius_stopped: bool = False
    never_seen: bool = False
    last_seen_at: Optional[datetime] = None


@dataclass(frozen=True, slots=True)
class Transition:
    kind: str
    key: SessionKey
    record: AuthSessionRecord


@dataclass
class ReconcileResult:
    sessions: int = 0
    active_sessions: int = 0
    session_ips: int = 0
    active_ips: int = 0
    device_sessions: int = 0
    radius_enriched: int = 0
    radius_stopped: int = 0
    started: int = 0
    updated: int = 0
    ended: int = 0
    unchanged: int = 0
    suppressed: int = 0
    pending: int = 0
    dropped_pending: int = 0
    transitions: list[Transition] = field(default_factory=list)


class Reconciler:
    def __init__(
        self,
        *,
        nas_id: str,
        grace_polls: int = 2,
        max_pending_rows: int = 20000,
        ended_retention_seconds: int = 604800,
        logger: Optional[logging.Logger] = None,
    ) -> None:
        self._nas_id = nas_id
        self._grace_polls = max(1, int(grace_polls))
        self._max_pending = max(100, int(max_pending_rows))
        self._ended_retention = timedelta(seconds=max(0, int(ended_retention_seconds)))
        self._logger = logger
        self._states: dict[SessionKey, _KeyState] = {}
        self._pending: "OrderedDict[SessionKey, AuthSessionRecord]" = OrderedDict()
        self.dropped_pending_rows = 0

    @property
    def pending_count(self) -> int:
        return len(self._pending)

    @property
    def has_pending(self) -> bool:
        return bool(self._pending)

    def seed_open_rows(self, records: Iterable[AuthSessionRecord]) -> int:
        """Seed state from ClickHouse open rows (startup or first CH recovery)."""
        added = 0
        for record in records:
            if record.end_ts is not None:
                continue
            if record.key in self._states:
                # Live state observed by this process is at least as fresh.
                continue
            self._states[record.key] = _KeyState(
                record=record,
                ended=False,
                radius_stopped=False,
                never_seen=True,
                last_seen_at=None,
            )
            added += 1
        return added

    def pending_snapshot(
        self, limit: Optional[int] = None
    ) -> list[tuple[SessionKey, AuthSessionRecord]]:
        items = list(self._pending.items())
        if limit is not None:
            items = items[: max(0, int(limit))]
        return items

    def ack(self, key: SessionKey, record: AuthSessionRecord) -> None:
        """Acknowledge a successful write; identity check keeps newer rows queued."""
        if self._pending.get(key) is record:
            del self._pending[key]

    def reconcile(
        self,
        sessions: Sequence[PortalSession],
        radius_map: Mapping[str, RadAcctRecord],
        *,
        now: datetime,
    ) -> ReconcileResult:
        now = ensure_utc(now)
        result = ReconcileResult()
        dropped_before = self.dropped_pending_rows

        current: dict[str, PortalSession] = {}
        for session in sessions:
            if session.session_id and session.session_id not in current:
                current[session.session_id] = session

        current_keys: set[SessionKey] = set()
        active_sids: set[str] = set()
        device_sids: set[str] = set()
        active_ips = 0

        for session_id in sorted(current):
            session = current[session_id]
            radius = lookup_radius(radius_map, session_id)
            if radius is not None:
                result.radius_enriched += 1
            _, principal_type = resolve_identity(
                session.user_name, radius.user_name if radius is not None else ""
            )
            if principal_type == PRINCIPAL_DEVICE:
                device_sids.add(session_id)
            stopped = radius is not None and radius.stop_ts is not None

            for client_ip in session.ips:
                key: SessionKey = (client_ip, session_id)
                current_keys.add(key)
                state = self._states.get(key)
                prior = state.record if state is not None else None
                active = _build_active_record(
                    client_ip,
                    session,
                    radius,
                    prior,
                    now=now,
                    nas_id=self._nas_id,
                )

                if stopped:
                    final = _finalize(
                        active,
                        radius.stop_ts if radius is not None else now,
                        (radius.terminate_cause if radius is not None else "")
                        or END_REASON_RADIUS_STOP,
                        now,
                    )
                    is_new = self._apply_stopped(key, state, final, now, result)
                    if is_new:
                        result.ended += 1
                        result.radius_stopped += 1
                    if state is not None:
                        state.last_seen_at = now
                        state.misses = 0
                        state.never_seen = False
                    continue

                active_sids.add(session_id)
                active_ips += 1

                if state is not None and state.ended:
                    if state.radius_stopped:
                        # RADIUS said this session ended; a lingering portal
                        # entry must not resurrect it.
                        result.suppressed += 1
                        state.last_seen_at = now
                        state.misses = 0
                        continue
                    # Reappeared after an API blip / roaming flap: reopen.
                    self._emit(key, active)
                    result.started += 1
                    result.transitions.append(Transition(TRANSITION_STARTED, key, active))
                    state.record = active
                    state.ended = False
                    state.radius_stopped = False
                    state.last_seen_at = now
                    state.misses = 0
                    state.never_seen = False
                    continue

                if state is None:
                    self._emit(key, active)
                    result.started += 1
                    result.transitions.append(Transition(TRANSITION_STARTED, key, active))
                    self._states[key] = _KeyState(
                        record=active,
                        last_seen_at=now,
                        never_seen=False,
                    )
                    continue

                if active != state.record:
                    self._emit(key, active)
                    result.updated += 1
                    result.transitions.append(Transition(TRANSITION_UPDATED, key, active))
                    state.record = active
                else:
                    result.unchanged += 1
                state.last_seen_at = now
                state.misses = 0
                state.never_seen = False

        # Absence handling. Only runs after a successful portal poll, so a
        # transient API failure can never close sessions.
        for key, state in list(self._states.items()):
            if key in current_keys or state.ended:
                continue
            state.misses += 1
            if state.misses < self._grace_polls:
                continue
            session_id = key[1]
            radius = lookup_radius(radius_map, session_id)
            if radius is not None and radius.stop_ts is not None:
                base = _refresh_from_radius(state.record, radius, self._nas_id)
                final = _finalize(
                    base,
                    radius.stop_ts,
                    radius.terminate_cause or END_REASON_RADIUS_STOP,
                    now,
                )
                radius_stopped = True
                result.radius_stopped += 1
            else:
                base = _refresh_from_radius(state.record, radius, self._nas_id)
                if session_id in current:
                    reason = END_REASON_IP_REMOVED
                elif state.never_seen:
                    reason = END_REASON_STALE_OPEN
                else:
                    reason = END_REASON_SESSION_EXPIRED
                final = _finalize(base, now, reason, now)
                radius_stopped = False
            self._emit(key, final)
            result.ended += 1
            result.transitions.append(Transition(TRANSITION_ENDED, key, final))
            state.record = final
            state.ended = True
            state.radius_stopped = radius_stopped
            state.last_seen_at = state.last_seen_at or now
            state.misses = 0

        # Late accounting Stop: a row may already have been closed by the
        # grace period before radacct recorded the stop/cause. Upgrade the
        # final row with the authoritative end time, cause and octets.
        for key, state in list(self._states.items()):
            if key in current_keys or not state.ended or state.radius_stopped:
                continue
            radius = lookup_radius(radius_map, key[1])
            if radius is None or radius.stop_ts is None:
                continue
            base = _refresh_from_radius(state.record, radius, self._nas_id)
            final = _finalize(
                base,
                radius.stop_ts,
                radius.terminate_cause or END_REASON_RADIUS_STOP,
                now,
            )
            if final != state.record:
                self._emit(key, final)
                result.updated += 1
                result.radius_stopped += 1
                result.transitions.append(Transition(TRANSITION_ENDED, key, final))
                state.record = final
            state.radius_stopped = True

        self._prune(now)

        result.sessions = len(current)
        result.active_sessions = len(active_sids)
        result.session_ips = len(current_keys)
        result.active_ips = active_ips
        result.device_sessions = len(device_sids)
        result.pending = len(self._pending)
        result.dropped_pending = self.dropped_pending_rows - dropped_before
        return result

    def _apply_stopped(
        self,
        key: SessionKey,
        state: Optional[_KeyState],
        final: AuthSessionRecord,
        now: datetime,
        result: ReconcileResult,
    ) -> bool:
        """Apply a RADIUS-stopped final row. Returns True when state was new."""
        if state is None:
            self._emit(key, final)
            result.transitions.append(Transition(TRANSITION_ENDED, key, final))
            self._states[key] = _KeyState(
                record=final,
                ended=True,
                radius_stopped=True,
                last_seen_at=now,
                never_seen=False,
            )
            return True

        if not state.ended:
            if final != state.record:
                self._emit(key, final)
                result.ended += 1
                result.radius_stopped += 1
                result.transitions.append(Transition(TRANSITION_ENDED, key, final))
                state.record = final
            state.ended = True
            state.radius_stopped = True
            return False

        if not state.radius_stopped:
            # Previously closed by absence; a later Stop arrives with a cause
            # and/or final octets. Upgrade the final row.
            if final != state.record:
                self._emit(key, final)
                result.updated += 1
                result.transitions.append(Transition(TRANSITION_ENDED, key, final))
                state.record = final
            state.radius_stopped = True
            return False

        result.suppressed += 1
        if final != state.record:
            # Final octets can still move after a stop (last interim); keep the
            # newest final row but never reopen.
            self._emit(key, final)
            result.updated += 1
            result.transitions.append(Transition(TRANSITION_ENDED, key, final))
            state.record = final
        return False

    def _emit(self, key: SessionKey, record: AuthSessionRecord) -> None:
        if key in self._pending:
            self._pending.move_to_end(key)
        self._pending[key] = record
        while len(self._pending) > self._max_pending:
            dropped_key, dropped_record = self._pending.popitem(last=False)
            self.dropped_pending_rows += 1
            if self._logger is not None:
                self._logger.error(
                    "pending_overflow_drop",
                    sessionId=dropped_key[1],
                    clientIp=dropped_key[0],
                    endReason=dropped_record.end_reason,
                    pendingRows=len(self._pending),
                )

    def _prune(self, now: datetime) -> None:
        if not self._states or self._ended_retention.total_seconds() <= 0:
            return
        cutoff = now - self._ended_retention
        for key, state in list(self._states.items()):
            if not state.ended:
                continue
            seen = state.last_seen_at or state.record.end_ts or state.record.start_ts
            if seen < cutoff:
                del self._states[key]


def lookup_radius(
    radius_map: Mapping[str, RadAcctRecord], session_id: str
) -> Optional[RadAcctRecord]:
    record = radius_map.get(session_id)
    if record is not None:
        return record
    stripped = session_id.strip()
    if stripped != session_id:
        return radius_map.get(stripped)
    return None


def select_radacct_close_targets(
    portal_session_ids: set[str],
    transitions: Sequence[Transition],
    radius_map: Mapping[str, RadAcctRecord],
    *,
    now: datetime,
    orphan_grace_seconds: int,
    nas_match: Optional[Callable[[str], bool]] = None,
) -> list[tuple[str, str, str]]:
    """Choose open radacct rows that must be closed for vanished sessions.

    Returns ``(acct_session_id, user_name, nas_ip)`` tuples for
    :meth:`RadiusClient.close_portal_absent_sessions`. Two sources are merged:

    * an ENDED transition from the reconciler with reason
      ``session_expired``/``stale_open_session`` (portal confirmed the session
      is gone) is closed immediately;
    * an open accounting row absent from the portal whose last
      Start/Interim write is older than ``orphan_grace_seconds`` is swept.
      This catches rows created while the collector was down, when there is
      no ClickHouse state to produce a transition.

    Sessions still present in the portal are never selected. A row with
    ``stop_ts`` set is already closed and is ignored. ``nas_match`` optionally
    filters accounting rows to the NAS this collector owns.
    """
    targets: dict[str, tuple[str, str, str]] = {}

    def add(session_id: str, user_name: str, nas_ip: str) -> None:
        if session_id and session_id not in portal_session_ids:
            targets.setdefault(session_id, (session_id, user_name, nas_ip))

    for transition in transitions:
        if transition.kind != TRANSITION_ENDED:
            continue
        record = transition.record
        if record.session_id in portal_session_ids:
            continue
        if record.end_reason not in (
            END_REASON_SESSION_EXPIRED,
            END_REASON_STALE_OPEN,
        ):
            continue
        accounting = lookup_radius(radius_map, record.session_id)
        if accounting is not None and accounting.stop_ts is not None:
            continue
        # Do not close a new episode that reused the same session id after this
        # portal session ended.
        if (
            accounting is not None
            and accounting.start_ts is not None
            and record.end_ts is not None
            and accounting.start_ts > record.end_ts + timedelta(seconds=1)
        ):
            continue
        user_name = accounting.user_name if accounting is not None else record.account
        nas_ip = accounting.nas_ip if accounting is not None else ""
        if (
            accounting is not None
            and nas_match is not None
            and not nas_match(nas_ip)
        ):
            continue
        # With no accounting row and no known account there is nothing safe to
        # match on; the orphan sweep below will use radacct's UserName.
        if accounting is None and not user_name:
            continue
        add(record.session_id, user_name, nas_ip)

    grace = max(0, int(orphan_grace_seconds))
    for session_id, accounting in radius_map.items():
        if accounting.stop_ts is not None:
            continue
        if session_id in portal_session_ids or session_id in targets:
            continue
        last_write = accounting.update_ts or accounting.start_ts
        if last_write is None:
            continue
        if (now - last_write).total_seconds() < grace:
            continue
        if nas_match is not None and not nas_match(accounting.nas_ip):
            continue
        add(session_id, accounting.user_name, accounting.nas_ip)

    return list(targets.values())


def _build_active_record(
    client_ip: str,
    session: PortalSession,
    radius: Optional[RadAcctRecord],
    prior: Optional[AuthSessionRecord],
    *,
    now: datetime,
    nas_id: str,
) -> AuthSessionRecord:
    effective_prior = prior
    if (
        prior is not None
        and prior.end_ts is not None
        and session.start_ts is not None
        and ensure_utc(session.start_ts) > prior.end_ts + timedelta(seconds=1)
    ):
        # The same (ip, session_id) key reappeared with a genuinely later
        # start: new episode, do not merge counters/intervals.
        effective_prior = None

    account, principal_type = resolve_identity(
        session.user_name, radius.user_name if radius is not None else ""
    )
    if (
        effective_prior is not None
        and not text(session.user_name)
        and effective_prior.principal_type == PRINCIPAL_USER
        and effective_prior.account
        and (radius is None or not text(radius.user_name))
    ):
        # Avoid flapping a known user to device because the portal briefly
        # omitted userName.
        account = effective_prior.account
        principal_type = effective_prior.principal_type

    start_ts = _resolve_start(session, radius, effective_prior, now)
    bytes_in, bytes_out = _resolve_bytes(session, radius, effective_prior)
    radius_mac = ""
    if radius is not None and is_mac_like(radius.calling_station):
        radius_mac = radius.calling_station.lower()
    mac = (
        session.mac
        or radius_mac
        or (effective_prior.mac if effective_prior is not None else "")
    )
    resolved_nas = (
        (text(radius.nas_ip) if radius is not None else "")
        or (effective_prior.nas_id if effective_prior is not None else "")
        or nas_id
    )
    auth_method = map_auth_method(
        session.authenticated_via, principal_type, radius is not None
    )
    if (
        auth_method == "unknown"
        and effective_prior is not None
        and effective_prior.auth_method
    ):
        auth_method = effective_prior.auth_method

    return AuthSessionRecord(
        session_id=session.session_id,
        account=account,
        principal_type=principal_type,
        client_ip=client_ip,
        mac=mac,
        start_ts=start_ts,
        end_ts=None,
        auth_method=auth_method,
        zone=max(0, min(65535, int(session.zone or 0))),
        nas_id=resolved_nas,
        bytes_in=bytes_in,
        bytes_out=bytes_out,
        source=SOURCE_SESSION_API,
        end_reason="",
    )


def _resolve_start(
    session: PortalSession,
    radius: Optional[RadAcctRecord],
    prior: Optional[AuthSessionRecord],
    now: datetime,
) -> datetime:
    limit = now + timedelta(seconds=300)
    portal_start = _sane_candidate(session.start_ts, limit)
    radius_start = (
        _sane_candidate(radius.start_ts, limit) if radius is not None else None
    )
    # Portal startTime is authoritative; RADIUS start is only a fallback.
    if portal_start is not None:
        start = portal_start
    elif radius_start is not None:
        start = radius_start
    elif prior is not None:
        start = prior.start_ts
    else:
        start = now

    if prior is not None:
        # Never shrink an already-recorded interval.
        start = min(start, prior.start_ts)
    if start > now:
        start = now
    return start


def _sane_candidate(value: Optional[datetime], limit: datetime) -> Optional[datetime]:
    if value is None:
        return None
    candidate = ensure_utc(value)
    if candidate.year < 2000 or candidate > limit:
        return None
    return candidate


def _resolve_bytes(
    session: PortalSession,
    radius: Optional[RadAcctRecord],
    prior: Optional[AuthSessionRecord],
) -> tuple[int, int]:
    bytes_in = max(0, int(session.bytes_in))
    bytes_out = max(0, int(session.bytes_out))
    if radius is not None:
        bytes_in = max(bytes_in, max(0, int(radius.bytes_in)))
        bytes_out = max(bytes_out, max(0, int(radius.bytes_out)))
    if prior is not None:
        bytes_in = max(bytes_in, max(0, int(prior.bytes_in)))
        bytes_out = max(bytes_out, max(0, int(prior.bytes_out)))
    return bytes_in, bytes_out


def _refresh_from_radius(
    record: AuthSessionRecord,
    radius: Optional[RadAcctRecord],
    nas_id: str,
) -> AuthSessionRecord:
    bytes_in = record.bytes_in
    bytes_out = record.bytes_out
    nas = record.nas_id
    if radius is not None:
        bytes_in = max(bytes_in, max(0, int(radius.bytes_in)))
        bytes_out = max(bytes_out, max(0, int(radius.bytes_out)))
        nas = text(radius.nas_ip) or nas
    return replace(
        record,
        bytes_in=bytes_in,
        bytes_out=bytes_out,
        nas_id=nas or nas_id,
        end_ts=None,
        end_reason="",
    )


def _finalize(
    record: AuthSessionRecord,
    end_candidate: Optional[datetime],
    reason: str,
    now: datetime,
) -> AuthSessionRecord:
    if record.start_ts > now:
        # Only possible for a seeded row written by a collector with a fast
        # clock; never emit an interval that starts in the future.
        record = replace(record, start_ts=now)
    end_ts = clamp_end_ts(end_candidate, record.start_ts, now)
    return replace(
        record,
        end_ts=end_ts,
        end_reason=truncate(reason or END_REASON_SESSION_EXPIRED, 128),
    )
