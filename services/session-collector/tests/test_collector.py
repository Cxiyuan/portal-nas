"""Network-free unit tests for the session collector.

Run inside the built image or a venv with requirements installed:

    python -m unittest discover -s tests -v
"""

from __future__ import annotations

import io
import json
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

from collector.config import Config, ConfigError
from collector.health import Health
from collector.log import JsonLogger
from collector.models import (
    END_REASON_IP_REMOVED,
    END_REASON_SESSION_EXPIRED,
    END_REASON_STALE_OPEN,
    PRINCIPAL_DEVICE,
    PRINCIPAL_USER,
    SOURCE_SESSION_API,
    AuthSessionRecord,
    PortalSession,
    RadAcctRecord,
)
from collector.opnsense import (
    OpnsensePayloadError,
    _collect_ips,
    extract_session_items,
    merge_portal_sessions,
    parse_sessions_payload,
)
from collector.reconcile import Reconciler, map_auth_method, resolve_identity
from collector.util import (
    Backoff,
    MonotonicMillis,
    is_mac_like,
    normalize_ip,
    normalize_mac,
    parse_time_value,
)

UTC = timezone.utc
NOW = datetime(2026, 1, 2, 12, 0, tzinfo=UTC)


def portal_session(
    session_id: str = "s1",
    *,
    user: str = "alice",
    ips: tuple[str, ...] = ("10.0.0.10",),
    mac: str = "aa:bb:cc:dd:ee:ff",
    start: datetime | None = None,
    via: str = "RADIUS",
    bytes_in: int = 100,
    bytes_out: int = 200,
    zone: int = 0,
    suspect: bool = False,
    multi: bool = False,
) -> PortalSession:
    return PortalSession(
        session_id=session_id,
        user_name=user,
        ips=ips,
        mac=mac,
        start_ts=start or (NOW - timedelta(minutes=5)),
        bytes_in=bytes_in,
        bytes_out=bytes_out,
        packets_in=1,
        packets_out=2,
        authenticated_via=via,
        zone=zone,
        suspect_client_ip=suspect,
        multi_client_ip=multi,
    )


def radius_record(
    session_id: str = "s1",
    *,
    user: str = "alice",
    stop: datetime | None = None,
    cause: str = "",
    bytes_in: int = 0,
    bytes_out: int = 0,
) -> RadAcctRecord:
    return RadAcctRecord(
        session_id=session_id,
        user_name=user,
        nas_ip="10.44.77.254",
        calling_station="aa:bb:cc:dd:ee:ff",
        framed_ip="",
        start_ts=NOW - timedelta(minutes=6),
        update_ts=NOW - timedelta(seconds=30),
        stop_ts=stop,
        bytes_in=bytes_in,
        bytes_out=bytes_out,
        terminate_cause=cause,
    )


def seeded_record(session_id: str = "s1", ip: str = "10.0.0.10") -> AuthSessionRecord:
    return AuthSessionRecord(
        session_id=session_id,
        account="alice",
        principal_type=PRINCIPAL_USER,
        client_ip=ip,
        mac="aa:bb:cc:dd:ee:ff",
        start_ts=NOW - timedelta(minutes=10),
        end_ts=None,
        auth_method="radius",
        zone=0,
        nas_id="10.44.77.254",
        bytes_in=10,
        bytes_out=20,
        source=SOURCE_SESSION_API,
        end_reason="",
    )


def drain(reconciler: Reconciler) -> list[tuple[tuple[str, str], AuthSessionRecord]]:
    items = reconciler.pending_snapshot()
    for key, record in items:
        reconciler.ack(key, record)
    return items


