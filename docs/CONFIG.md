# Runtime configuration

All persistent data lives under `/root/data`. The migration package contains
`stack/` only; `volumes/`, `runtime/`, and `.env` are excluded.

```text
/root/data/
  stack/                    # compose + code + config templates + scripts (packaged)
    docker-compose.yml
    .env.example
    apps/web/               # Next.js source
    zeek/                   # plugin/source + site policy
    services/session-collector/
    services/ops-agent/
    freeradius/raddb/       # generated from image, with local edits
    clickhouse/init/        # schema
    scripts/
  volumes/                  # runtime data (NOT packaged)
    mariadb/
    clickhouse/
    freeradius/log/
    nextjs/
  runtime/                  # ephemeral state (NOT packaged)
  packages/                 # migration tarballs (NOT packaged)
```

## Compose environment (`.env`)

```dotenv
TZ=Asia/Shanghai

# Application images (GHCR, built by .github/workflows/images.yml).
# Pin sha-<short> in production; latest tracks main.
WEB_IMAGE=ghcr.io/cxiyuan/portal-nas-web:latest
OPS_AGENT_IMAGE=ghcr.io/cxiyuan/portal-nas-ops-agent:latest
COLLECTOR_IMAGE=ghcr.io/cxiyuan/portal-nas-session-collector:latest
ZEEK_IMAGE=ghcr.io/cxiyuan/portal-nas-zeek:latest

# MariaDB / FreeRADIUS
MARIADB_ROOT_PASSWORD=change-me
RADIUS_DB_PASSWORD=change-me
RADIUS_SHARED_SECRET=change-me-32-hex
# Leave empty: bootstrap-freeradius.sh generates it (openssl rand -hex 32).
RADIUS_PROBE_SECRET=
# invalid Message-Authenticator window for /api/admin/health (seconds).
RADIUS_INVALID_WINDOW_SECONDS=900
OPNSENSE_NAS_IP=10.44.77.254

# ClickHouse
CH_DB=audit
CH_USER=default
CH_PASSWORD=change-me

# Web
AUTH_SECRET=change-me
# Default bootstrap account; change ADMIN_PASSWORD before production use.
ADMIN_USER=admin
ADMIN_PASSWORD=admin123
NEXTAUTH_URL=http://10.44.77.9

# OPNsense Session API (collector)
# Bootstrap fallback only; configure the real API key/secret in the web UI
# (Admin -> Settings -> OPNsense Session API). ops-agent writes
# /root/data/stack/runtime/collector/collector.env and restarts the collector.
OPNSENSE_URL=https://10.44.77.254
OPNSENSE_API_KEY=change-me
OPNSENSE_API_SECRET=change-me
OPNSENSE_ZONE_ID=0
COLLECTOR_POLL_SECONDS=10

# ops-agent
OPS_AGENT_TOKEN=change-me

# Zeek capture interface (SPAN destination)
ZEEK_INTERFACE=ens192
```

Certificate automation is intentionally out of scope for the current phase.
The OPNsense captive portal stays HTTP-only; no ACME, no self-signed portal
certificate, and no option 114 HTTPS API until a public domain + DNS-01 cert
is introduced later.

### OPNsense API key / secret

In OPNsense open **System → Access → Servers**, create an API key for the
account the collector should use, then download the generated `apikey.txt`.
The file contains two lines:

```text
key=<API key>
secret=<API secret>
```

Map them in **系统设置 → OPNsense Session API** exactly as follows:

| `apikey.txt` | Web UI field |
|---|---|
| `key=` value | **API Key（key=）** |
| `secret=` value | **API Secret（secret=）** |

Do not enter the OPNsense login password in either field. The secrets are
write-only in the UI, stored in `audit_ui.settings`, and never returned by the
API. After saving, click **保存并应用采集器** so ops-agent regenerates
`runtime/collector/collector.env` and restarts the collector.

The UI values override the `OPNSENSE_API_KEY` / `OPNSENSE_API_SECRET`
environment fallbacks. `OPNSENSE_URL=https://10.44.77.254` requires
`OPNSENSE_VERIFY_TLS=false` while OPNsense uses its self-signed certificate.

Secrets are never committed. `.env.example` contains placeholders only.

## RADIUS timeout and health checks (R2)

The 2026-12-29 incident (see `docs/QA-REMEDIATION-20261229.md`, R2) showed how a
shared-secret mismatch becomes a total captive-portal/Web GUI hang: FreeRADIUS
silently drops packets whose Message-Authenticator fails, and OPNsense held a
php-cgi worker for `timeout × retries` per login attempt (300 s × 3 = 900 s).
The following requirements close that amplification path.

### OPNsense authentication timeout ≤ 5 s

In OPNsense open **System → Access → Servers**, edit the RADIUS server used by
the captive portal, and set **Authentication Timeout** to **5 seconds or less**.
OPNsense 26.7 (`OPNsense/Auth/Radius.php`) initializes `maxRetries = 3` and
`system_authservers.php` has no `radius_retries` config mapping, so the value
is effectively fixed at 3. With a 5 s timeout the worst case per login attempt
becomes 3 × 5 s = 15 s instead of 900 s. Do not leave the old 300 s value in
place. This is a per-deployment requirement; it is not enforced by this stack.

