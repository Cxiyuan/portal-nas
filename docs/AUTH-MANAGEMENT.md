# 认证管理（FreeRADIUS）功能盘点与菜单设计

本文记录当前 FreeRADIUS 3.2.11 + MariaDB 部署实际提供的管理面，以及
Web 控制台“认证管理”菜单的归类。目标是区分三类能力：

- **已接入**：当前 Web 已有页面/API。
- **可接入**：FreeRADIUS 已安装且 SQL 查询已启用，只缺管理界面。
- **不适用**：当前部署未启用对应模块（PAP 强制门户，无 EAP/TLS、代理、IP 池）。

## 1. 当前部署形态

- NAS：OPNsense Captive Portal，zone 0，PAP。
- FreeRADIUS：`freeradius/freeradius-server:3.2.11`，SQL 模块 `rlm_sql_mysql`。
- 数据库：MariaDB 10.11，库名由 `RADIUS_DB_NAME` 指定（当前 `radius`）。
- SQL 查询：`mods-config/sql/main/mysql/queries.conf` 默认用户、组、计费、
  post-auth、Simultaneous-Use 查询均已启用。bootstrap 还会在
  `sites-available/default` 与 `inner-tunnel` 的 `session { ... }` 中启用
  `sql`，否则 `Simultaneous-Use` 检查不会执行。
- 并发在线数：FreeRADIUS 每次认证动态解析生效值（用户个人 > 用户组 >
  默认 3），范围 1–6；历史用户无需回填。
- 客户端：已改为 SQL `nas` 表（`read_clients = yes`）；`clients.conf`
  仅保留注释，OPNsense 客户端由 bootstrap 写入 `nas` 表。
- 证书/EAP/代理/IP 池：未使用。

## 2. FreeRADIUS SQL 管理面

| 表 / 接口 | 用途 | 当前状态 | 控制台归类 |
|---|---|---|---|
| `radcheck` | 用户检查属性（密码、Simultaneous-Use、Expiration 等） | 已接入：密码 + 并发在线数 | 认证管理 → 用户管理 |
| `radreply` | 用户回复属性（Session-Timeout、Idle-Timeout 等） | 已接入，仅 3 个超时 | 认证管理 → 用户管理 |
| `radgroupcheck` | 用户组检查属性 | 已接入：通用属性 + 组级并发在线数 | 认证管理 → 用户组 |
| `radgroupreply` | 用户组回复属性 | 已接入：通用属性 | 认证管理 → 用户组 |
| `radusergroup` | 用户与用户组关系 | 已接入 | 认证管理 → 用户组 |
| `nas` | SQL NAS 客户端（地址、共享密钥、类型） | 已接入，`read_clients = yes` | 认证管理 → NAS 客户端 |
| `nasreload` | NAS 重载时间，供 Simultaneous-Use 判断 | 表已建 | 随 NAS 管理自动维护 |
| `radpostauth` | 认证结果日志（用户名、Accept/Reject、时间） | 已写入，无界面 | 认证管理 → 认证日志 |
| `radacct` | 计费/会话记录 | 已接入 | 审计工作台 → 会话管理 |
| `radippool` | IP 池 | 当前 schema 无此表，未启用 | 不适用 |
| `radmin` 控制 socket | 服务器状态、模块、客户端热操作 | 二进制存在，socket 未配置 | 暂不接入（系统健康已覆盖容器状态） |
| EAP / TLS / 证书 | 802.1X、EAP-TLS | 未启用（本方案不做证书） | 不适用 |
| Proxy / Realm | 跨域代理认证 | 未启用（单 NAS 本地认证） | 不适用 |

## 3. 建议菜单

```text
认证管理
  ├─ 用户管理        /admin/radius-users       radcheck + radreply
  ├─ 用户组          /admin/radius-groups      radgroupcheck + radgroupreply + radusergroup
  ├─ NAS 客户端      /admin/radius-nas         nas + nasreload
  ├─ 认证日志        /admin/radius-auth-log    radpostauth（只读）
  └─ 计费记录        /sessions?state=history   radacct（复用会话管理）

系统管理
  ├─ 系统设置
  ├─ 管理员账号      /admin/users             audit_ui.users（控制台登录账号）
  ├─ 资产设备        /admin/assets            audit_ui.assets（打印机/设备台账）
  ├─ 审计日志
  └─ 系统健康
```

