# 整改单：门户认证故障暴露的三个遗留问题（2026-12-29）

> 公开仓库版本：客户端 IP 已替换为 TEST-NET-1 地址，账号姓名与共享密钥已脱敏。

背景：2026-12-29 现场反馈「192.0.2.25 上点击登录无反应、无法上网」。
定位结论是 OPNsense RADIUS 共享密钥（8 字符）与 FreeRADIUS `nas.secret`
（64 字符）不一致，Message-Authenticator 校验失败后 FreeRADIUS 静默丢包；
叠加 OPNsense 侧 `radius_timeout=300`、重试 3 次，单次登录最长占用一个
php-cgi worker 900 秒，8 个 worker 被几次点击耗尽后门户与 Web GUI 一起假死。
临时处置：CentOS 侧 `RADIUS_SHARED_SECRET` 与 `radius.nas` 已改为与
OPNsense 一致的应急值（8 字符，已脱敏），FreeRADIUS 重启后 `用户A` 登录返回
Access-Accept，`auth_sessions` 出现 `192.0.2.25 / 用户A / user`。
以下 R1–R3 为本次事件暴露的问题；R4 为 2026-12-29 夜间审计页验收时新增发现
（ClickHouse 内存上限 + 前端高频轮询导致偶发 500），不在原三项范围内。

## R1（P1）共享密钥校验阈值与现场配置冲突，部署脚本会拒绝运行

- 现象：`deploy/.env` 当前 `RADIUS_SHARED_SECRET=<redacted-8-char>`（8 字符），
  而 `deploy/scripts/common.sh:91` 的 `validate_shared_secret` 要求
  16–128 字符。`deploy/scripts/bootstrap-freeradius.sh:71` 会调用该校验，
  因此现在重跑 `deploy.sh` / `bootstrap-freeradius.sh` 会在校验阶段直接退出。
- 影响：迁移包恢复、新环境部署、密钥轮换全部不可用；现场配置与仓库
  「推荐 `openssl rand -hex 32`」的约定已经漂移，且漂移原因是本次故障处置。
- 建议：
  1. 先决定目标状态：维持 8 字符（放宽校验）还是两侧统一到 64 hex（恢复校验）。
     倾向后者：RADIUS 密钥不应复用网关 root 口令。
  2. 若暂维持 8 字符，`validate_shared_secret` 放宽到 8–128 并输出弱密钥警告，
     `docs/CONFIG.md:35` 与 `docs/AUTH-MANAGEMENT.md` 同步说明。
  3. 无论哪种，都不要让 `.env` 与实际生效值不一致。
- 验收：`bash deploy/scripts/bootstrap-freeradius.sh --skip-db` 在目标密钥下
  可完成 `freeradius -XC` 校验通过；`nas.secret` 的 sha256 前 12 位与
  OPNsense `authserver` 的 `radius_secret` 一致（可用 radpostauth 出现
  Access-Accept 复核）。

**2026-12-30 更新：R1 已关闭。** 两侧已统一为 64 hex；`.env` 与
`radius.nas` 哈希一致，OPNsense `authserver` 的 `radius_secret` 哈希也一致；
`bootstrap-freeradius.sh` 与 `freeradius -XC` 通过，健康探测账号返回
Access-Reject。以上 8 字符仅作为故障历史保留。

## R2（P1）RADIUS 超时导致单点故障放大为门户/管理面整体假死

- 现象：OPNsense `radius_timeout=300`、`retries=3`，
  `OPNsense/Auth/Radius.php` 直接映射为 `radius_add_server(..., 300, 3)`；
  CP API 与 Web GUI 共用同一 PHP FastCGI 池（`max-procs=4`×`PHP_FCGI_CHILDREN=2`）。
  密钥不匹配期间抓到 `16:00~16:07` 多次 Access-Request 无应答，
  随后 `POST /api/captiveportal/access/logon/` 在 15s/60s/180s/300s 均返回 0 字节，
  8999 端口堆积 46 ESTABLISHED / 10 CLOSE_WAIT，Web GUI 报
  `php-fastcgi.socket-2: Connection refused`。