class ConfigTests(unittest.TestCase):
    def test_defaults(self) -> None:
        env = {
            "OPNSENSE_URL": "https://10.44.77.254/",
            "OPNSENSE_API_KEY": "key",
            "OPNSENSE_API_SECRET": "secret",
            "MARIADB_HOST": "mariadb",
            "MARIADB_USER": "radius",
            "MARIADB_PASSWORD": "hunter2",
            "CH_HOST": "clickhouse",
        }
        config = Config.from_env(env)
        self.assertEqual(config.opnsense_url, "https://10.44.77.254")
        self.assertEqual(config.opnsense_zone_id, 0)
        self.assertTrue(config.opnsense_verify_tls)
        self.assertEqual(config.poll_seconds, 10.0)
        self.assertEqual(config.mariadb_port, 3306)
        self.assertEqual(config.mariadb_database, "radius")
        self.assertEqual(config.ch_port, 8123)
        self.assertEqual(config.ch_database, "audit")
        self.assertEqual(config.asset_db, "audit_ui")
        self.assertEqual(config.data_root, "/root/data")
        self.assertEqual(
            str(config.health_path), "/root/data/runtime/collector.health.json"
        )
        # Secrets must not leak through repr.
        self.assertNotIn("hunter2", repr(config))
        self.assertNotIn("secret", repr(config))

    def test_invalid_values(self) -> None:
        base = {
            "OPNSENSE_URL": "https://10.44.77.254",
            "OPNSENSE_API_KEY": "k",
            "OPNSENSE_API_SECRET": "s",
            "MARIADB_HOST": "db",
            "MARIADB_USER": "u",
            "CH_HOST": "ch",
        }
        with self.assertRaises(ConfigError):
            Config.from_env({**base, "OPNSENSE_URL": "ftp://x"})
        with self.assertRaises(ConfigError):
            Config.from_env({**base, "OPNSENSE_VERIFY_TLS": "maybe"})
        with self.assertRaises(ConfigError):
            Config.from_env({**base, "MARIADB_DATABASE": "radius; DROP TABLE x"})
        with self.assertRaises(ConfigError):
            Config.from_env({k: v for k, v in base.items() if k != "OPNSENSE_API_SECRET"})