“RADIUS 用户”页面改名为“用户管理”，从“系统管理”移入“认证管理”。
“计费记录”不重复造页面，直接链接到会话管理的历史记录视图。
“管理员账号”管理的是**控制台登录账号**（`audit_ui.users`），与
`radcheck`/`radreply` 中的 RADIUS 用户完全独立；两者用户名相同也不代表
是同一账号。

## 4. 数据与接口约定

### 4.1 用户组

- 组名：沿用用户名的 Unicode 规则，1–64 字符，NFC 规范化。
- `radgroupcheck` / `radgroupreply`：每组可有多条 `attribute/op/value`。
- `radusergroup`：`username`、`groupname`、`priority`。`priority` 仅为
  FreeRADIUS 表结构兼容而写入 1，**不参与并发判定**（见 4.4）。
- 删除组只删除组属性和成员关系，不删除用户。
- 删除用户在同一事务内同时删除其 `radusergroup` 成员关系，不再残留
  幽灵成员。
- 历史遗留的孤儿成员（用户已删除、`radusergroup` 仍有行）不会阻塞组
  编辑：组列表只展示仍存在于 `radcheck`/`radreply` 的成员；只有孤儿成员
  且无组属性的组也不再列出；更新组时会自动丢弃这些成员、写
  `console.warn`，并随整组替换清掉存储中的孤儿行；重新创建同名组会先
  清理这些孤儿行。
- 写操作使用 MariaDB `GET_LOCK` 按组名串行化，事务提交。

### 4.2 NAS 客户端

- `nas.nasname`：IP 或 CIDR；`secret` 只写不回显。
- 启用 `read_clients = yes` 后，SQL 客户端与 `clients.conf` 静态客户端合并。
- 为避免同一 NAS 重复定义，bootstrap 将 OPNsense 客户端写入 `nas` 表，
  并移除 `clients.conf` 中的静态 OPNsense 条目。
- `nas.secret` 在 FreeRADIUS 自带 schema 中为 `varchar(60)`，bootstrap 会扩到
  `varchar(128)` 以容纳 64 位 hex 共享密钥。
- 修改 NAS 共享密钥后必须同步修改 OPNsense 的 RADIUS 共享密钥，否则认证失败。
- bootstrap 还会幂等写入本地探测客户端 `nasname=127.0.0.1`、
  `shortname=audit-health`（密钥 `RADIUS_PROBE_SECRET`，由 bootstrap 生成）。
  它是 ops-agent 健康检查用的本机探测客户端，不是真实 NAS，**必须保留**；
  该行在 NAS 客户端页面隐藏，API 也拒绝编辑/删除；
  OPNsense 行不受影响。新增/变更该行后需重启 FreeRADIUS 才会加载。

### 4.3 认证日志

- 只读，数据源 `radpostauth`。
- 只查询 `id, username, reply, authdate, class`，**永不查询/返回 `pass`**。
- 支持用户名、结果（Access-Accept / Access-Reject）、时间范围筛选和分页。
- 默认按 `authdate DESC`。
- 默认过滤健康探测账号 `__audit_health_probe__`（每 10–15 秒一次的
  `radtest` 会写入 `radpostauth`），真实用户日志不受影响。

### 4.4 并发在线数（Simultaneous-Use）

- 每个账号的并发在线上限为 **1–6 的整数**，默认 **3**；用户组也可以设置
  1–6。
- 生效顺序：**用户个人设置 > 用户组设置 > 默认 3**。用户属于多个组时，
  取所有组中合法 1–6 值的**最小值**（最严格限制优先）；1–6 之外的历史/
  手工值忽略。`radusergroup.priority` 不参与该判定，避免“插入顺序”这类
  操作员不可控的隐式行为（Web 仍写入 1 仅为表结构兼容）。该规则由
  bootstrap 的 v2 marker 幂等写入 `queries.conf`；既有部署需重新运行
  `bootstrap-freeradius.sh` 并重启 `audit-freeradius` 才生效（本次未重启）。
- Web 用户列表的 `effectiveConcurrentLimit`/`concurrentLimitSource` 与
  FreeRADIUS 使用同一规则：个人值优先；无个人值时取所有所属组合法值的
  最小值；都没有则为默认 3。