- 影响：一次配置错误即可让「认证 + 管理」同时不可用，且现场表现为
  “点击没反应”，无法从页面区分是密钥错、RADIUS 挂还是 CP 挂。
- 建议：
  1. OPNsense 侧固定 `radius_timeout ≤ 5s`、`retries ≤ 2`，写入部署/验收清单。
  2. 认证健康检查补 RADIUS 维度：从审计主机定期发一次探测（已知错误账号），
     要求 5s 内返回 Access-Reject；超时应判 unhealthy。当前 `/api/admin/health`
     只覆盖 CH/MariaDB/Zeek/collector/ops-agent，全站登不上时仍显示正常。
  3. 统计 FreeRADIUS `radius.log` 中 `invalid Message-Authenticator` 计数，
     非 0 即在管理页显式告警，不要只留在容器日志里。
- 验收：把两侧密钥人为改成不一致，`/api/admin/health` 在 1 个采集周期内转红；
  人为错误密码登录在 5s 内返回“认证失败”而不是页面挂起。

## R3（P1）门户按客户端可控的 X-Forwarded-For 取 IP，审计 IP 可被伪造

- 现象：`AccessController::getClientIp()` 在上游是 127.x 时直接采用
  `X-Forwarded-For` 头；CP zone 的 lighttpd 只信任 `X-Real-Ip`
  （`/var/etc/lighttpd-cp-zone-0.conf:94`），但代理会原样透传客户端自带的 XFF。
  实测从 192.0.2.37 发送 `X-Forwarded-For: 192.0.2.99` 登录，
  返回 `{"ipAddress":"192.0.2.99, 192.0.2.37"}`，`portalauth` 日志同样记成伪造值。
- 影响：`auth_sessions` 的 `client_ip` 来自 CP 会话的 `ipAddress`，
  而 `services/session-collector/collector/opnsense.py:244` 的 `_collect_ips`
  会按逗号拆分并逐个归一化，因此伪造串会被落成多条 IP 会话，
  直接污染本系统“账号 ↔ IP”审计结论（本次就出现过记成
  `192.0.2.25` 的探针 DENY，实际并非来自该主机）。
- 建议：
  1. collector 侧拒绝含多个值的 `ipAddress`/`ipAddresses` 字段，
     或只取最后一个值（真实直连地址），并记录一条 `suspect_client_ip` 指标。
  2. OPNsense 侧关闭 CP zone 的 XFF 透传（清空 `proxy.header`），
     仅在确有反代时启用，并限制可信来源。
  3. 门户登录验收增加一条负向用例：带伪造 XFF 的登录不得影响会话 IP。
- 验收：伪造 XFF 登录后 `auth_sessions` 只出现真实源 IP；
  collector 单元测试覆盖「单值 / 逗号串 / 非法 IP」三种输入。
- 实施状态（2026-12-29）：collector 侧已改；OPNsense 侧改为仓库内
  `opnsense-patch` 格式补丁 + 一键脚本
  （`deploy/opnsense/`，`sh apply-patches.sh`），已在网关实测
  apply / status / revert / 伪造 XFF 自检全部通过，详见
  [QA-REMEDIATION-R3.md](QA-REMEDIATION-R3.md)。

### R3 交付与运维命令（2026-12-29 已交付）

- 部署（CentOS 侧已有副本，`package.sh` 会随迁移包带上 `deploy/opnsense/`）：

  ```bash
  scp -r /root/data/stack/deploy/opnsense root@10.44.77.254:/root/opnsense-patch
  ssh root@10.44.77.254 'sh /root/opnsense-patch/apply-patches.sh'
  ssh root@10.44.77.254 'sh /root/opnsense-patch/apply-patches.sh --status'
  ```

- 回滚：

  ```bash
  ssh root@10.44.77.254 'sh /root/opnsense-patch/apply-patches.sh --revert'
  ```

