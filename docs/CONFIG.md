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
# Bootstrap admin account; only used to create the first audit_ui.users row
# when the table is empty. The documented default is accepted for the first
# login only: the UI forces a password change before any other page/API is
# available. Set a strong value for a fresh install, or change it after login.
ADMIN_USER=admin
ADMIN_PASSWORD=admin123
NEXTAUTH_URL=http://10.44.77.9
# Optional dedicated key for encrypting TOTP secrets (AES-256-GCM).
# When empty, AUTH_SECRET / NEXTAUTH_SECRET is used. Rotating either value
# makes existing TOTP secrets unreadable; affected accounts need an admin
# MFA reset. Generate with: openssl rand -hex 32
# MFA_ENCRYPTION_KEY=

# OPNsense Session API (collector)
# Bootstrap fallback only; configure the real API key/secret in the web UI
# (Admin -> Settings -> OPNsense Session API). ops-agent writes
# /root/data/stack/runtime/collector/collector.env and restarts the collector.
OPNSENSE_URL=https://10.44.77.254
OPNSENSE_API_KEY=change-me
OPNSENSE_API_SECRET=change-me
OPNSENSE_ZONE_ID=0
OPNSENSE_VERIFY_TLS=false
COLLECTOR_POLL_SECONDS=10
# Optional accounting guards (defaults shown).
# COLLECTOR_RADACCT_REAP_GRACE_SECONDS=300
# COLLECTOR_RADACCT_REAP_NAS_IP=10.44.77.254   # defaults to OPNSENSE_NAS_IP
# COLLECTOR_ACCOUNTING_STALE_SECONDS=900
# COLLECTOR_ACCOUNTING_ALERT_POLLS=6

# ops-agent
OPS_AGENT_TOKEN=change-me

# Zeek capture interface (SPAN destination)
ZEEK_INTERFACE=ens192
```

Certificate automation is intentionally out of scope for the current phase.
The OPNsense captive portal stays HTTP-only; no ACME, no self-signed portal
certificate, and no option 114 HTTPS API until a public domain + DNS-01 cert
is introduced later.

### 控制台账号与 TOTP MFA

`audit_ui.users` 是**本控制台登录账号**，与 FreeRADIUS 的 RADIUS 用户无关。
管理员在 **系统管理 → 管理员账号**（`/admin/users`）维护；任何登录用户可在
**账号菜单 → 安全设置**（`/account/security`）自助绑定 TOTP。

- 迁移：`contracts/mariadb-ui-schema.sql` 用
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS ...` 幂等增加
  `totp_secret`、`totp_enabled`、`mfa_recovery_hashes`、`mfa_last_step`；
  `deploy.sh` 每次部署都会重放该文件，无需手工迁移。
- 存储：`totp_secret` 使用 AES-256-GCM 加密（格式
  `v1.<iv>.<tag>.<ciphertext>`）；恢复码只保存 bcrypt 哈希；`mfa_last_step`
  记录已接受的最大 TOTP step，防止同一 30 秒验证码重放。
- 密钥：优先使用 `MFA_ENCRYPTION_KEY`，未设置时回退到
  `AUTH_SECRET`/`NEXTAUTH_SECRET`。更换密钥（或 `AUTH_SECRET`）会使已有
  TOTP 密钥无法解密，用户无法完成两步验证，需管理员在账号页“重置 MFA”
  后重新绑定。密钥只存在于容器环境变量，不进入 JWT、浏览器存储或日志。
- 绑定：确认当前密码 → 展示 otpauth 二维码/密钥 → 输入一次有效验证码
  → 返回 8 个恢复码（只显示一次，可复制/下载）。恢复码一次性消费。
- 登录：密码正确且 `totp_enabled=1` 时先返回 `mfaRequired` 并写入 5 分钟
  的签名 `audit_mfa` HttpOnly 挑战 cookie；TOTP（±1 step）或恢复码验证
  通过后才签发正式 `audit_session`。同一 step 不能使用两次。若密码仍是
  默认 `admin123`，**先完成 MFA，再强制修改密码**，避免仅凭密码的会话
  进入改密流程。
