# Web API contract (v1)

All endpoints are same-origin Next.js route handlers, protected by a custom jose JWT session cookie (`audit_session`).
Browser never talks to ClickHouse or MariaDB directly.

## Auth / users

- `POST /api/auth/login` — username/password login; sets HttpOnly `audit_session`. Failed attempts are limited per source IP + username (8/10 min), per source IP across usernames (40/10 min when the peer address is known), and by a 300/10 min process-wide backstop; exceeding any returns 429. If the account has TOTP enabled, no session is issued yet: the response is `{"mfaRequired":true,"challengeExpiresAt":"..."}` and a signed, HttpOnly, same-site `audit_mfa` challenge cookie (5 minutes, bound to the username) is set instead.
- `POST /api/auth/mfa/verify` — body `{"code":"123456"}`. Requires the `audit_mfa` challenge cookie; accepts a 6-digit TOTP or a one-time recovery code. On success it clears the challenge cookie, sets `audit_session`, and returns `{"user":{...}}` (with `mustChangePassword` when the password step used the default password). TOTP accepts ±1 step, rejects a step already used (`mfa_last_step`), and recovery codes are consumed atomically. MFA attempts are limited per source IP + username (8/10 min) plus IP/global backstops; errors do not reveal whether an account exists.
- `GET /api/auth/mfa` — current user's MFA status: `{"enabled":true,"setupPending":false,"recoveryCodesRemaining":8,"lastAdmin":false}`.
- `POST /api/auth/mfa/setup` — body `{"currentPassword":"..."}`; requires a session and the current password. Returns `{secret, otpauthUrl, qrDataUrl}` once; the secret is stored encrypted and never placed in a JWT. Rejected when MFA is already enabled.
- `POST /api/auth/mfa/enable` — body `{"code":"123456"}`; verifies the pending secret and returns eight one-time recovery codes **once**. Only bcrypt hashes of recovery codes are stored.
- `POST /api/auth/mfa/disable` — body `{"currentPassword":"...","code":"123456|recovery-code"}`; accepts TOTP or a recovery code and clears the secret/enabled flag/recovery hashes/last step. The last enabled admin may disable MFA, but the UI shows a stronger warning.
- `POST /api/auth/change-password` — body `{"currentPassword": "...", "newPassword": "..."}`; verifies the current password, enforces at least 12 chars / not `admin123` / not the username / not all digits, updates the bcrypt hash and audit log, and re-issues the session cookie without logging the user out.
- `POST /api/auth/logout` — clears the session and MFA challenge cookies.
- `GET /api/me` — current user + role (`admin` | `auditor`).
- UI users live in MariaDB `audit_ui.users`; password hash bcryptjs. MFA columns: `totp_secret` (AES-256-GCM ciphertext), `totp_enabled`, `mfa_recovery_hashes` (JSON array of bcrypt hashes), `mfa_last_step` (replay guard).
- Seed admin from `ADMIN_USER` / `ADMIN_PASSWORD` only when `users` is empty. `ADMIN_PASSWORD` is not read after the row exists.
- An account still using the default `admin123` receives a session with `mustChangePassword: true`. Until it calls change-password, every other authenticated API returns 403 and page navigation redirects to `/change-password`; logout and `/api/me` remain available. If MFA is enabled, the second factor is completed first, then the session is forced to the change-password page.
- Every authenticated server page/API re-reads the `audit_ui.users` row, so disabling an account or downgrading its role takes effect on the next request (the edge middleware still verifies only the JWT; server layouts/APIs are authoritative). A newly promoted auditor may need to log out and back in before the middleware lets it open `/admin` pages.

## Admin: console accounts

These endpoints manage `audit_ui.users` (people who log in to this console), not FreeRADIUS users. All are admin-only, same-origin, and re-check that the caller is still an enabled admin.