class ParsingTests(unittest.TestCase):
    def test_list_payload_multi_ip(self) -> None:
        payload = [
            {
                "sessionId": "abc",
                "userName": "alice",
                "ipAddress": "10.0.0.5",
                "ipAddresses": ["10.0.0.5", "2001:DB8::5", "::ffff:10.0.0.6"],
                "macAddress": "AA-BB-CC-DD-EE-FF",
                "startTime": "1767000000",
                "bytes_in": "1234",
                "bytes_out": 5678,
                "packets_in": "9",
                "packets_out": 10,
                "authenticated_via": "RADIUS",
                "zoneid": "0",
            }
        ]
        sessions = parse_sessions_payload(payload, default_zone=0, now=NOW)
        self.assertEqual(len(sessions), 1)
        session = sessions[0]
        self.assertEqual(session.session_id, "abc")
        self.assertEqual(session.user_name, "alice")
        self.assertEqual(session.ips, ("10.0.0.5", "2001:db8::5", "10.0.0.6"))
        # Several distinct addresses (e.g. roaming/dual stack) are kept and
        # counted as multi-address, not as XFF tampering.
        self.assertFalse(session.suspect_client_ip)
        self.assertTrue(session.multi_client_ip)
        self.assertEqual(session.mac, "aa:bb:cc:dd:ee:ff")
        self.assertEqual(session.bytes_in, 1234)
        self.assertEqual(session.bytes_out, 5678)
        self.assertEqual(session.packets_in, 9)
        self.assertEqual(session.authenticated_via, "RADIUS")
        self.assertEqual(session.start_ts, datetime.fromtimestamp(1767000000, UTC))

    def test_epoch_milliseconds(self) -> None:
        payload = [{"sessionId": "m", "ipAddress": "10.0.0.7", "startTime": 1767000000000}]
        sessions = parse_sessions_payload(payload, default_zone=0, now=NOW)
        self.assertEqual(sessions[0].start_ts, datetime.fromtimestamp(1767000000, UTC))

    def test_payload_shapes(self) -> None:
        item = {"sessionId": "x", "ipAddress": "10.0.0.8"}
        self.assertEqual(len(extract_session_items({"rows": [item]})), 1)
        self.assertEqual(len(extract_session_items({"sessions": {"x": item}})), 1)
        self.assertEqual(len(extract_session_items({"x": item})), 1)
        self.assertEqual(extract_session_items([]), [])
        self.assertEqual(extract_session_items({"rows": []}), [])
        self.assertEqual(extract_session_items({"total": 0}), [])
        with self.assertRaises(OpnsensePayloadError):
            extract_session_items({"errorMessage": "Authentication Failed"})
        with self.assertRaises(OpnsensePayloadError):
            extract_session_items({})

    def test_mac_placeholder_and_bad_ips(self) -> None:
        payload = [
            {
                "sessionId": "mac",
                "userName": "---mac---",
                "ipAddresses": ["not-an-ip", "10.0.0.9"],
                "macAddress": "",
            },
            {"sessionId": "noip", "userName": "bob", "ipAddress": "garbage"},
            {"userName": "missing-id", "ipAddress": "10.0.0.10"},
        ]
        sessions = parse_sessions_payload(payload, default_zone=3, now=NOW)
        self.assertEqual([s.session_id for s in sessions], ["mac", "noip"])
        self.assertEqual(sessions[0].user_name, "---mac---")
        self.assertEqual(sessions[0].ips, ("10.0.0.9",))
        self.assertTrue(sessions[0].suspect_client_ip)
        self.assertEqual(sessions[0].zone, 3)
        self.assertEqual(sessions[1].ips, ())
        self.assertTrue(sessions[1].suspect_client_ip)
        self.assertEqual(sessions[1].zone, 3)

    def test_merge_duplicate_session_ids(self) -> None:
        first = portal_session("dup", ips=("10.0.0.1",), bytes_in=5)
        second = portal_session("dup", ips=("10.0.0.2",), bytes_in=9, mac="")
        merged = merge_portal_sessions([second, first])
        self.assertEqual(len(merged), 1)
        self.assertEqual(merged[0].ips, ("10.0.0.2", "10.0.0.1"))
        self.assertEqual(merged[0].bytes_in, 9)
        self.assertEqual(merged[0].mac, "aa:bb:cc:dd:ee:ff")

    def test_normalizers(self) -> None:
        self.assertEqual(normalize_ip("::ffff:10.0.0.1"), "10.0.0.1")
        self.assertEqual(normalize_ip("2001:DB8:0:0::1"), "2001:db8::1")
        self.assertIsNone(normalize_ip("nope"))
        self.assertEqual(normalize_mac("AA-BB-CC-DD-EE-FF"), "aa:bb:cc:dd:ee:ff")
        self.assertEqual(normalize_mac("aabbccddeeff"), "aa:bb:cc:dd:ee:ff")
        self.assertEqual(normalize_mac("a:b:c:d:e:f"), "0a:0b:0c:0d:0e:0f")
        self.assertTrue(is_mac_like("aabbccddeeff"))
        self.assertFalse(is_mac_like("---mac---"))
        self.assertFalse(is_mac_like("alice"))
        self.assertEqual(parse_time_value("0"), None)
        self.assertEqual(parse_time_value("garbage"), None)