- **OPNsense 升级后必做**：升级会覆盖 `/usr/local`，补丁上下文可能漂移。
  升级完成后先跑：

  ```bash
  ssh root@10.44.77.254 'sh /root/opnsense-patch/apply-patches.sh --status'
  ```

  不是 `applied` 就停下，重新核对补丁上下文并重新 apply，不要静默跳过；
  同时跑 `--check` 确认 `/conf/config.xml` 仍是 `wwwonly:wheel 0640`。

- 任何 root 侧改写 `/conf/config.xml` 后，必须复位属主/权限
  （`chown wwwonly:wheel /conf/config.xml && chmod 0640 /conf/config.xml`），
  否则门户 API 会 500；`apply-patches.sh --check` 已内置该预检。

## R4（P1）审计页偶发 HTTP 500：ClickHouse 内存上限 + 前端高频轮询

- 现象（2026-12-29 夜间实测）：`/api/events?range=24h` 与
  `/api/overview?range=7d` 偶发 500，重试即 200；约 12 次请求命中 2 次。
  `docker logs audit-web` 记录
  `[api] unhandled error … (total) memory limit exceeded: would use 2.25 GiB
  (attempt to allocate chunk of 4.14 MiB bytes), current RSS: 981.92 MiB,
  maximum: 2.25 GiB … code: '241', type: 'MEMORY_LIMIT_EXCEEDED'`。
- 现状数据：
  - CH 容器 `mem_limit=2560m`（2026-12-29 已从 1.5G 提高），
    `max_memory_usage=0` → 服务端上限按 0.9 取 **2.25 GiB**；
    `max_bytes_before_external_group_by=0`（不溢写），`max_threads=auto(4)`。
  - 提高内存后 22:25–22:59 仍有 **17 次 code 241**；
    报错时 `MemoryResident` 仅 724 MiB、失败查询峰值约 120 MB，
    说明不是单条 SQL 过大，而是**并发查询总量**顶到上限。
  - `system.query_log` 6 分钟内记录 **232 次**同一条 events 查询
    （`SELECT p.ts_ms, p.event_type, if((s.session_id != '') AND ((s.end_ts …`），
    来源全部是 `audit-web`（`172.30.240.6`, clickhouse-js）→ 前端约每 1.5 秒轮询一次。
  - 该查询是 24h 范围 + 与 `auth_sessions_current`（`FINAL` 视图）做 ASOF 关联，
    单次成本高；多标签页/多管理员并发时线性放大。
- 影响：审计页（事件、总览）会无规律返回 500，页面白屏或提示
  “Unexpected error”；用户无法判断是查询范围问题还是系统故障。
  部署到 12 GB 正式机若沿用 2560m，同样会复现。

- 要求：
  1. **内存配额**：正式机 CH 容器给 6 GiB（宿主 12 GB；MariaDB 2 GiB，
     web/zeek/collector/ops-agent 各 0.5–1 GiB，OS 留 1.5 GiB）；
     开发/测试机按现有 5 GB 宿主维持 2560m 即可，但必须同时做第 2、3 条。
  2. **单查询封顶与溢写**：`max_memory_usage` 1.5–2 GiB、
     `max_bytes_before_external_group_by=512MiB`、
     `join_algorithm='grace_hash'` + `max_bytes_in_join≈1GiB`；
     不要依赖默认的 `max_memory_usage=0`。
  3. **降频**：events/overview 前端轮询间隔 ≥10 秒或改 SSE；
     标签页隐藏（`document.hidden`）与切页时停止轮询；服务端对
     `(filters, range, page, pageSize)` 加 5–10 秒结果缓存。
  4. **降本**：events 查询先按时间窗缩小 `auth_sessions`（必要时带
     `account`/`client_ip` 预过滤）再做 ASOF，避免对 `FINAL` 视图全量关联。
  5. **错误语义**：CH `code=241` 映射为 503 + 中文提示
     “查询范围过大，请缩小时间范围”，不要落到通用 500。