- 关闭/重置：用户自助关闭需当前密码 + 有效 TOTP/恢复码；最后一个启用的
  管理员也允许关闭，但页面提示风险。管理员重置他人 MFA 会清除
  secret/enabled/recovery/last step 并写审计；管理员不能通过账号页重置
  自己的密码或 MFA（应使用修改密码/安全设置）。
- 保护规则：不能禁用或降级最后一个启用的管理员（写操作通过 MariaDB
  `GET_LOCK` 串行化，避免并发绕过）；控制台账号页没有删除操作。禁用账号
  或修改角色后，后续 API/页面请求会重新读取 `audit_ui.users`，立即失效，
  无需等待 8 小时 JWT 过期。
- 注意：重置密码或 MFA **不会**撤销该账号已签发的会话（JWT 无服务端会话
  表）；如需立即阻断，请同时禁用账号。禁用后下一次请求即被拒绝。
- 新增运行依赖：`otplib`（RFC 6238 TOTP，30 秒/6 位/SHA-1）与 `qrcode`
  （服务端生成二维码 PNG data URL）。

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
The web container reads the same UI settings (or `OPNSENSE_URL` /
`OPNSENSE_API_KEY` / `OPNSENSE_API_SECRET` fallbacks) for the account
force-disconnect button, plus `OPNSENSE_ZONE_ID` (default `0`) and
`OPNSENSE_VERIFY_TLS`. It must have a network route to the OPNsense base URL.
The API key's user needs permission to run `captiveportal disconnect`
(an admin-capable key); a limited collector-only key can return HTTP 403.

OPNsense 26.7's session disconnect endpoint takes a form `sessionId`
(`POST /api/captiveportal/session/disconnect/{zoneid}`; the path zone is
deprecated). The web UI therefore maps the selected IP to the current session
IDs from `auth_sessions_current` instead of sending an `ip` parameter. An
unknown/already-removed session answers `terminateCause=UNKNOWN`, which the UI
reports as “已离线”, not as a server error. Source of truth:
`opnsense/core` `stable/26.7`
`SessionController.php` (`disconnectAction`, L88–L108) and
`scripts/captiveportal/disconnect.py` (L41–L49).

Secrets are never committed. `.env.example` contains placeholders only.

### 打印机零交互认证与资产台账

**系统管理 → 资产设备**（`/admin/assets`）维护 MariaDB `audit_ui.assets`：
`mac, asset_id, owner, department, device_type, description, updated_at`。
`device_type` 取 `printer` / `other`（默认 `other`），升级时由
`contracts/mariadb-ui-schema.sql` 中的
`ALTER TABLE assets ADD COLUMN IF NOT EXISTS device_type ...` 幂等补列。
会话采集器只读取台账做设备标签，不改变认证行为。

打印机要做到零交互认证，**仍需在 OPNsense 手动放行 MAC**：

**Services → Captive Portal → Administration → Zones → Allowed MAC addresses**

页面上的“导出打印机 MAC CSV”只导出 `device_type=printer` 的 MAC（单列，
含 `mac` 表头）；去掉表头后把 MAC 逐行粘贴到该列表并保存/应用。Web UI
**不会**调用 OPNsense 修改该配置；删除资产台账行也不会移除 OPNsense 的
放行项，需要同时在 OPNsense 侧移除，否则打印机仍会零交互上线。

CSV 导入（`POST /api/admin/assets/import`）表头至少包含 `mac,asset_id`，
可选 `owner,department,device_type,description`。文件上限 1 MB / 2000 行；
任意一行校验失败则整批不写入，并逐行报告行号和原因；已存在的 MAC 会被更新。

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

### 服务器级内存上限

`deploy/clickhouse/config.d/memory.xml` 的 `max_server_memory_usage` 不再
写死 6 GiB，而是从 `CH_SERVER_MAX_MEMORY_USAGE` 读取。`deploy.sh` 每次部署
按 `CH_MEM_LIMIT` 的 80% 计算并写回 `.env`，幂等且随内存限额变化：

| CH_MEM_LIMIT | CH_SERVER_MAX_MEMORY_USAGE（自动生成） |
|---|---|
| 3584m（测试） | 3006477107 字节（约 2.8 GiB） |
| 6g（正式 12 GB） | 5153960755 字节（约 4.8 GiB） |