### Local probe client (`RADIUS_PROBE_SECRET`)

`bootstrap-freeradius.sh` generates `RADIUS_PROBE_SECRET` with
`openssl rand -hex 32` when the `.env` value is empty, writes it back to `.env`
without printing it, and upserts a dedicated `nas` row:

| nasname | shortname | type | secret | description |
|---|---|---|---|---|
| `127.0.0.1` | `audit-health` | `other` | `RADIUS_PROBE_SECRET` | `audit health probe (localhost)` |

`nasname` has a unique key, so the script always deletes and re-inserts that
row (the OPNsense row is never touched). Keep the row: ops-agent uses it to send
a local `radtest` from inside the FreeRADIUS container. It is not a real NAS and
is hidden from 认证管理 → NAS 客户端; the API also refuses to edit or delete it
(`系统健康探测客户端不可修改/删除`). FreeRADIUS loads the `nas` table at startup,
so after the probe secret or row changes restart FreeRADIUS manually (bootstrap
only prints the hint; it never restarts the service).

The same bootstrap run also upserts exactly one probe account in `radcheck`:

| username | attribute | op | value |
|---|---|---|---|
| `__audit_health_probe__` | `Cleartext-Password` | `:=` | `probe-disabled-password` |

The value is intentionally different from the password `radtest` sends
(`invalid-password`), so the account exists for the SQL authorize query but the
probe always gets a stable `Access-Reject`. No `radreply` rows are created for
it, so Session/Idle/Interim limits never apply. The account is hidden from the
user-management list and cannot be created/deleted through the API.

### `/api/admin/health` radius dimension

ops-agent exposes `GET /health/radius` (Bearer token required). It runs

```text
/usr/bin/timeout 5 /usr/bin/radtest __audit_health_probe__ invalid-password 127.0.0.1 0 $RADIUS_PROBE_SECRET
```

inside the `freeradius` compose container and expects `Received Access-Reject`
within 5 s. Exit code 124/timeout, no response, `Access-Accept`,
`Access-Challenge`, `Shared secret is incorrect`, a missing
`RADIUS_PROBE_SECRET`, a missing probe account in `radcheck`, or a missing
container all mark the dimension unhealthy. After the Reject, ops-agent opens
the radius DB and requires a **new** `radpostauth` row for the probe account
with `reply = Access-Reject`; this proves the SQL post-auth path actually ran,
not just that FreeRADIUS replied. Probe rows older than 7 days are deleted
opportunistically (at most once per day).
It also tails the last 5000 lines of `radius.log` (read-only mount
`volumes/freeradius/log` → `/host/freeradius-log`) and counts
`invalid Message-Authenticator` lines within the last
`RADIUS_INVALID_WINDOW_SECONDS` seconds (default `900` = 15 minutes). A
non-zero count turns the FreeRADIUS card on 系统健康 red — this is the direct
symptom of an OPNsense/nas.secret mismatch. A missing log sets
`logAvailable=false` but does not fail the probe itself.

`ok = probe reply ok AND fresh radpostauth row AND invalidAuthenticatorCount == 0`.
Results are cached inside
ops-agent for 10 s (`checkedAt` unchanged while cached) so the health page's
15 s polling and concurrent viewers cannot flood `radtest`. The probe secret is
never logged or returned; only the short `probeReply` marker is exposed.

Negative DB test (no gateway change): recreate only ops-agent with a
nonexistent radius database, call the endpoint, then recreate it normally.

```bash
cd /root/data/stack/deploy
RADIUS_DB_NAME=radius_missing docker compose up -d --no-deps ops-agent
# call /health/radius from the web container or the ops-agent container;
# expect ok=false, probeReply=db-error
docker compose up -d --no-deps ops-agent
```

Post-auth write failure test (optional; proves the `radpostauth` criterion, not
just the reply). FreeRADIUS caches SQL connections, so revoke privileges and
restart it to force fresh connections:

```bash
cd /root/data/stack/deploy
set -a; . ./.env; set +a
docker exec audit-mariadb mysql -uroot -p"$MARIADB_ROOT_PASSWORD" -e "
  REVOKE INSERT ON radius.* FROM 'radius'@'%';
  REVOKE INSERT ON radius.radpostauth FROM 'radius'@'%';
  FLUSH PRIVILEGES;"
docker restart audit-freeradius
# wait for healthy, then wait 10 s for the health cache; expect
# ok=false, probeReply=postauth-missing, error=radpostauth 未新增本次探测记录
docker exec audit-mariadb mysql -uroot -p"$MARIADB_ROOT_PASSWORD" -e "
  GRANT INSERT ON radius.* TO 'radius'@'%';
  GRANT INSERT ON radius.radpostauth TO 'radius'@'%';
  FLUSH PRIVILEGES;"
docker restart audit-freeradius
```