- 只在认证时检查：当前 open 的 `radacct` 行数达到生效值时，下一次
  RADIUS 认证返回 `Access-Reject`；不会主动踢掉已在线会话。
- **陈旧 radacct 行回收**：OPNsense 重启/崩溃可能不下发 Accounting-Stop，
  导致 `radacct` 行永久 open。会话采集器在确认门户会话消失后（连续
  `COLLECTOR_SESSION_GRACE_POLLS` 次成功轮询），按
  `AcctSessionId` + `UserName`（已知时再加 `NASIPAddress`）关闭仍 open 的
  `radacct` 行：写入 `AcctStopTime`、`AcctUpdateTime`、`AcctSessionTime`，
  `AcctTerminateCause=Session-Timeout`，且 SQL 始终带
  `AcctStopTime IS NULL`，因此不会覆盖真实 Stop 或已关闭行。没有对应
  ClickHouse 状态的孤儿行由同一路径兜底：门户中不存在且最后
  Start/Interim 写入早于 `COLLECTOR_RADACCT_REAP_GRACE_SECONDS`（默认
  300 秒）时关闭。门户仍列出的会话、RADIUS 已 Stop 的行、其他 NAS 的行
  都不会被关闭。
- **SQL 兜底窗口**：bootstrap 的幂等 patch 会给 `simul_count_query` 与
  `simul_verify_query` 增加
  `COALESCE(a.acctupdatetime, a.acctstarttime) > NOW() - INTERVAL 7200 SECOND`
  条件，即使采集器长时间停机，超过 2 小时没有 Start/Interim 的 open 行也
  不再计入并发。7200 秒远大于 `Acct-Interim-Interval=300` 和默认
  `Session-Timeout=3600`，正常在线会话会持续收到 Interim 更新而继续计数；
  依赖 OPNsense 实际发送 Interim-Update。该 patch 需要重新运行
  `bootstrap-freeradius.sh` 并重启 `audit-freeradius` 才生效（本次未重启）。
- 历史用户无需迁移：没有个人/组设置时，FreeRADIUS SQL 每次认证动态返回
  3。
- API 字段：
  - 用户新增/更新：`concurrentLimit` 为 1–6；`null` 或省略表示不设个人
    覆盖（更新时省略 = 保留原值）。
  - 用户组新增/更新：`concurrentLimit` 为 1–6；`null` 表示不设组覆盖，
    更新时省略 = 保留原值。
  - 用户列表返回个人值 `concurrentLimit`、生效值
    `effectiveConcurrentLimit` 和来源 `concurrentLimitSource`
    （`user` / `group` / `default`）；用户组列表返回 `concurrentLimit`。
- `Simultaneous-Use` 不作为通用检查属性暴露：用户组 API 会剥离该属性
  并用专用字段写入，保证每个用户/组只有一条 `Simultaneous-Use`。若历史
  数据中一个组存在多条该属性行，Web 与 FreeRADIUS 都取最严格（最小）的
  合法值，组保存时归并为一条。
- FreeRADIUS 前置条件（bootstrap 幂等完成）：
  - `sites-available/default` 与 `sites-available/inner-tunnel` 的
    `session { ... }` 中启用 `sql`；缺少它时 `Simultaneous-Use` 完全不生效。
  - `queries.conf` 的 `authorize_check_query` 返回唯一一条生效值
    （个人 > 所有所属组中的最严格合法值 > 默认 3），
    `authorize_group_check_query` 排除 `Simultaneous-Use`，避免重复。
  - `simul_count_query` / `simul_verify_query` 使用未结束的 `radacct` 行
    计数。
- 取值不在 1–6 内的历史/手工值会被 SQL 忽略并按下一级回退，Web 端与
  FreeRADIUS 的行为保持一致。
- 修改这些 FreeRADIUS 配置后需要重启：
  `docker restart audit-freeradius`。

### 4.5 健康检查（RADIUS 维度）

- `/api/admin/health` 新增 `radius` 维度，数据来自 ops-agent
  `GET /health/radius`：在 freeradius 容器内用本地探测客户端
  （`nas` 表 `127.0.0.1` / `audit-health`）发一次已知错误密码的
  `radtest`，5 秒内返回 `Access-Reject` 才算正常；超时、无响应、
  Access-Accept/Challenge 或提示共享密钥错误均判异常。