class ClientIpTamperTests(unittest.TestCase):
    """R3: client-controlled X-Forwarded-For must not become extra sessions.

    Comma chains and malformed tokens are ``suspect`` (alerting). Several
    distinct valid addresses from an ipAddresses list are ``multi`` (possible
    IPv4+IPv6 dual stack) and are not counted as tampering.
    """

    def test_single_value_is_clean(self) -> None:
        self.assertEqual(
            _collect_ips({"ipAddress": "10.0.0.1"}), (("10.0.0.1",), False, False)
        )
        self.assertEqual(
            _collect_ips({"ipAddresses": ["10.0.0.1"]}),
            (("10.0.0.1",), False, False),
        )
        self.assertEqual(
            _collect_ips({"ipAddresses": {"0": "10.0.0.1"}}),
            (("10.0.0.1",), False, False),
        )
        self.assertEqual(_collect_ips({}), ((), False, False))

    def test_comma_chain_keeps_only_last_valid_hop(self) -> None:
        self.assertEqual(
            _collect_ips({"ipAddress": "192.0.2.99, 192.0.2.37"}),
            (("192.0.2.37",), True, False),
        )
        # Malformed tokens inside the chain must not hide the real last hop.
        self.assertEqual(
            _collect_ips({"ipAddress": "192.0.2.99, not-an-ip, 192.0.2.37"}),
            (("192.0.2.37",), True, False),
        )
        # A comma string inside ipAddresses follows the same rule.
        self.assertEqual(
            _collect_ips({"ipAddresses": ["192.0.2.99, 192.0.2.37"]}),
            (("192.0.2.37",), True, False),
        )

    def test_invalid_values_are_skipped_and_flagged(self) -> None:
        self.assertEqual(_collect_ips({"ipAddress": "not-an-ip"}), ((), True, False))
        self.assertEqual(
            _collect_ips({"ipAddresses": ["junk", "nope"]}), ((), True, False)
        )
        self.assertEqual(
            _collect_ips({"ipAddresses": ["not-an-ip", "10.0.0.9"]}),
            (("10.0.0.9",), True, False),
        )

    def test_multiple_valid_addresses_are_multi_not_suspect(self) -> None:
        self.assertEqual(
            _collect_ips({"ipAddresses": ["10.0.0.2", "2001:DB8::2"]}),
            (("10.0.0.2", "2001:db8::2"), False, True),
        )

    def test_merged_fields_dedupe_and_flag(self) -> None:
        # The same address in both fields is not suspicious.
        self.assertEqual(
            _collect_ips({"ipAddresses": ["10.0.0.5"], "ipAddress": "10.0.0.5"}),
            (("10.0.0.5",), False, False),
        )
        # A chain that ends at the trusted address is deduped but still flagged.
        self.assertEqual(
            _collect_ips(
                {"ipAddresses": ["10.0.0.5"], "ipAddress": "192.0.2.99, 10.0.0.5"}
            ),
            (("10.0.0.5",), True, False),
        )

    def test_parse_sets_flags_and_logs_truncated_warning(self) -> None:
        stream = io.StringIO()
        logger = JsonLogger("warning", stream=stream)
        forged = (
            "192.0.2.99, "
            + ", ".join(f"10.44.77.{n}" for n in range(1, 60))
            + ", 192.0.2.37"
        )
        payload = [
            {"sessionId": "xff", "userName": "alice", "ipAddress": forged},
            {"sessionId": "clean", "userName": "bob", "ipAddress": "10.0.0.8"},
        ]
        sessions = parse_sessions_payload(payload, default_zone=0, now=NOW, logger=logger)
        self.assertEqual(len(sessions), 2)
        self.assertTrue(sessions[0].suspect_client_ip)
        self.assertFalse(sessions[0].multi_client_ip)
        self.assertEqual(sessions[0].ips, ("192.0.2.37",))
        self.assertFalse(sessions[1].suspect_client_ip)
        self.assertFalse(sessions[1].multi_client_ip)

        events = [json.loads(line) for line in stream.getvalue().splitlines()]
        warnings = [event for event in events if event["event"] == "suspect_client_ip"]
        self.assertEqual(len(warnings), 1)
        self.assertEqual(warnings[0]["sessionId"], "xff")
        self.assertEqual(warnings[0]["clientIp"], "192.0.2.37")
        self.assertEqual(warnings[0]["level"], "warning")
        self.assertIn("192.0.2.99", warnings[0]["raw"])
        self.assertLessEqual(len(warnings[0]["raw"]), 200)
        self.assertFalse(
            any(event["event"] == "multi_client_ip" for event in events)
        )

    def test_parse_multi_list_is_multi_without_suspect_warning(self) -> None:
        stream = io.StringIO()
        logger = JsonLogger("debug", stream=stream)
        payload = [
            {
                "sessionId": "dual",
                "userName": "carol",
                "ipAddresses": ["10.0.0.2", "2001:db8::2"],
            }
        ]
        sessions = parse_sessions_payload(payload, default_zone=0, now=NOW, logger=logger)
        self.assertEqual(len(sessions), 1)
        self.assertFalse(sessions[0].suspect_client_ip)
        self.assertTrue(sessions[0].multi_client_ip)
        events = [json.loads(line) for line in stream.getvalue().splitlines()]
        self.assertFalse(
            any(event["event"] == "suspect_client_ip" for event in events)
        )
        multi = [event for event in events if event["event"] == "multi_client_ip"]
        self.assertEqual(len(multi), 1)
        self.assertEqual(multi[0]["level"], "debug")

    def test_merge_propagates_flags(self) -> None:
        first = portal_session("dup", suspect=True)
        second = portal_session("dup", multi=True)
        merged = merge_portal_sessions([second, first])
        self.assertEqual(len(merged), 1)
        self.assertTrue(merged[0].suspect_client_ip)
        self.assertTrue(merged[0].multi_client_ip)