Because of the 10 s single-flight cache, acceptance checks must be at least
10 s apart; a second call inside the window keeps the old `checkedAt` and does
not insert a new `radpostauth` row.

## R4：审计查询内存与轮询

夜间压测确认 `/api/events`、`/api/overview` 的偶发 500 是 ClickHouse
`MEMORY_LIMIT_EXCEEDED (code 241)`：多条 24h 事件查询与 Zeek/collector
写入并发时，服务器级内存跟踪器选择一条 web 查询终止。当前处理：

### 内存分配

测试机 2560m 在 3 会话/10 秒压测下仍会出现 code 241，故测试机使用
`CH_MEM_LIMIT=3584m`；正式 12 GB 使用 6g。

| 主机 | ClickHouse | MariaDB | web | Zeek | collector | ops-agent | OS 预留 |
|---|---|---|---|---|---|---|---|
| 测试/开发 6 GB | 3584m | 512m | 512m | 768m | 192m | 128m | ~1.5 GB |
| 正式 12 GB | **6g** | **2g** | **1g** | **1g** | **512m** | **512m** | ~1.5 GB |

通过 `CH_MEM_LIMIT`、`MARIADB_MEM_LIMIT` 等 compose 变量调整；
`deploy/.env.example` 给出测试默认值和正式机建议。

### 单查询上限与溢写

Web 查询统一带以下 ClickHouse settings（可由 `.env` 覆盖）：

```dotenv
CH_MAX_MEMORY_USAGE=1610612736          # 1.5 GiB
CH_MAX_BYTES_BEFORE_EXTERNAL_GROUP_BY=536870912  # 512 MiB
CH_MAX_BYTES_IN_JOIN=1073741824         # 1 GiB
CH_MAX_THREADS=2
QUERY_CACHE_TTL_MS=8000                 # 5–10 s 结果缓存
```

- `max_bytes_before_external_group_by` / `..._sort` 让大聚合先落盘。
- ClickHouse 25.8 的 **ASOF JOIN 不支持 `grace_hash`**，会报
  `NOT_IMPLEMENTED`；审计查询使用 `join_algorithm='full_sorting_merge'`，
  并保留 `max_bytes_in_join` 上限。非 ASOF 查询可改用 `grace_hash`。
- `deploy/clickhouse/users.d/overcommit.xml` 将
  `memory_overcommit_ratio_denominator*` 设为 `0`，避免 overcommit tracker
  在并发时挑一条有界 web 查询杀掉；硬上限仍是容器 `mem_limit`。
- Zeek 写入器的 INSERT 显式带 `max_memory_usage=128MiB`、`max_threads=1`；
  collector 的 ClickHouse client 带 `max_memory_usage=128MiB`，避免写入
  流把 web 查询挤出内存预算。

### 轮询与缓存

- 运营概览、事件检索：**10 秒**自动同步；会话/认证日志 5 秒；其他数据页
  10 秒，系统设置 30 秒。
- 页面切到后台标签页或卸载时停止轮询；切回时补一次。
- 服务端对 `(filters, range, page, pageSize, order)` 做 8 秒单飞 TTL 缓存，
  多标签页/多管理员共享同一结果，减少重复 ClickHouse 查询。

### 错误语义

- ClickHouse `code=241` / `MEMORY_LIMIT_EXCEEDED` 映射为 **HTTP 503**，
  页面显示「查询范围过大，请缩小时间范围」，不再落通用 500。
- 其他错误仍按现有 500/400 语义。

## Ports

| Service | Port | Exposure |
|---|---|---|
| FreeRADIUS | 1812/udp, 1813/udp | bind `10.44.77.9`, allow only `10.44.77.254` via `DOCKER-USER` |
| ClickHouse | 8123, 9000 | internal network only |
| MariaDB | 3306 | internal network only |
| Web | 80 (host) → 3000 (container) | `10.44.77.9:80` or behind reverse proxy |
| ops-agent | 8080 | internal network only |
| Zeek | — | `network_mode: host`; capture interface from settings |

## Login rate limiting / trusted proxy

The web app is published directly on `10.44.77.9:80`. Next.js 15 does not
expose the socket peer address; with `TRUST_PROXY=0` (default) every login
shares the `direct` bucket: 8 failures per username per 10 minutes plus 60
failures globally per 10 minutes. This blocks `X-Forwarded-For` spoofing, but a
client can lock a username (or all logins) for 10 minutes.

For per-client limits, put a trusted reverse proxy (Caddy/Nginx) in front, make
it overwrite `X-Forwarded-For`, and set `TRUST_PROXY=1`. Never set
`TRUST_PROXY=1` on a directly exposed port.

## SELinux

CentOS 7 is enforcing. Docker runs with `selinux-enabled: true`.
Bind mounts under `/root/data/volumes` use `:Z` (private) or `:z` (shared).
`/root/data/stack` is mounted read-only where possible.
Do not use `privileged: true`; Zeek gets only `NET_RAW` and `NET_ADMIN`.