- `GET /api/admin/users?q=&page=&pageSize=` — list with username, role, enabled, MFA state (`mfaEnabled`, `mfaPending`), timestamps and `self`. Never returns password hashes, TOTP secrets or recovery hashes.
- `POST /api/admin/users` — body `{"username":"...","password":"...","role":"admin|auditor"}`. Username: 1–64 chars of letters, digits, `.`, `_`, `-`. Password policy is the same as above.
- `PUT /api/admin/users/{username}` — body `{"role":"admin|auditor"}`.
- `POST /api/admin/users/{username}/enabled` — body `{"enabled":true|false}`.
- `POST /api/admin/users/{username}/reset-password` — body `{"password":"..."}`; the new password is validated but never returned or written to the audit log.
- `POST /api/admin/users/{username}/reset-mfa` — clears secret, enabled flag, recovery hashes and last step.
- Guardrails: the last enabled admin cannot be disabled or demoted (also serialized with a MariaDB advisory lock); there is no delete endpoint; admins cannot reset their own password or MFA through these routes (use `/change-password` and `/account/security`); responses signal `sessionInvalidated` when an admin disables/demotes itself so the UI can log out.
- Audit actions: `admin_user.create`, `admin_user.update`, `admin_user.enable`, `admin_user.disable`, `admin_user.reset_password`, `admin_user.reset_mfa` (never include passwords, secrets or codes). Self-service MFA writes `auth.mfa_enabled` / `auth.mfa_disabled`; login/MFA failures write `auth.login_failed` / `auth.mfa_failed`.

## Overview

`GET /api/overview?range=24h`

```json
{
  "onlineUsers": 12,
  "onlineDevices": 3,
  "activeIps": 15,
  "events": { "dns": 12345, "tls": 6789, "http": 12, "quic": 900 },
  "topDomains": [{ "domain": "example.com", "count": 123 }],
  "recentSessions": [{ "account": "alice", "ip": "192.0.2.31", "since": "..." }]
}
```

`topDomains` counts only successful HTTP `Host` values, established TLS `SNI` values, and observed QUIC `SNI` values (one count per successful HTTP request, established TLS session, or QUIC handshake); DNS qnames are never counted. `topIps` aggregates the actual `server_ip` of those connections. Both dashboard cards drill into the events page carrying the selected range; Top IP uses `/events?serverIp=<ip>&range=<range>`, Top domains uses `domain=<name>`.

## Sessions

`GET /api/sessions?state=online|history&account=&ip=&from=&to=&page=&pageSize=`

```json
{
  "items": [{
    "sessionId": "...", "account": "alice", "principalType": "user",
    "ip": "192.0.2.31", "mac": "aa:bb:cc:dd:ee:ff",
    "start": "...", "end": null, "bytesIn": 0, "bytesOut": 0,
    "authMethod": "radius", "zone": 0, "nasId": "10.44.77.254"
  }],
  "total": 1, "page": 1, "pageSize": 50
}
```

## Events

`GET /api/events?type=dns|tls|http|quic&account=&ip=&serverIp=&domain=&q=&range=24h&from=&to=&page=&pageSize=&order=desc`

`zeek_conn` is stored for future use; it is not read by the current events API/UI. Session byte context comes from `auth_sessions`/RADIUS.

- `ip` matches the **source/client** IP exactly.
- `serverIp` matches the **destination/server** IP exactly (`audit.events.server_ip`, sourced from `zeek_http`/`zeek_ssl`/`zeek_quic`; empty for DNS). The dashboard Top IP card links to `/events?serverIp=...&range=<dashboard range>`.
- `domain` matches DNS qname, TLS/QUIC SNI, HTTP host (case-insensitive substring).
- `q` is a free-text keyword over host/qname/uri/user_agent.
- `range` accepts `1h|6h|24h|7d|30d`; `from`/`to` override it with an explicit ISO range.

Each item contains account enrichment:

```json
{
  "ts": "...", "type": "dns", "account": "alice", "ip": "192.0.2.31",
  "serverIp": "", "host": "example.com", "target": "example.com",
  "detail": "A", "uid": "...", "communityId": "..."
}
```

Unmapped events have `account: null`, `identityStatus: "unmapped"`.

The pagination `total` counts the event table directly when no `account`/`identity` filter is present (no ASOF join). Account/identity counts still use the session window but project no payload columns.

## Account detail

`GET /api/accounts/{account}?range=7d`

```json
{
  "account": "alice",
  "ips": [{ "ip": "192.0.2.31", "first": "...", "last": "...", "sessions": 2 }],
  "online": {
    "count": 1,
    "ips": [
      {
        "ip": "192.0.2.31",
        "sessions": 1,
        "firstSeen": "...",
        "lastSeen": "..."
      }
    ]
  },
  "topDomains": [{ "domain": "example.com", "count": 123 }],
  "eventCounts": { "dns": 1000, "tls": 500, "http": 2, "quic": 80 },
  "sessions": []
}
```

`topDomains` uses the same connection-based definition as Overview (successful HTTP Host, established TLS SNI, observed QUIC SNI).

`online` is the current state, not the selected time range: only
`auth_sessions_current` rows with `end_ts IS NULL`, `principal_type = 'user'`,
and the exact account are included. `count` is the number of unique open
session IDs (a multi-IP session counts once); each `ips[]` item groups the
open rows by `client_ip`. `lastSeen` is the collector's `updated_ts`, not
packet activity. When the account is offline `count` is `0` and `ips` is
empty; historical IPs remain only in `ips`.