- 同时统计 `radius.log` 中最近 `RADIUS_INVALID_WINDOW_SECONDS`
  （默认 900 秒）内的 `invalid Message-Authenticator` 行数，非 0 即在
  系统健康页告警——这是 OPNsense 与 `nas.secret` 不一致的直接信号。
- **计费写入健康检查**：采集器健康文件新增 `accounting` 段，并在
  `/api/admin/health` 的“会话采集器”卡片显示“计费写入 / 最近计费写入”。
  有在线用户会话但连续 `COLLECTOR_ACCOUNTING_ALERT_POLLS`（默认 6）次轮询
  都没有匹配的 `radacct` 行，或匹配行的 Start/Interim 写入超过
  `COLLECTOR_ACCOUNTING_STALE_SECONDS`（默认 900 秒）时，计费写入标红并
  使采集器健康状态异常。这样 OPNsense accounting 未开启/中断时不会静默
  fail-open，而是直接在系统健康页暴露。无在线会话时该检查显示正常
  （空 `radacct` 属正常）。
- **只读验收查询**（在部署主机执行；不要重启 FreeRADIUS）：
  ```bash
  cd /root/data/stack/deploy
  docker compose exec -T mariadb sh -c 'exec mysql -uroot -p"$MARIADB_ROOT_PASSWORD" radius' <<'SQL'
  SELECT COUNT(*) AS open_rows,
         SUM(AcctUpdateTime >= NOW() - INTERVAL 15 MINUTE) AS updated_15m,
         MAX(AcctUpdateTime) AS last_update
    FROM radacct
   WHERE AcctStopTime IS NULL;
  SQL
  ```
  `open_rows` 应与系统健康“在线会话”量级一致；`updated_15m` 持续为 0
  说明 Interim 未写入。采集器关闭陈旧行后，可查
  `AcctTerminateCause='Session-Timeout'` 且 `AcctStopTime` 由采集器写入的
  记录（用于事件核对，不代表用户真实下线原因）。
- 探测结果缓存 10 秒，避免健康页 15 秒轮询或并发请求打爆 `radtest`。

### 4.6 账号实时在线与强制下线

- 账号详情页的深色卡片下方展示 `auth_sessions_current` 中该账号当前
  `end_ts IS NULL`、`principal_type='user'` 的会话，按客户端 IP 聚合；
  `count` 按唯一 `session_id` 计数，`lastSeen` 取采集器的 `updated_ts`。
  该数据随账号详情现有的 10 秒轮询更新，不新增高频请求；历史 IP 只保留
  在“IP 历史”表，不会被当作在线。
- 账号级“全部下线”注销该账号当前所有在线会话；IP 级“下线”只注销该 IP
  关联的会话。仅 `admin` 显示/执行，`auditor` 只读；服务端同样强制
  `requireAdminSession` + `assertSameOrigin`。
- OPNsense 26.7 的 `POST /api/captiveportal/session/disconnect/{zoneid}`
  只接受表单 `sessionId`（`zoneid` 路径参数已废弃，不再参与下线），所以
  IP 级操作先在 ClickHouse 中解析该 IP 的 `session_id`，再逐个调用。
  同一会话若有多个漫游/双栈 IP，会一并下线。
- 已下线/不存在的会话返回 `terminateCause=UNKNOWN`，按“已离线”处理，
  重复操作不会 500。OPNsense 调用失败时不会报告成功；账号级会汇总
  `disconnected` / `alreadyOffline` / `failed` 并返回 207（部分失败）或
  502（全部失败）。
- 每次管理员请求（含校验失败、部分失败）写审计日志
  `account.force_disconnect`，记录 `scope`（account/ip）、目标 IP 列表、
  唯一会话计数和逐 IP 结果；不记录 API 密钥。
- Web 不直接改 `radacct`；强制下线后由采集器下一轮轮询把门户已消失的
  会话关闭，现有 reaper 负责 `radacct`/ClickHouse 的最终一致。前端会对
  已确认下线的 IP 做短暂隐藏，避免采集器同步前误显示在线。

