# session-collector

Daemon that builds the account/IP timeline used for audit attribution. It polls
the OPNsense Captive Portal Session API, joins FreeRADIUS accounting
(`radius.radacct`) by `Acct-Session-Id`, resolves device assets from
`audit_ui.assets`, and writes one interval row per client IP and session to
ClickHouse `audit.auth_sessions`.

No Kafka, no Flink, no local intermediate storage. Sized for a ~30-user office
network.

```
OPNsense Session API ─┐
                      ├─ reconcile ─ updated rows ─ ClickHouse audit.auth_sessions
MariaDB radacct ──────┘                         └─ /root/data/runtime/collector.health.json
MariaDB audit_ui.assets ── device labels (log/health only)
```

## Layout

```
collector/
  config.py            env parsing/validation (secrets hidden from repr/logs)
  opnsense.py          Session API client + tolerant payload parsing
  radius.py            radacct + audit_ui.assets access (PyMySQL)
  clickhouse_sink.py   state load / batched inserts
  reconcile.py         session lifecycle, identity rules, pending outbox
  health.py            atomic health file
  main.py              daemon loop, backoff, flush, signals
  util.py              normalization, monotonic clock, backoff
  healthcheck.py       container HEALTHCHECK
tests/test_collector.py
```

## Configuration

Required:

| Variable | Meaning |
|---|---|
| `OPNSENSE_URL` | e.g. `https://10.44.77.254` (path prefix allowed, no trailing slash needed) |
| `OPNSENSE_API_KEY` | API key (Basic auth username) |
| `OPNSENSE_API_SECRET` | API secret (Basic auth password) |
| `MARIADB_HOST` | MariaDB host |
| `MARIADB_USER` | user with `SELECT, UPDATE` on `radius.radacct` and `SELECT` on `audit_ui.assets` (UPDATE is used only to close portal-absent open rows; `AcctStopTime IS NULL` is always required) |
| `CH_HOST` | ClickHouse host |

Defaults:

| Variable | Default | Notes |
|---|---|---|
| `OPNSENSE_ZONE_ID` | `0` | captive portal zone in the API path |
| `OPNSENSE_VERIFY_TLS` | `true` | set `false` for a self-signed OPNsense certificate |
| `OPNSENSE_TIMEZONE` | `TZ` or `UTC` | only used when `startTime` is a naive datetime string |
| `COLLECTOR_POLL_SECONDS` | `10` | poll interval and also the base scheduling tick |
| `MARIADB_PORT` | `3306` | |
| `MARIADB_PASSWORD` | empty | |
| `MARIADB_DATABASE` | `radius` | FreeRADIUS schema; `radacct` lives here |
| `CH_PORT` | `8123` | `8123`/`8443` HTTP, `9000`/`9440` native |
| `CH_USER` | `default` | |
| `CH_PASSWORD` | empty | |
| `CH_DATABASE` | `audit` | |
| `DATA_ROOT` | `/root/data` | health file is `$DATA_ROOT/runtime/collector.health.json` |
| `ASSET_DB` | `audit_ui` | schema containing `assets` |

Optional tuning (all prefixed `COLLECTOR_`):