### Force disconnect

`POST /api/accounts/{account}/disconnect` (admin only, same-origin)

```json
{ "scope": "account" }
```

```json
{ "scope": "ip", "ip": "192.0.2.31" }
```

The server re-reads the account's currently open user sessions, verifies that
an IP-scoped target belongs to the account, and calls the OPNsense Captive
Portal API. OPNsense 26.7 accepts only a form `sessionId` on
`POST /api/captiveportal/session/disconnect/{zoneid}` (the path zone is
deprecated), so an IP is resolved to its current session IDs server-side. A
roaming/dual-stack session can therefore disconnect all of its IPs. Sessions
already gone from OPNsense return `terminateCause=UNKNOWN` and are reported as
`alreadyOffline`, not as an error, so retries are idempotent. The route never
writes `radacct`; the collector's existing reaper closes stale
ClickHouse/RADIUS rows on its next polls.

`200` means every targeted session is down or already offline. `207` means
some sessions failed while others succeeded. `502` means no target could be
confirmed and includes an `error` + `details`; `404` means the IP has never
belonged to the account. Successful responses have this shape:

```json
{
  "ok": true,
  "account": "alice",
  "scope": "ip",
  "ip": "192.0.2.31",
  "results": [
    {
      "ip": "192.0.2.31",
      "sessions": 1,
      "disconnectedSessions": 1,
      "alreadyOfflineSessions": 0,
      "failedSessions": 0,
      "status": "disconnected"
    }
  ],
  "disconnectedSessions": 1,
  "alreadyOfflineSessions": 0,
  "failedSessions": 0,
  "generatedAt": "..."
}
```

`status` is one of `disconnected`, `already_offline`, `partial`, `failed`,
`not_online`. Every authenticated admin request (including rejected/failed
ones) writes `account.force_disconnect` to the audit log with scope, target
IPs, counts, and per-IP results. Secrets are never returned.

> The web container (`audit-web`) must be able to reach the OPNsense base URL.
> `OPNSENSE_ZONE_ID` defaults to `0`; `OPNSENSE_VERIFY_TLS=false` is needed for
> the project's self-signed OPNsense certificate, matching the collector.

## Admin: RADIUS users

- `GET /api/admin/radius-users?q=&page=`
- `POST /api/admin/radius-users` — create `radcheck` + `radreply`
- `PUT /api/admin/radius-users/{username}` — update password/timeouts
- `DELETE /api/admin/radius-users/{username}`

Password input is write-only; list never returns passwords.
`DELETE /api/admin/radius-users/{username}` also deletes that user's
`radusergroup` memberships in the same transaction, so deleting a user cannot
leave phantom group members or make later group saves fail.

`concurrentLimit` (1–6, nullable) sets the personal `Simultaneous-Use`
override; the list also returns `effectiveConcurrentLimit` and
`concurrentLimitSource` (`user` / `group` / `default`). When a user has no
personal value and belongs to several groups, the **smallest valid 1–6 group
value** is effective (strictest limit wins); out-of-range legacy values are
ignored and `radusergroup.priority` does not affect the result.

User groups use the same `concurrentLimit` field on
`/api/admin/radius-groups`; group lists return it directly. `Simultaneous-Use`
is stripped from the generic group check-attribute list and written only
through this field. Group lists exclude members whose user row no longer
exists; group updates drop such stale members (logged via `console.warn`)
instead of returning 400, and the full replace clears the orphan
`radusergroup` rows.

## Admin: audit log

- `GET /api/admin/audit-log?page=&pageSize=` — read-only audit trail (admin only).
- Records: login success/failure (including MFA challenge/failure), logout, password changes, MFA enable/disable, console account CRUD/role/enable/disable/password-reset/MFA-reset (`admin_user.*`), settings updates, RADIUS user CRUD, asset create/update/delete/import (`asset.create`, `asset.update`, `asset.delete`, `asset.import`), account force disconnect (`account.force_disconnect`), ops-agent apply actions.
- Audit writes are best-effort: the mutation has already committed when the row is written. If the insert fails, the API still returns success and adds `X-Audit-Log: failed`; the failure is logged as structured JSON (`[audit] write failed`). Audit rows can therefore be lost during a MariaDB outage — monitor the web container log.

## Admin: assets