### 4.7 控制台管理员账号与 TOTP MFA

- 数据表：`audit_ui.users`。与 RADIUS 用户表无关；页面标题为“管理员账号”，
  位于“系统管理”，避免与“认证管理 → 用户管理”混淆。
- 管理员可新增管理员/审计员、修改角色、启用/禁用、重置密码、重置他人
  MFA。密码策略复用 `lib/password-policy.ts`（至少 12 位、非 `admin123`、
  非用户名、非纯数字）；重置密码接口不回显明文，也不把密码写入审计。
- 最后启用的管理员不能被禁用或降级；写操作使用 MariaDB `GET_LOCK`
  串行化。没有删除账号的接口。管理员不能通过账号页重置自己的密码/MFA，
  应使用“修改密码”和“安全设置”。
- TOTP：RFC 6238，SHA-1、30 秒、6 位、±1 step；secret 以 AES-256-GCM
  加密存库，恢复码只存 bcrypt 哈希，`mfa_last_step` 拒绝同 step 重放。
  绑定和关闭均需当前密码；绑定成功返回 8 个一次性恢复码，仅显示一次。
- 登录顺序：密码 →（如已启用）TOTP/恢复码 → 正式 session。默认密码用户
  若已启用 MFA，必须先完成 MFA，再进入 `/change-password`。
- 账号禁用或角色变更后，后续 API/页面请求重新读取 `users` 行，立即生效；
  不依赖 JWT 的 8 小时有效期。
- 审计动作：`admin_user.create/update/enable/disable/reset_password/
  reset_mfa`、`auth.mfa_enabled/disabled`、`auth.mfa_challenge/failed`。
- 运维细节（密钥、迁移、恢复）见 `docs/CONFIG.md` “控制台账号与 TOTP MFA”。

## 5. 分阶段

### Phase 1（本次）

1. “认证管理”一级菜单 + 用户管理/用户组/NAS 客户端/认证日志/计费记录二级菜单。
2. 用户组 CRUD 与成员关系。
3. NAS 客户端 CRUD（启用 SQL clients，迁移 OPNsense 客户端）。
4. 认证日志只读查询。
5. 用户管理改名并迁移到“认证管理”。

### Phase 2（后续）

1. 用户/组任意 RADIUS 属性编辑（高级属性；用户组已接入，用户仍限超时字段）。
2. `Simultaneous-Use` 在线数策略与提示：**已实现**。默认 3、可选 1–6，
   用户 > 所有所属组中的最严格合法值 > 默认；用户/组对话框可编辑，列表
   展示生效值和来源；bootstrap 启用 `session { sql }` 并改写 SQL authorize
   查询。
3. 属性字典参考页。
4. 可选：`radmin` 控制 socket 的服务器状态页。

## 6. 安全约束

- NAS secret、用户密码只写不回显；列表接口不返回密码字段。
- 并发在线数只接受 1–6 的整数；`Simultaneous-Use` 由专用字段唯一写入。
- `radpostauth.pass` 不进入任何 API 响应。
- 所有写操作写 `audit_ui.audit_log`。审计写入是 **best-effort**：变更已经
  提交后，审计插入失败只记结构化 `console.error`，不会让操作返回 500；
  成功响应会带 `X-Audit-Log: failed` 头。数据库故障期间审计行可能丢失，
  需要在 web 容器日志中监控 `[audit] write failed`。
- 认证日志、用户、组、NAS 的读接口仅 `admin` 角色可访问。
- 资产设备（`audit_ui.assets`）的读写接口仅 `admin` 可访问；该页面只维护
  打印机 MAC 台账，不会同步 OPNsense。打印机零交互仍需在 OPNsense
  `Captive Portal → Administration → Zones → Allowed MAC addresses` 手动
  放行，删除台账也不会移除该放行项。
- 不在浏览器端保存/展示 RADIUS 共享密钥。
- 会话采集器对 `radius.radacct` 需要 `SELECT` 与 `UPDATE`；`UPDATE` 仅用于
  关闭门户已不存在的 open 行，SQL 始终带 `AcctStopTime IS NULL`，并按
  已知的 `AcctSessionId` + `UserName` + `NASIPAddress` 限定。禁止授予
  `radacct` 的 `DELETE`。
