# 认证审计系统 Web 控制台

办公网认证审计系统的 Web 端，基于 Next.js 15 App Router、TypeScript、Tailwind CSS 3.4 与手写的 shadcn/ui 风格组件。所有数据库访问仅在服务端完成，浏览器只调用同源 Route Handler。

## 功能与页面

| 路由 | 说明 |
| --- | --- |
| `/login` | 管理员 / 审计员登录 |
| `/change-password` | 修改密码；仍使用默认密码的账号登录后强制跳转到这里 |
| `/dashboard` | 在线用户、在线设备、活跃 IP、事件统计、事件趋势、Top 域名、最近在线会话 |
| `/sessions` | 在线 / 历史会话，按账号、IP、时间过滤，分页与 CSV 导出 |
| `/events` | DNS / TLS / HTTP / QUIC 事件检索，账号归属、未关联过滤、分页与 CSV 导出 |
| `/accounts/[account]` | 账号 IP 历史、Top 域名、事件统计、时间线与关联会话 |
| `/admin/radius-users` | RADIUS 用户增删改查（`radius.radcheck` / `radreply`） |
| `/admin/settings` | RADIUS / Zeek / ClickHouse / 采集器 / OPNsense 参数；密钥掩码、写入 ops-agent |
| `/admin/health` | ClickHouse、MariaDB、Zeek、采集器、ops-agent 健康状态 |

`admin` 角色可访问系统管理；`auditor` 只能访问审计工作台。页面由 middleware 与 App Router 布局双重保护，API 在每个 Route Handler 内独立校验。

## 认证与账号

- 使用 `jose` 签发 HS256 JWT，存入 HttpOnly Cookie `audit_session`，默认有效期 8 小时。
- 使用 `bcryptjs` 校验 `audit_ui.users.password_hash`；未使用 NextAuth / Auth.js。
- 首次登录时若 `users` 表为空，且用户名/密码与 `ADMIN_USER` / `ADMIN_PASSWORD` 一致，则创建管理员账号。`ADMIN_PASSWORD` 只用于这次种子写入，之后数据库中的 bcrypt hash 才是唯一权威，修改环境变量不会改已存在账号的密码。
- 默认密码 `admin123` 仍可完成首次登录，但登录后的 JWT 带 `must_change_password` 标记：middleware 强制跳转 `/change-password`，所有需要登录的 API（除 `/api/auth/change-password`、`/api/auth/logout`、`/api/me`）返回 403，直到改密成功。改密成功后接口重新签发不带标记的 Cookie，不强制退出。
- 新密码要求至少 12 位、不能等于 `admin123` 或用户名、不能为纯数字；改密必须校验当前密码，并写 `audit_ui.audit_log`（`auth.password_changed`）。
- 用户菜单提供“修改密码”入口；已登录用户也可以自愿访问 `/change-password`。
- `docs/API.md` 中的 `POST /api/auth/[...nextauth]` 由本实现的 `POST /api/auth/login`、`POST /api/auth/change-password`、`POST /api/auth/logout` 与 `GET /api/me` 取代。
- 登录失败使用进程内速率限制（同 IP + 用户名 10 分钟 8 次）；容器重启后计数清零。
- Cookie `Secure` 属性：优先读取 `SESSION_COOKIE_SECURE`；否则根据 `NEXTAUTH_URL` / `AUTH_URL` 是否为 `https://` 推断。内网 HTTP 部署默认关闭。

## 环境变量

沿用 `deploy/docker-compose.yml` 中 web 容器的变量名：

| 变量 | 必填 | 说明 |
| --- | --- | --- |
| `AUTH_SECRET` | 是 | JWT 签名密钥；不要使用示例值 |
| `ADMIN_USER` | 是 | 首次启动初始化管理员用户名 |
| `ADMIN_PASSWORD` | 是 | 仅在 `users` 表为空时用于首次创建管理员；默认值只允许首次登录并会强制改密 |
| `SESSION_COOKIE_SECURE` | 否 | `true` / `false`；未设置时按 `NEXTAUTH_URL` 协议推断 |
| `NEXTAUTH_URL` / `AUTH_URL` | 否 | 本应用不依赖 NextAuth，仅用于推断 Cookie Secure |
| `DB_HOST` / `DB_PORT` | 否 | MariaDB 地址，默认 `mariadb:3306` |
| `DB_NAME` | 否 | UI 数据库，默认 `audit_ui` |
| `DB_USER` / `DB_PASSWORD` | 否 | 需要 `audit_ui` 与 `radius` 两个库的权限（部署脚本已授予 UI 用户） |
| `MARIADB_HOST` / `MARIADB_PORT` / `MARIADB_DATABASE` / `MARIADB_USER` / `MARIADB_PASSWORD` | 否 | `DB_*` 的兼容别名 |
| `RADIUS_DB_NAME` | 否 | FreeRADIUS 库名，默认 `radius` |
| `CLICKHOUSE_URL` | 否 | 默认 `http://clickhouse:8123` |
| `CLICKHOUSE_DB` / `CLICKHOUSE_USER` / `CLICKHOUSE_PASSWORD` | 否 | 默认 `audit` / `default` / 空；兼容 `CH_*` |
| `OPS_AGENT_URL` | 是（应用配置时） | 例如 `http://ops-agent:8080` |
| `OPS_AGENT_TOKEN` | 是（应用配置时） | Bearer Token |
| `COLLECTOR_HEALTH_FILE` | 否 | 采集器健康文件路径；默认 `/root/data/runtime/collector.health.json`。当前 compose 未把该文件挂载进 web，未挂载时退回数据库推断 |
| `TZ` | 否 | 容器时区；UI 展示固定为 `Asia/Shanghai` |