class IdentityTests(unittest.TestCase):
    def test_identity_rules(self) -> None:
        self.assertEqual(resolve_identity("alice", ""), ("alice", PRINCIPAL_USER))
        self.assertEqual(resolve_identity("---mac---", ""), ("", PRINCIPAL_DEVICE))
        self.assertEqual(resolve_identity("---mac---", "alice"), ("", PRINCIPAL_DEVICE))
        self.assertEqual(resolve_identity("aabbccddeeff", "alice"), ("", PRINCIPAL_DEVICE))
        self.assertEqual(resolve_identity("", "alice"), ("alice", PRINCIPAL_USER))
        self.assertEqual(resolve_identity("", "aabbccddeeff"), ("", PRINCIPAL_DEVICE))
        self.assertEqual(resolve_identity("", ""), ("", PRINCIPAL_DEVICE))

    def test_auth_method_mapping(self) -> None:
        self.assertEqual(map_auth_method("RADIUS", PRINCIPAL_USER, True), "radius")
        self.assertEqual(map_auth_method("LDAP", PRINCIPAL_USER, True), "ldap")
        self.assertEqual(map_auth_method("Local Database", PRINCIPAL_USER, True), "local")
        self.assertEqual(map_auth_method("", PRINCIPAL_DEVICE, False), "mac")
        self.assertEqual(map_auth_method("", PRINCIPAL_USER, False), "unknown")
        self.assertEqual(map_auth_method("---mac---", PRINCIPAL_DEVICE, True), "mac")


class ClockAndBackoffTests(unittest.TestCase):
    def test_monotonic_millis(self) -> None:
        clock = MonotonicMillis(seed=10)
        first = clock.next()
        second = clock.next()
        self.assertGreater(first, 10)
        self.assertGreater(second, first)
        seeded = MonotonicMillis()
        future = int((NOW + timedelta(days=3650)).timestamp() * 1000)
        seeded.seed(future)
        self.assertGreaterEqual(seeded.next(), future + 1)

    def test_backoff(self) -> None:
        backoff = Backoff(5.0, 60.0)
        self.assertTrue(backoff.ready(NOW))
        delay = backoff.fail(NOW)
        self.assertGreater(delay, 0)
        self.assertFalse(backoff.ready(NOW))
        self.assertTrue(backoff.ready(NOW + timedelta(seconds=delay + 0.5)))
        self.assertEqual(backoff.failures, 1)
        backoff.success()
        self.assertTrue(backoff.ready(NOW))
        self.assertEqual(backoff.failures, 0)