- 验收口径（QA 复跑）：
  - 压测 10 分钟（3 个并发会话 × 10 秒轮询 events/overview）：
    0 次 5xx，压测窗口内 `system.query_log` 的 `exception_code=241` 计数为 0。
  - 前端 Network 面板确认轮询间隔 ≥10 秒，切到后台标签页后不再发请求。
  - 人为把 CH 内存压到上限（或缩小 mem_limit）时，页面显示 503 中文提示而非 500。
  - `docs/CONFIG.md` / `deploy/.env.example` 记录正式机内存分配与
    `max_memory_usage`、`max_bytes_before_external_group_by`、
    `max_bytes_in_join` 的取值。

### R4 实施状态（2026-12-29）

- 测试机 CH 容器使用 `3584m`（2560m 在 3 会话压测下仍出现 241）；正式机 12 GB 按 `CH_MEM_LIMIT=6g`、MariaDB 2g、
  web/zeek 1g、collector/ops-agent 512m、OS ~1.5 GiB 分配，见
  `deploy/.env.example` 与 `docs/CONFIG.md`。
- Web 查询统一设置：`max_memory_usage=1610612736`（1.5 GiB）、
  `max_bytes_before_external_group_by=536870912`（512 MiB）、
  `max_bytes_in_join=1073741824`（1 GiB）、`max_threads=2`。
- **ASOF 限制**：ClickHouse 25.8 的 ASOF JOIN 不支持 `grace_hash`
  （实测 `NOT_IMPLEMENTED`），审计查询使用 `join_algorithm='full_sorting_merge'`，
  仍保留 `max_bytes_in_join` 上限；非 ASOF 查询可用 `grace_hash`。
- `deploy/clickhouse/config.d/memory.xml` 限制后台 merge 内存（soft limit
  512 MiB / ratio 0.1），避免 merge 占用约 2.8 GiB 后把 web 查询挤出预算。
- `deploy/clickhouse/users.d/overcommit.xml` 将
  `memory_overcommit_ratio_denominator*` 设为 0，避免 overcommit tracker
  在并发时杀掉有界 web 查询。
- 轮询：运营概览/事件检索 10 秒，切后台/卸载停止；服务端 8 秒单飞缓存。
- events 的 ASOF 先按时间窗（以及 account/client_ip 条件）过滤
  `auth_sessions FINAL`，不再全量关联。
- 错误语义：CH `code=241` → 503「查询范围过大，请缩小时间范围」；
  用 `CH_MAX_MEMORY_USAGE=1024` 实测返回 503 中文提示。
- 压测（3 并发 × 6 轮 × 10 秒 events/overview）：0 次 5xx，
  压测窗口 `exception_code=241` 计数 0。
- 2026-12-30（F10）：events 分页 `total` 在无 `account`/`identity` 时改为
  直接对 `audit.events` 做 `count()`，不再做全范围 ASOF join；有会话过滤
  时仍使用时间窗 join，但只投影 `account`。
- **2026-12-30 10 分钟验收压测：通过。** 3 个并发会话 × 每 10 秒轮询
  events/overview，持续 600 秒；共 360 个请求全部 200，0 次 5xx，
  `system.query_log` 窗口内 `exception_code=241` 为 0；ClickHouse/web
  无 OOM、无重启；延迟 p50 0.851s、p95 1.308s、max 1.857s；窗口内单查询
  峰值内存约 96.5 MiB，ClickHouse 容器峰值约 1.84 GiB / 3.5 GiB。
  临时压测账号已删除，未修改配置。详见 `docs/CONFIG.md` 的 R4 章节。

## 附带建议（非本次三项，登记备查）

- RADIUS 共享密钥与 OPNsense root 口令为同一字符串（值已脱敏），
  属于凭据复用，建议与 R1 一并拆开。
- 门户 `index.html` 同时返回 `Cache-Control: max-age=21600` 与 `no-store`，
  客户端可能缓存 6 小时旧页；`Host` 不带端口时会 302 出
  `?redirurl=10.44.77.254/index.html?redirurl=...` 的嵌套参数。
