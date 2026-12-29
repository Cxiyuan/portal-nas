# Web API contract (v1)

All endpoints are same-origin Next.js route handlers, protected by a custom jose JWT session cookie (`audit_session`).
Browser never talks to ClickHouse or MariaDB directly.

## Auth / users

- `POST /api/auth/login` — username/password login; sets HttpOnly `audit_session`.
- `POST /api/auth/logout` — clears the session cookie.
- `GET /api/me` — current user + role (`admin` | `auditor`).
- UI users live in MariaDB `audit_ui.users`; password hash bcryptjs.
- Seed admin from `ADMIN_USER` / `ADMIN_PASSWORD` on first boot.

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

`topDomains` counts only successful HTTP `Host` values, established TLS `SNI` values, and observed QUIC `SNI` values (one count per successful HTTP request, established TLS session, or QUIC handshake); DNS qnames are never counted. `topIps` aggregates the actual `server_ip` of those connections.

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

`GET /api/events?type=dns|tls|http|quic&account=&ip=&domain=&q=&from=&to=&page=&pageSize=&order=desc`

`zeek_conn` is stored for future use; it is not read by the current events API/UI. Session byte context comes from `auth_sessions`/RADIUS.

`domain` matches DNS qname, TLS/QUIC SNI, HTTP host.
`q` is a free-text keyword over host/qname/uri/user_agent.
Each item contains account enrichment:

```json
{
  "ts": "...", "type": "dns", "account": "alice", "ip": "192.0.2.31",
  "host": "example.com", "target": "example.com", "detail": "A",
  "uid": "...", "communityId": "..."
}
```

Unmapped events have `account: null`, `identityStatus: "unmapped"`.

## Account detail

`GET /api/accounts/{account}?range=7d`

```json
{
  "account": "alice",
  "ips": [{ "ip": "192.0.2.31", "first": "...", "last": "...", "sessions": 2 }],
  "topDomains": [{ "domain": "example.com", "count": 123 }],
  "eventCounts": { "dns": 1000, "tls": 500, "http": 2, "quic": 80 },
  "sessions": []
}
```

`topDomains` uses the same connection-based definition as Overview (successful HTTP Host, established TLS SNI, observed QUIC SNI).

## Admin: RADIUS users

- `GET /api/admin/radius-users?q=&page=`
- `POST /api/admin/radius-users` — create `radcheck` + `radreply`
- `PUT /api/admin/radius-users/{username}` — update password/timeouts
- `DELETE /api/admin/radius-users/{username}`

Password input is write-only; list never returns passwords.
`concurrentLimit` (1–6, nullable) sets the personal `Simultaneous-Use`
override; the list also returns `effectiveConcurrentLimit` and
`concurrentLimitSource` (`user` / `group` / `default`).

User groups use the same `concurrentLimit` field on
`/api/admin/radius-groups`; group lists return it directly. `Simultaneous-Use`
is stripped from the generic group check-attribute list and written only
through this field.

## Admin: audit log

- `GET /api/admin/audit-log?page=&pageSize=` — read-only audit trail (admin only).
- Records: login success/failure, logout, settings updates, RADIUS user CRUD, ops-agent apply actions.
- Audit write failures are no longer swallowed: the protected action fails with HTTP 500.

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
  "collector": { "ok": true, "lastPollAt": "..." },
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

## Export

`GET /api/export/events?...same filters...` → `text/csv` stream.
`GET /api/export/sessions?...` → `text/csv`.