class ReconcileTests(unittest.TestCase):
    def make_reconciler(self) -> Reconciler:
        return Reconciler(nas_id="10.44.77.254", grace_polls=2)

    def test_new_session_writes_one_row_per_ip(self) -> None:
        reconciler = self.make_reconciler()
        sessions = [portal_session(ips=("10.0.0.1", "10.0.0.2"))]
        result = reconciler.reconcile(sessions, {}, now=NOW)
        self.assertEqual(result.started, 2)
        rows = reconciler.pending_snapshot()
        self.assertEqual(len(rows), 2)
        self.assertEqual({key for key, _ in rows}, {("10.0.0.1", "s1"), ("10.0.0.2", "s1")})
        record = rows[0][1]
        self.assertEqual(record.account, "alice")
        self.assertEqual(record.principal_type, PRINCIPAL_USER)
        self.assertEqual(record.source, SOURCE_SESSION_API)
        self.assertIsNone(record.end_ts)
        self.assertEqual(record.nas_id, "10.44.77.254")
        self.assertEqual(record.auth_method, "radius")

    def test_unchanged_poll_does_not_duplicate(self) -> None:
        reconciler = self.make_reconciler()
        sessions = [portal_session()]
        reconciler.reconcile(sessions, {}, now=NOW)
        drain(reconciler)
        result = reconciler.reconcile(sessions, {}, now=NOW + timedelta(seconds=10))
        self.assertEqual(result.updated, 0)
        self.assertEqual(result.started, 0)
        self.assertEqual(result.unchanged, 1)
        self.assertEqual(reconciler.pending_count, 0)

    def test_byte_changes_update_but_regressions_are_clamped(self) -> None:
        reconciler = self.make_reconciler()
        reconciler.reconcile([portal_session(bytes_in=100, bytes_out=200)], {}, now=NOW)
        drain(reconciler)

        result = reconciler.reconcile(
            [portal_session(bytes_in=200, bytes_out=300)], {}, now=NOW + timedelta(seconds=10)
        )
        self.assertEqual(result.updated, 1)
        items = drain(reconciler)
        self.assertEqual(items[0][1].bytes_in, 200)

        result = reconciler.reconcile(
            [portal_session(bytes_in=5, bytes_out=5)], {}, now=NOW + timedelta(seconds=20)
        )
        self.assertEqual(result.updated, 0)
        self.assertEqual(result.unchanged, 1)
        self.assertEqual(reconciler.pending_count, 0)

    def test_disappearance_requires_grace_then_ends(self) -> None:
        reconciler = self.make_reconciler()
        reconciler.reconcile([portal_session()], {}, now=NOW)
        drain(reconciler)

        first = reconciler.reconcile([], {}, now=NOW + timedelta(seconds=10))
        self.assertEqual(first.ended, 0)
        self.assertEqual(reconciler.pending_count, 0)

        second_now = NOW + timedelta(seconds=20)
        second = reconciler.reconcile([], {}, now=second_now)
        self.assertEqual(second.ended, 1)
        items = drain(reconciler)
        self.assertEqual(len(items), 1)
        record = items[0][1]
        self.assertEqual(record.end_reason, END_REASON_SESSION_EXPIRED)
        self.assertEqual(record.end_ts, second_now)

    def test_radius_stop_closes_immediately_and_suppresses_reopen(self) -> None:
        reconciler = self.make_reconciler()
        stop = NOW - timedelta(minutes=1)
        radius = {"s1": radius_record(stop=stop, cause="User-Request", bytes_in=900, bytes_out=1800)}
        result = reconciler.reconcile([portal_session(bytes_in=100, bytes_out=200)], radius, now=NOW)
        self.assertEqual(result.ended, 1)
        items = drain(reconciler)
        record = items[0][1]
        self.assertEqual(record.end_ts, stop)
        self.assertEqual(record.end_reason, "User-Request")
        self.assertEqual(record.bytes_in, 900)
        self.assertEqual(record.bytes_out, 1800)

        again = reconciler.reconcile([portal_session()], radius, now=NOW + timedelta(seconds=10))
        self.assertEqual(again.suppressed, 1)
        self.assertEqual(reconciler.pending_count, 0)

    def test_radius_stop_after_portal_disappearance_uses_cause(self) -> None:
        reconciler = self.make_reconciler()
        reconciler.reconcile([portal_session()], {}, now=NOW)
        drain(reconciler)
        reconciler.reconcile([], {}, now=NOW + timedelta(seconds=10))
        stop = NOW + timedelta(seconds=15)
        radius = {"s1": radius_record(stop=stop, cause="Session-Timeout")}
        result = reconciler.reconcile([], radius, now=NOW + timedelta(seconds=20))
        self.assertEqual(result.ended, 1)
        record = drain(reconciler)[0][1]
        self.assertEqual(record.end_reason, "Session-Timeout")
        self.assertEqual(record.end_ts, stop)
        self.assertTrue(record.end_ts is not None)

    def test_late_radius_stop_upgrades_final_row(self) -> None:
        reconciler = self.make_reconciler()
        reconciler.reconcile([portal_session()], {}, now=NOW)
        drain(reconciler)
        reconciler.reconcile([], {}, now=NOW + timedelta(seconds=10))
        reconciler.reconcile([], {}, now=NOW + timedelta(seconds=20))
        self.assertEqual(drain(reconciler)[0][1].end_reason, END_REASON_SESSION_EXPIRED)

        stop = NOW + timedelta(seconds=15)
        result = reconciler.reconcile(
            [],
            {"s1": radius_record(stop=stop, cause="User-Request")},
            now=NOW + timedelta(seconds=30),
        )
        self.assertEqual(result.updated, 1)
        record = drain(reconciler)[0][1]
        self.assertEqual(record.end_reason, "User-Request")
        self.assertEqual(record.end_ts, stop)

    def test_ip_removed_is_closed_after_grace(self) -> None:
        reconciler = self.make_reconciler()
        reconciler.reconcile([portal_session(ips=("10.0.0.1", "10.0.0.2"))], {}, now=NOW)
        drain(reconciler)

        reconciler.reconcile([portal_session(ips=("10.0.0.1",))], {}, now=NOW + timedelta(seconds=10))
        self.assertEqual(reconciler.pending_count, 0)
        result = reconciler.reconcile(
            [portal_session(ips=("10.0.0.1",))], {}, now=NOW + timedelta(seconds=20)
        )
        self.assertEqual(result.ended, 1)
        key, record = drain(reconciler)[0]
        self.assertEqual(key, ("10.0.0.2", "s1"))
        self.assertEqual(record.end_reason, END_REASON_IP_REMOVED)

    def test_seeded_open_session_absent_is_closed_as_stale(self) -> None:
        reconciler = self.make_reconciler()
        self.assertEqual(reconciler.seed_open_rows([seeded_record()]), 1)
        reconciler.reconcile([], {}, now=NOW)
        self.assertEqual(reconciler.pending_count, 0)
        result = reconciler.reconcile([], {}, now=NOW + timedelta(seconds=10))
        self.assertEqual(result.ended, 1)
        record = drain(reconciler)[0][1]
        self.assertEqual(record.end_reason, END_REASON_STALE_OPEN)

    def test_seeded_row_is_not_rewritten_when_unchanged(self) -> None:
        reconciler = self.make_reconciler()
        seeded = seeded_record()
        reconciler.seed_open_rows([seeded])
        session = portal_session(start=seeded.start_ts, bytes_in=seeded.bytes_in, bytes_out=seeded.bytes_out)
        result = reconciler.reconcile([session], {}, now=NOW)
        self.assertEqual(result.started, 0)
        self.assertEqual(result.unchanged, 1)
        self.assertEqual(reconciler.pending_count, 0)

    def test_device_session_has_empty_account(self) -> None:
        reconciler = self.make_reconciler()
        reconciler.reconcile([portal_session(user="---mac---", via="")], {}, now=NOW)
        record = reconciler.pending_snapshot()[0][1]
        self.assertEqual(record.account, "")
        self.assertEqual(record.principal_type, PRINCIPAL_DEVICE)
        self.assertEqual(record.auth_method, "mac")

    def test_blank_portal_user_uses_radius_account(self) -> None:
        reconciler = self.make_reconciler()
        radius = {"s1": radius_record(user="alice")}
        reconciler.reconcile([portal_session(user="")], radius, now=NOW)
        record = reconciler.pending_snapshot()[0][1]
        self.assertEqual(record.account, "alice")
        self.assertEqual(record.principal_type, PRINCIPAL_USER)
        self.assertEqual(record.auth_method, "radius")

    def test_radius_bytes_enrichment(self) -> None:
        reconciler = self.make_reconciler()
        radius = {"s1": radius_record(bytes_in=5000, bytes_out=7000)}
        reconciler.reconcile([portal_session(bytes_in=10, bytes_out=20)], radius, now=NOW)
        record = reconciler.pending_snapshot()[0][1]
        self.assertEqual(record.bytes_in, 5000)
        self.assertEqual(record.bytes_out, 7000)

    def test_pending_coalesces_latest_state_before_flush(self) -> None:
        reconciler = self.make_reconciler()
        reconciler.reconcile([portal_session(bytes_in=10)], {}, now=NOW)
        reconciler.reconcile(
            [portal_session(bytes_in=99)], {}, now=NOW + timedelta(seconds=10)
        )
        rows = reconciler.pending_snapshot()
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0][1].bytes_in, 99)

    def test_reappearance_after_absence_reopens(self) -> None:
        reconciler = self.make_reconciler()
        reconciler.reconcile([portal_session()], {}, now=NOW)
        drain(reconciler)
        reconciler.reconcile([], {}, now=NOW + timedelta(seconds=10))
        reconciler.reconcile([], {}, now=NOW + timedelta(seconds=20))
        end_record = drain(reconciler)[0][1]
        self.assertEqual(end_record.end_reason, END_REASON_SESSION_EXPIRED)

        result = reconciler.reconcile(
            [portal_session()], {}, now=NOW + timedelta(seconds=30)
        )
        self.assertEqual(result.started, 1)
        record = drain(reconciler)[0][1]
        self.assertIsNone(record.end_ts)
        self.assertEqual(record.end_reason, "")