示例见 `.env.example`，仅包含占位符。

## 数据查询约定

- 事件检索使用 `audit.events` 视图（含 `server_ip`，DNS 事件为空），支持按来源 `ip`、目标 `serverIp`、类型、域名/主机过滤。分页列表先取一页事件再 `ASOF LEFT JOIN audit.auth_sessions_current` 关联账号；无 `account`/`identity` 过滤时 `total` 直接对事件表 `count()`，不做全范围 ASOF。
- 在线会话 `end_ts = NULL`；账号归属使用 `e.ts < coalesce(s.end_ts, now64(3))` 判断，不会丢失在线会话。
- 未命中会话的事件保留在结果中：`account = null`、`identityStatus = "unmapped"`，UI 显示“未关联”，支持 `identity=unmapped` 过滤。
- 设备会话 `account = ''`、`principal_type = 'device'`：会话页显示“设备 / 未关联账号”，不会伪造用户名。
- 所有会话读取均通过 `auth_sessions_current`（`FINAL`）或显式 `FINAL`，避免 ReplacingMergeTree 旧版本重复。
- 时间参数以 UTC 写入 ClickHouse，界面统一按北京时间展示；自定义时间输入按 `+08:00` 解释。
- 分页参数、枚举、时间范围均由 zod 校验；所有查询值使用 ClickHouse query params / mysql2 占位符参数化。

## 系统设置与 ops-agent

- 设置项保存在 `audit_ui.settings`，键与 `deploy/ops-agent` 的白名单一致。
- 密钥（`opnsense.apiKey` / `opnsense.apiSecret`）写入 `is_secret = 1`，读取 API 只返回 `value: null`、`configured` 与掩码，永不回显明文。
- `POST /api/admin/apply/zeek`、`/collector`、`/clickhouse-ttl` 均只调用服务器端 `OPS_AGENT_URL` + `OPS_AGENT_TOKEN`。ops-agent 直接读取数据库设置并生成运行时配置、重启容器；ClickHouse TTL 也由 ops-agent 执行，Web 不直接 ALTER。
- 设置页的“应用”按钮会先保存当前表单，再调用对应的 apply 接口；ops-agent 不在时返回中文错误信息。
- RADIUS 用户创建时若未提供超时字段，服务端使用 `radius.default*` 设置；0 / 留空表示不写入对应属性。
- 密码只写入 `radcheck`（`Cleartext-Password := ...`，PAP），列表只返回“是否已设置”，不会查询/返回密码值。

## API

| Method | Path |
| --- | --- |
| POST | `/api/auth/login`、`/api/auth/logout` |
| GET | `/api/me` |
| GET | `/api/overview?range=24h` |
| GET | `/api/sessions?state=online|history&account=&ip=&from=&to=&page=&pageSize=` |
| GET | `/api/events?type=&account=&ip=&domain=&q=&identity=&from=&to=&page=&pageSize=&order=` |
| GET | `/api/accounts/{account}?range=7d` |
| GET/POST | `/api/admin/radius-users` |
| PUT/DELETE | `/api/admin/radius-users/{username}` |
| GET/PUT | `/api/admin/settings` |
| POST | `/api/admin/apply/zeek`、`/collector`、`/clickhouse-ttl` |
| GET | `/api/admin/health` |
| GET | `/api/export/events`、`/api/export/sessions` |

导出上限：事件 50,000 行、会话 20,000 行；CSV 带 UTF-8 BOM，并对 Excel 公式注入做转义。

## 本地开发 / 构建

```bash
cd apps/web
npm install
npm run dev          # http://localhost:3000
npm run typecheck
npm run build
```

Docker 镜像使用 `node:22-alpine` 多阶段构建、`output: 'standalone'`，无原生依赖：

```bash
docker build -t audit-web apps/web
```

生产由 `deploy/docker-compose.yml` 构建，构建上下文为 `../apps/web`，无构建参数。

## 已知限制与假设

- 仓库中的 `audit.events` 视图只包含 DNS / TLS / HTTP / QUIC；`type=conn` 未在 UI 暴露。
- 账号详情最多返回 100 条关联会话；会话总数通过 `uniqExact(session_id)` 单独统计。
- 采集器健康状态在未挂载健康文件时依据 ClickHouse 会话更新时间推断，可能受空载影响；挂载 `COLLECTOR_HEALTH_FILE` 可获得准确状态。
- 密钥设置以明文存储于 MariaDB（schema 的 `is_secret` 标记），API 层永不回显；如需静态加密需数据库/运维层另行处理。
- JWT 8 小时内不校验用户禁用状态；禁用账号的既有会话到期前仍可使用。
- RADIUS 用户名以 URL 路径传递；包含 `/` 的账号无法通过账号详情页访问。
- DoH / DoT 不可见；TLS 1.3 证书链不可见。未关联事件不会在账号上线后回溯补全。
- 本仓库未执行 `npm install` / `npm run build`；Next 15、React 19 与 Recharts / lucide 等依赖版本仅按版本范围声明，首次 Docker 构建时验证解析结果。