直接 `docker compose up` 而未设置该变量时，compose 使用保守默认值
2147483648（2 GiB，低于 2560m 测试 cgroup）。`max_server_memory_usage_to_ram_ratio`
设为 `0.9`，避免它先于 `CH_SERVER_MAX_MEMORY_USAGE` 把上限压到 cgroup 的一半。
**进程级上限低于 cgroup 是 code 241 → HTTP 503 语义成立的前提**：若进程被
cgroup OOM-kill，容器会重启，页面看到的是连接失败而不是 503。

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
  在并发时挑一条有界 web 查询杀掉。进程内上限是
  `max_server_memory_usage`（`CH_SERVER_MAX_MEMORY_USAGE`，约 80% cgroup），
  容器 `mem_limit` 只是最后防线；只有在进程内上限内才会得到 code 241 →
  503，越过 cgroup 则会被 OOM-kill。健康检查的 ClickHouse 探针
  （`SELECT 1`、`max(events.ts)`、采集器状态推断）通过 `skipQueue` 绕开
  web 查询槽，不受重型仪表盘查询阻塞；它们仍受服务器内存上限约束。
- Zeek 写入器的 INSERT 显式带 `max_memory_usage=128MiB`、`max_threads=1`；
  collector 的 ClickHouse client 带 `max_memory_usage=128MiB`，避免写入
  流把 web 查询挤出内存预算。

### 轮询与缓存

- 运营概览、事件检索：**10 秒**自动同步；会话/认证日志 5 秒；其他数据页
  10 秒，系统设置 30 秒。
- 页面切到后台标签页或卸载时停止轮询；切回时补一次。
- 服务端对 `(filters, range, page, pageSize, order)` 做 8 秒单飞 TTL 缓存，
  多标签页/多管理员共享同一结果，减少重复 ClickHouse 查询。
- events 分页的 `total`：无 `account`/`identity` 过滤时直接对事件表
  `count()`，不做 ASOF join；有会话过滤时仍使用时间窗内 `auth_sessions`
  子查询的 join，但只投影 `account`，不再物化 payload 列。
- **已完成的 R4 验收**：2026-12-30 10 分钟 × 3 并发 × 10 秒轮询
  events/overview，共 360 请求全部 200，0 次 5xx，窗口内
  `exception_code=241` 为 0；ClickHouse/web 无 OOM、无重启；p95 1.308s、
  max 1.857s；窗口内单查询峰值内存约 96.5 MiB，ClickHouse 容器峰值约
  1.84 GiB / 3.5 GiB。多标签页/多管理员更高并发仍建议继续观察。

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

Failed logins are limited in three buckets over a 10-minute window:

| Bucket | Limit | Scope |
|---|---|---|
| Source IP + username | 8 | one account from one source |
| Source IP (all usernames) | 40 | password spraying from one source |
| Process-wide | 300 | last-resort backstop |

The global bucket is deliberately high (the old value was 60) so ordinary
typo bursts do not lock every user; it remains a last-resort cap on total
brute-force traffic. The per-IP bucket is skipped when the real peer address
is unavailable (`direct`), so it never degenerates into a global lock.

The web app is published directly on `10.44.77.9:80`; Next.js 15 does not
expose the socket peer address, so with `TRUST_PROXY=0` (default) every login
is keyed as `direct|<username>`: per-username and global buckets apply, the
per-IP bucket does not. This blocks `X-Forwarded-For` spoofing.

For per-client limits, put a trusted reverse proxy (Caddy/Nginx) in front and
set `TRUST_PROXY=1`. The app uses the **last valid hop** of
`X-Forwarded-For` (falling back to `X-Real-IP`) and ignores non-IP values.
Configure the proxy to append with `proxy_add_x_forwarded_for` (or overwrite
`X-Forwarded-For` with the peer), and never set `TRUST_PROXY=1` on a directly
exposed port.

## SELinux

CentOS 7 is enforcing. Docker runs with `selinux-enabled: true`.
Bind mounts under `/root/data/volumes` use `:Z` (private) or `:z` (shared).
`/root/data/stack` is mounted read-only where possible.
Do not use `privileged: true`; Zeek gets only `NET_RAW` and `NET_ADMIN`.