class HealthTests(unittest.TestCase):
    def test_health_payload_and_atomic_write(self) -> None:
        logger = JsonLogger("error", stream=io.StringIO())
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "runtime" / "collector.health.json"
            health = Health(path=path, poll_seconds=10.0, version="test", logger=logger)
            health.pulse(NOW)
            health.source_ok("opnsense", NOW)
            health.source_ok("clickhouse", NOW)
            health.record_poll(
                now=NOW,
                duration_ms=12,
                sessions=3,
                active_sessions=2,
                session_ips=4,
                active_ips=3,
                device_sessions=1,
                radius_enriched=2,
                radius_stopped=0,
                started=0,
                updated=1,
                ended=0,
                suppressed=0,
                suspect_client_ips=1,
                multi_client_ip_sessions=2,
            )
            health.set_pending(2)
            health.set_device_snapshot(
                device_sessions=1,
                mapped_device_sessions=0,
                recent=[{"sessionId": "s1", "mac": "aa:bb:cc:dd:ee:ff"}],
            )
            health.write(NOW)
            payload = json.loads(path.read_text(encoding="utf-8"))
            self.assertTrue(payload["ok"])
            self.assertEqual(payload["sessions"], 3)
            self.assertEqual(payload["suspectClientIps"], 1)
            self.assertEqual(payload["multiClientIpSessions"], 2)
            self.assertEqual(payload["pendingWrites"], 2)
            self.assertEqual(payload["lastPollAt"], "2026-01-02T12:00:00.000Z")
            self.assertEqual(payload["errors"], [])
            self.assertNotIn("password", path.read_text(encoding="utf-8").lower())

            health.source_error("mariadb", NOW, "database is down", NOW + timedelta(seconds=5))
            health.write(NOW)
            payload = json.loads(path.read_text(encoding="utf-8"))
            self.assertFalse(payload["mariadb"]["ok"])
            self.assertEqual(len(payload["errors"]), 1)
            self.assertEqual(payload["errors"][0]["source"], "mariadb")


if __name__ == "__main__":
    unittest.main()