`audit_ui.assets` is the device ledger for printers and other non-user
devices. The session-collector reads it (`SELECT mac, asset_id, owner,
department, description`) and uses it as a device label; the web UI never
changes OPNsense. All asset endpoints are admin-only (same as the audit-log
and RADIUS admin APIs).

- `GET /api/admin/assets?q=&page=&pageSize=` — list/search by MAC, asset ID,
  owner or department. MAC input in any accepted format is matched against
  the normalized stored value.
- `POST /api/admin/assets` — create.
- `PUT /api/admin/assets/{mac}` — update; `{mac}` is the primary key and is
  immutable (delete and recreate to change a MAC).
- `DELETE /api/admin/assets/{mac}` — delete the ledger row only.
- `GET /api/admin/assets/export?scope=all|printer` — CSV export
  (`scope=all` default). `printer` emits a single `mac` column for
  `device_type = 'printer'` rows and is capped at 10000 rows
  (`X-Result-Truncated: true` when capped).
- `POST /api/admin/assets/import` — body `{"csv": "..."}`. UTF-8 CSV up to
  1 MB / 2000 data rows. The header must contain `mac` and `asset_id`; the
  optional columns are `owner`, `department`, `device_type`
  (`printer` / `other`, default `other`) and `description`. Existing MACs are
  updated, new MACs inserted. Validation is all-or-nothing: any invalid row
  returns `400` with `{ "error", "errors": [{ "line", "message" }] }` and
  writes no rows. Success returns
  `{ "ok": true, "total", "created", "updated", "errors": [] }`.

Create body:

```json
{
  "mac": "aa:bb:cc:dd:ee:ff",
  "assetId": "PRN-FLOOR2-01",
  "owner": "张三",
  "department": "财务",
  "deviceType": "printer",
  "description": "2 楼财务打印机"
}
```

MAC input accepts colons, hyphens, dots, whitespace or no separators and is
always stored as lowercase colon form (`aa:bb:cc:dd:ee:ff`); a duplicate MAC
returns `409`. `assetId` is required (max 128); `owner`/`department` max 128;
`description` max 255. Asset records contain no credentials or secrets.

**Printer zero-interaction authentication is still configured in OPNsense.**
A MAC marked `printer` must also be added to
**Services → Captive Portal → Administration → Zones → Allowed MAC
addresses**. The asset page/API does not call OPNsense; deleting an asset does
not remove the OPNsense allow-list entry.

## Admin: settings

`GET /api/admin/settings`
`PUT /api/admin/settings`

Settings are stored in MariaDB `audit_ui.settings`:
- `radius.defaultSessionTimeout`
- `radius.defaultIdleTimeout`
- `radius.interimInterval`
- `zeek.interface`
- `zeek.bpfFilter`
- `zeek.enabledLogs`
- `clickhouse.retentionDays`
- `collector.pollSeconds`
- `opnsense.baseUrl`
- `opnsense.apiKey` (secret, masked on read)
- `opnsense.apiSecret` (secret, masked on read)

Applying Zeek/collector config is delegated to `ops-agent`:

- `POST /api/admin/apply/zeek` → ops-agent writes stack config and restarts zeek
- `POST /api/admin/apply/collector` → restart collector
- `POST /api/admin/apply/clickhouse-ttl` → executes safe `ALTER TABLE ... MODIFY TTL`

## Health

`GET /api/admin/health`

```json
{
  "clickhouse": { "ok": true, "latencyMs": 3 },
  "mariadb": { "ok": true, "latencyMs": 1 },
  "zeek": { "ok": true, "lastEventAt": "..." },
  "collector": {
    "ok": true,
    "lastPollAt": "...",
    "accountingOk": true,
    "accountingLastWriteAt": "...",
    "accountingOpenRows": 10,
    "accountingMatchedSessions": 10,
    "accountingDetail": "radacct Start/Interim 写入正常"
  },
  "opsAgent": { "ok": true },
  "radius": {
    "ok": true,
    "latencyMs": 210,
    "probeReply": "Access-Reject",
    "invalidAuthenticatorCount": 0,
    "lastInvalidAuthenticatorAt": null,
    "logAvailable": true,
    "detail": "..."
  }
}
```

`collector.accountingOk` comes from the collector health file. It turns
`false` (and `collector.ok` false) when active user sessions have no matching
`radacct` rows, or their last Start/Interim write is older than
`COLLECTOR_ACCOUNTING_STALE_SECONDS`, so a broken OPNsense accounting path is
visible instead of silently disabling Simultaneous-Use.

## Export

`GET /api/export/events?...same filters...` → `text/csv` stream.
`GET /api/export/sessions?...` → `text/csv`.