| Variable | Default |
|---|---|
| `COLLECTOR_HTTP_TIMEOUT_SECONDS` | `10` |
| `COLLECTOR_SESSION_GRACE_POLLS` | `2` (absent successful polls before closing a session) |
| `COLLECTOR_EMPTY_LIST_GRACE_SECONDS` | `120` (a successful but empty portal list is not authoritative until this window expires) |
| `COLLECTOR_RADIUS_STOP_LOOKBACK_SECONDS` | `86400` (recent stopped accounting rows kept for cause/end time) |
| `COLLECTOR_RADACCT_REAP_GRACE_SECONDS` | `300` (close an open `radacct` row missing from the portal only after its last Start/Interim write is this old; portal-confirmed endings close immediately) |
| `COLLECTOR_RADACCT_REAP_NAS_IP` | `OPNSENSE_NAS_IP` from compose (only close rows whose `NASIPAddress` matches; needed when `OPNSENSE_URL` is a DNS name) |
| `COLLECTOR_ACCOUNTING_STALE_SECONDS` | `900` (alert if active user sessions' radacct rows have not been written for this long; keep above `Acct-Interim-Interval=300`) |
| `COLLECTOR_ACCOUNTING_ALERT_POLLS` | `6` (consecutive polls with active sessions and zero matching radacct rows before alerting) |
| `COLLECTOR_ASSET_REFRESH_SECONDS` | `300` |
| `COLLECTOR_BACKOFF_BASE_SECONDS` / `..._MAX_SECONDS` | `5` / `300` |
| `COLLECTOR_FLUSH_BATCH_SIZE` | `500` rows per insert |
| `COLLECTOR_MAX_PENDING_ROWS` | `20000` (outbox cap during a ClickHouse outage) |
| `COLLECTOR_ENDED_RETENTION_SECONDS` | `604800` (prune ended in-memory states) |
| `COLLECTOR_MARIADB_CONNECT_TIMEOUT_SECONDS` / `..._READ_TIMEOUT_SECONDS` | `5` / `15` |
| `COLLECTOR_CH_CONNECT_TIMEOUT_SECONDS` / `COLLECTOR_CH_TIMEOUT_SECONDS` | `5` / `30` |
| `COLLECTOR_LOG_LEVEL` | `info` (`debug` is verbose) |

Secrets come from the environment only. They are marked `repr=False`, omitted
from the startup configuration log, and never written to the health file or
Health endpoint. The health file and structured logs do contain audit metadata
such as MAC addresses and asset owner/department for device sessions; protect
`/root/data/runtime` accordingly.

## Row semantics (`audit.auth_sessions`)

The collector writes exactly the contract columns; it never creates or alters
schema. Apply `contracts/clickhouse-schema.sql` first.

### One row per client IP and session

A portal session carrying several addresses (IPv6 privacy / roaming) produces
one row per `(client_ip, session_id)`. The ClickHouse sort key is
`(client_ip, session_id)`, so `ReplacingMergeTree(updated_ms)` keeps the newest
version of each. All IPs share the session's account and byte counters.

`client_ip` comes only from the Session API. RADIUS `Framed-IP-Address` is
deliberately not used: OPNsense RADIUS Accounting Start packets do not carry a
usable framed IP. Grid entries in `radacct` only enrich/close rows.

Client-controlled proxy chains are not trusted: OPNsense can copy a client
supplied `X-Forwarded-For` into `ipAddress` as an `"a, b"` chain, so a comma
separated value contributes only its last valid hop and is never split into
several IPs. A chain or malformed token sets `suspect_client_ip`, logs a
`suspect_client_ip` warning and increments `suspectClientIps` in the health
file. Several distinct valid addresses from an `ipAddresses` list (possible
IPv4+IPv6 dual stack) are all preserved but set `multi_client_ip` and
`multiClientIpSessions` instead of the tamper counter. See
`docs/QA-REMEDIATION-R3.md`.

### Identity

| Portal `userName` | RADIUS `UserName` | `account` | `principal_type` |
|---|---|---|---|
| normal username | any | portal username | `user` |
| `---mac---` | any | `''` | `device` |
| MAC-looking | any | `''` | `device` |
| empty | non-MAC | RADIUS username | `user` |
| empty | empty/MAC | `''` | `device` |

Device rows keep `account = ''` by design. MAC assets (`asset_id`, `owner`,
`department`) are resolved from `audit_ui.assets` but are only exposed in
structured logs (`asset_mapping` / `asset_unmapped`) and the health file; they
are never written into `account` and never impersonate a login. The UI can join
the MAC to the asset table for labels.

`auth_method` is derived from OPNsense `authenticated_via` (radius, ldap,
local, api, mac, mab, otherwise a sanitized token), falling back to `mac` for
device sessions and `radius` when a RADIUS row exists. `source` is
`session_api` for every row because the session/IP must exist in the portal.

### Timestamps and versions

- `start_ts`: portal `startTime` (epoch or ISO); RADIUS start is a fallback.
  Missing/invalid values fall back to the previous row's start or first-seen
  time. Starts never move later for a live key.
- `end_ts`: `NULL` while online; final row carries the stop time.
  - prefer RADIUS `AcctStopTime` when it is within `[start_ts, now]`;
  - otherwise `now` at detection;
  - always clamped so `start_ts <= end_ts <= now`.
- `updated_ts` / `updated_ms`: assigned at flush time from a monotonic
  epoch-millisecond clock. The clock is seeded with `max(updated_ms)` from
  ClickHouse before the first insert, so versions never regress across
  restarts or clock skew. `updated_ts == fromMillis(updated_ms)`.
- `bytes_in` / `bytes_out` mean client → network (upload) and network → client
  (download). OPNsense counters and RADIUS `AcctInputOctets`/`OutputOctets`
  are merged with `max()` per direction, and never decrease for a key. RADIUS
  is preferred when it carries larger final counters.
- `nas_id`: RADIUS `NASIPAddress` when known, else OPNsense host.
- `zone`: portal `zoneid`, else `OPNSENSE_ZONE_ID`.
- `end_reason` values emitted by this collector:
  `session_expired` (gone from portal), `ip_removed` (session remains but this
  IP disappeared), `stale_open_session` (open row loaded from ClickHouse but
  absent on startup polls), `radius_stop` or the RADIUS terminate cause
  (e.g. `User-Request`, `Session-Timeout`).

## Reconciliation / lifecycle

Each successful poll:

1. Fetch portal sessions; merge duplicate `sessionId` rows. A failed fetch
   (`401`, redirect, TLS, timeout, non-JSON, unexpected shape) **does not**
   reconcile and never closes sessions.
2. Fetch open `radacct` rows plus rows stopped within the lookback window,
   keyed by `AcctSessionId`. The MariaDB server's UTC offset is detected on
   every query so local `DATETIME` values are converted correctly.
3. Reconcile:
   - new `(ip, session_id)` → open row;
   - changed account/mac/start/auth/bytes → replacement row with a new
     `updated_ms`;
   - unchanged → nothing (avoids duplicate/regressive updates);
   - absent for `COLLECTOR_SESSION_GRACE_POLLS` consecutive successful polls
     → final row, `end_ts = now` (or RADIUS stop), `end_reason` as above;
   - RADIUS `AcctStopTime` present → close immediately with the terminate
     cause, even if the portal still lists the session. A lingering portal
     entry cannot resurrect a RADIUS-stopped session (suppressed in memory).
   - reappearance after an API blip (not RADIUS-stopped) reopens the interval
     instead of leaving a permanent hole.
   - a Stop observed after a row was already closed by the grace period
     upgrades that final row with the accounting end time/cause/octets.
   - a new interval is only treated as a fresh episode when its `startTime` is
     later than the previously recorded `end_ts` (guards against session-id
     reuse edge cases).
4. Close `radacct` rows for sessions that are gone from the portal:
   - a `session_expired` / `stale_open_session` ending whose session id is not
     in the portal closes the matching open row immediately;
   - an orphan sweep closes open rows absent from the portal whose last
     Start/Interim write is older than `COLLECTOR_RADACCT_REAP_GRACE_SECONDS`;
   - every UPDATE requires `AcctStopTime IS NULL` and uses the accounting
     `UserName`/`NASIPAddress` when known, and rows from another NAS are
     skipped. RADIUS-stopped rows and sessions still listed by the portal are
     never touched. This keeps FreeRADIUS `Simultaneous-Use` from counting
     permanently stale open rows.
5. Flush pending rows to ClickHouse in one insert. Pending rows are keyed by
   `(client_ip, session_id)` and coalesced to the latest version, so a long
   ClickHouse outage costs memory proportional to changed keys, not polls.
   Rows are stamped only when actually flushed, after ClickHouse state seeding.

On startup, open rows are loaded from ClickHouse (`FINAL WHERE end_ts IS
NULL`) and seeded into the reconciler. Seeded rows absent from the portal are
closed after the grace period as `stale_open_session`, so a collector restart
cannot leave sessions online forever.

## ClickHouse query assumptions (important for the UI)

`audit.auth_sessions` is `ReplacingMergeTree(updated_ms)` with
`ORDER BY (client_ip, session_id)`. Every read of current state must
deduplicate, otherwise a row and its older versions both participate in a join.

Use the provided view `audit.auth_sessions_current` (which is `SELECT * ...
FINAL`) or a `FINAL` subquery:

```sql
SELECT e.ts, e.qname, s.account, s.principal_type
FROM audit.zeek_dns e
ASOF LEFT JOIN (
    SELECT * FROM audit.auth_sessions FINAL
) s
  ON e.client_ip = s.client_ip
 AND e.ts >= s.start_ts
WHERE e.ts < coalesce(s.end_ts, now64(3));
```

Assumptions and caveats:

- **`WHERE e.ts < s.end_ts` from the architecture example drops online
  sessions**, because `end_ts IS NULL` makes the comparison `NULL`. The UI
  must use `coalesce(s.end_ts, now64(3))` (or `s.end_ts IS NULL OR ...`).
- ASOF JOIN selects, per `client_ip`, the greatest `start_ts <= event ts`.
  If intervals overlap (IP handover, grace period, roaming), the most recent
  start wins. Ending sessions can lag by up to roughly
  `pollSeconds * gracePolls`; RADIUS stops close immediately.
- Events before the first known session for an IP remain unmapped; this is
  expected, not backfilled.
- `client_ip` values are canonicalized with Python `ipaddress` (RFC 5952 IPv6,
  IPv4-mapped IPv6 converted to IPv4) to match Zeek's strings.
- A portal session with several IPs has several rows with the same
  `session_id`; do not assume `session_id` alone is unique.
- RADIUS accounting rows without a matching portal session are ignored: there
  is no trustworthy IP for them. `radacct` is enrichment, never the IP source.
- `source = 'session_api'` for all rows; `auth_method`/bytes/nas may come from
  RADIUS.

## Health file

Atomic JSON at `/root/data/runtime/collector.health.json` (derived from
`DATA_ROOT`). It is written every loop; the API can surface it as
`collector.lastPollAt` and `collector.ok`.

```json
{
  "service": "session-collector",
  "version": "1.0.0",
  "ok": true,
  "updatedAt": "2026-12-29T01:23:45.678Z",
  "lastPollAt": "2026-12-29T01:23:45.100Z",
  "lastPollAttemptAt": "2026-12-29T01:23:45.100Z",
  "lastPollDurationMs": 37,
  "pollSeconds": 10,
  "sessions": 12,
  "activeSessions": 11,
  "sessionIps": 14,
  "activeIps": 13,
  "deviceSessions": 3,
  "radiusEnrichedSessions": 10,
  "radiusStoppedSessions": 0,
  "startedRows": 0,
  "updatedRows": 2,
  "endedRows": 0,
  "suppressedRows": 0,
  "suspectClientIps": 0,
  "multiClientIpSessions": 0,
  "pendingWrites": 0,
  "opnsense": {"ok": true, "lastSuccessAt": "...", "lastError": null, "consecutiveFailures": 0, "nextRetryAt": null},
  "mariadb": {"ok": true, "...": "..."},
  "clickhouse": {"ok": true, "...": "..."},
  "accounting": {
    "ok": true, "activeSessions": 11, "matchedSessions": 10,
    "openRadacctRows": 10, "lastWriteAt": "2026-12-29T01:23:30.000Z",
    "staleAfterSeconds": 900, "detail": "radacct Start/Interim 写入正常"
  },
  "assets": {
    "ok": true, "assetsLoaded": 4, "loadedAt": "...",
    "deviceSessions": 3, "mappedDeviceSessions": 2, "unmappedDeviceSessions": 1,
    "recent": [{"sessionId": "...", "mac": "aa:bb:cc:dd:ee:ff", "assetId": "PRN-01",
                "owner": "ops", "department": "admin", "observedAt": "..."}]
  },
  "errors": [{"ts": "...", "source": "mariadb", "message": "...", "consecutiveFailures": 1}]
}
```

`ok` is true when the last OPNsense poll is fresh (≤ max(60s, 3×poll)),
OPNsense is healthy, ClickHouse is healthy, and the accounting check is not
false. MariaDB degradation is visible in its own block (portal-only rows can
still be collected) and in `errors`; an accounting failure also turns `ok`
false so the web health page flags Simultaneous-Use running without radacct.
The last 10 errors are retained; each failure also increments the source's
`consecutiveFailures` and sets `nextRetryAt`.

Logs are one JSON object per line on stdout:

```json
{"ts":"...","level":"info","event":"poll_ok","sessions":12,"started":1,"updated":2,"ended":0,"pendingWrites":0}
```

Per-session `session_started`/`session_ended`, `asset_mapping`,
`asset_unmapped` events are logged with session id/IP/MAC and asset fields.
API keys, secrets, passwords and session payloads are never logged.

## Running

The collector does not create MariaDB or ClickHouse schema. Ensure
`contracts/*.sql` are applied and grants exist:

```sql
-- MariaDB (collector user)
GRANT SELECT ON radius.radacct TO 'collector'@'%';
GRANT SELECT ON audit_ui.assets TO 'collector'@'%';

-- ClickHouse
GRANT SELECT, INSERT ON audit.auth_sessions TO collector;
```

Build/run:

```bash
cd services/session-collector
docker build -t session-collector .
docker run --rm \
  --env-file /root/data/stack/.env \
  -v /root/data:/root/data \
  session-collector
```

The compose service should join the internal network with OPNsense, MariaDB
and ClickHouse and set the environment above. With `OPNSENSE_VERIFY_TLS=false`
the TLS warning is suppressed; prefer installing the OPNsense CA for
production. The container healthcheck only fails when the health file is
missing or stale; dependency outages are reported in the file rather than
triggering restart loops.

Run the tests (no network, no databases required):

```bash
python -m unittest discover -s tests -v
```

On the deployment host, run them inside the built runtime image (the image
contains only `collector`, so mount `tests`; SELinux needs `label=disable`
and `:z`):

```bash
cd /root/data/stack/deploy
docker compose build session-collector
/root/data/stack/services/session-collector/run-tests.sh
```

Expected: all tests pass (`OK`).

## Failure handling

| Failure | Behavior |
|---|---|
| OPNsense `401`/`403` | `opnsense_auth_failed` error, exponential backoff (5→300s), no reconcile; sessions stay open; health `opnsense.ok=false` |
| Unexpected redirect (login page) | Treated as auth error; redirects are not followed, so HTML is never parsed as sessions |
| TLS verification failure | Backoff; set `OPNSENSE_VERIFY_TLS=false` for self-signed or trust the CA |
| Timeout / network error | Backoff; no session is ended while the API is unknown |
| 200 with invalid JSON / unexpected shape | Payload error, no reconcile, no mass-ending |
| Valid empty session list | After grace polls, all sessions end (`session_expired`); they reopen if they reappear |
| MariaDB down | Portal rows still written; health `mariadb.ok=false`; cached accounting kept; ends without RADIUS cause; backoff; radacct reap skipped until MariaDB recovers |
| MariaDB accepts SELECT but rejects UPDATE `radacct` | `radacct_reap_failed` warning; Close is retried on later polls; health accounting stays based on reads |
| Accounting never writes | After `COLLECTOR_ACCOUNTING_ALERT_POLLS` polls with online user sessions and no matching radacct row, health `accounting.ok=false` and collector `ok=false` (MAC/device-only sessions do not trigger this) |
| Open radacct row missing from portal | Closed immediately for a confirmed portal ending, or by the orphan sweep after `COLLECTOR_RADACCT_REAP_GRACE_SECONDS`; `AcctStopTime IS NULL` and username/NAS guards always apply |
| MariaDB local timezone | Detected per query via `TIMESTAMPDIFF`; stop times converted to UTC and clamped |
| `audit_ui.assets` missing/denied | `asset_refresh_failed`; asset mapping unavailable; session rows unaffected |
| ClickHouse down | Rows queued in memory (latest per key, cap 20k), INSERT retried with backoff; no crash |
| ClickHouse missing `auth_sessions` | Startup state load fails; flush is gated and retries; logs/health expose the error |
| ClickHouse `FINAL` load fails but `max(updated_ms)` works | Collector proceeds without startup dedupe (warning) and keeps writing |
| Collector restart | Open rows reloaded; unflushed in-memory rows are lost but re-derived from the next poll; stale portal rows close as `stale_open_session` |
| Host clock jumps backwards | `updated_ms` remains monotonic; starts/ends clamped; future `max(updated_ms)` logged |
| RADIUS stop while portal still lists | Row closed immediately; portal entry suppressed until it disappears |
| RADIUS-only session (no portal IP) | Ignored by design; count is visible indirectly in logs |
| Session ID reused with a later start | Treated as a new episode rather than merging intervals |
| Pending cap exceeded | Oldest pending rows dropped with `pending_overflow_drop` error logs (not reachable at 30 users) |

### Known edges

- `COLLECTOR_RADIUS_STOP_LOOKBACK_SECONDS` bounds stop lookup. If the
  collector restarts after that window while OPNsense still lists a
  RADIUS-stopped session, it can look active again until the portal drops it.
- OPNsense counters and RADIUS octets are assumed to share the client
  perspective; the `max()` merge is deliberately conservative.
- Naive `startTime` strings depend on `OPNSENSE_TIMEZONE` (defaults to `TZ`,
  then UTC). Epoch values, the usual case, are timezone-independent.
- MariaDB's local UTC offset is sampled on every accounting query. A stop time
  recorded exactly across a DST transition can be off by the transition
  amount; it is still clamped into `[start_ts, now]`.
- No payload/body data is collected; this service only stores identity/IP/byte
  intervals.
