# R3 整改记录：门户 X-Forwarded-For 伪造 client_ip（collector 侧）

对应整改单：[QA-REMEDIATION-20261229.md](QA-REMEDIATION-20261229.md) R3。
本记录只覆盖 `services/session-collector` 的代码与文档；OPNsense 配置、
web/ops-agent/deploy 不在本次改动范围，也未部署、未 SSH。

## 问题回顾

OPNsense 门户 `AccessController::getClientIp()` 在上游为 127.x 时直接采用
客户端可控的 `X-Forwarded-For`，实测登录返回
`{"ipAddress":"192.0.2.99, 192.0.2.37"}`。旧版 `_collect_ips` 按逗号拆分，
伪造值会被落成额外 `(client_ip, session_id)` 行，污染“账号 ↔ IP”审计。

## collector 解析规则（`collector/opnsense.py::_collect_ips`）

`PortalSession` 新增 `suspect_client_ip` 与 `multi_client_ip`（默认值，兼容
既有构造）。`_collect_ips` 现在返回 `(tuple[str, ...], suspect, multi)`：

| 输入 | 结果 `ips` | `suspect_client_ip` | `multi_client_ip` |
|---|---|---|---|
| `ipAddress: "10.0.0.1"` | `("10.0.0.1",)` | False | False |
| `ipAddress: "192.0.2.99, 192.0.2.37"`（XFF 串） | `("192.0.2.37",)` | True | False |
| `ipAddress: "not-an-ip"` | `()` | True | False |
| `ipAddresses: ["10.0.0.2", "2001:db8::2"]` | 两个都保留 | False | True |
| `ipAddresses` + `ipAddress` 同时存在 | 合并、去重 | 出现逗号链/非法值时为 True | 去重后多个不同合法 IP 且无异常时为 True |
| `ipAddresses` 为 dict | 逐 value 归一化、去重 | 同上 | 同上 |
| 字段缺失 / 空串 | `()` | False | False（由既有 `sessions_without_ip` 告警处理） |

要点：

- 逗号串按“代理链”处理，只取**最后一个合法 IP**（门户真正看到的直连地址），
  不保留客户端自带的前置值，也不再拆成多条 IP。
- `ipAddresses` 中多个不同的合法 IP 全部保留（不静默丢弃真实 IPv4/IPv6），
  标记为 `multi`（可能双栈），**不计入** `suspect` 告警。
- 非法 token 跳过；若全部非法返回空 tuple 且 `suspect=True`。
- `suspect` 与 `multi` 分开计数，避免双栈客户端让 `suspectClientIps` 长期非 0。
- 重复地址（同一 IP 同时出现在 `ipAddresses` 与 `ipAddress`）不算异常。

## 日志与健康指标

- `parse_sessions_payload` 对每个 `suspect` 会话记录一条 warning：

  ```json
  {"level":"warning","event":"suspect_client_ip","sessionId":"...","clientIp":"192.0.2.37","raw":"ipAddress='192.0.2.99, ...'"}
  ```

  `raw` 截断到 200 字符，避免异常长 XFF 撑大日志。
- 每次成功 poll 分别统计：
  - `suspect` 会话数 → `poll_ok` 的 `suspectClientIps`、health 的
    `suspectClientIps`；
  - `multi` 会话数 → `poll_ok` 的 `multiClientIpSessions`、health 的
    `multiClientIpSessions`。
- `multi` 只作观测，不触发告警；`suspect` 才代表疑似 XFF 伪造/异常。
- 指标只表示“原始 IP 字段异常”，不代表会话被丢弃：可信 IP 仍正常入库。

## 行为边界

- 只把逗号视为 XFF 链分隔符；空格、分号等其他分隔形式整体视为非法 token，
  不会拆分成多条 IP。
- 双栈/漫游会话出现多个合法 IP 时仍按原逻辑一 IP 一行，计入
  `multiClientIpSessions`，不计入 `suspectClientIps`。
- 该标记不写入 ClickHouse schema（`auth_sessions` 列不变），仅用于日志和健康观测。

## OPNsense 侧整改（已交付补丁，待部署确认）

根因只能在前端修：`getClientIp()` 无法在事后区分“客户端自带”与“代理追加”
的 XFF 跳数，collector 只是兜底。仓库内已提供 `opnsense-patch` 格式补丁与
一键脚本，详见 [deploy/opnsense/README.md](../deploy/opnsense/README.md)：

- `deploy/opnsense/patches/captiveportal-xff-last-hop.patch`：`getClientIp()`
  只取 XFF 最后一跳（lighttpd 追加的真实直连地址），非法值回退到对端地址。
- `deploy/opnsense/apply-patches.sh`：在 OPNsense 上 `sh apply-patches.sh`
  一键完成 apply / `--status` / `--revert`，带 `/conf/config.xml` 属主预检、
  `php -l` 校验、`/root/qa-backup` 备份和伪造 XFF 的 API 自检。

现场验收（2026-12-29，`10.44.77.254`）：

| 状态 | `status` API 带 `X-Forwarded-For: 192.0.2.77` 的返回 |
|---|---|
| 补丁前（stock，md5 `e73f702d…`） | `"ipAddress":"192.0.2.77, 127.0.0.1"` |
| 补丁后（md5 `2cd764e1…`） | `"ipAddress":"127.0.0.1"` |

真实客户端路径（`10.44.77.9` 经 `portal.cxiyuan:8000`，伪造
`X-Forwarded-For: 192.0.2.99`）返回 `{"clientState":"NOT_AUTHORIZED",
"ipAddress":"10.44.77.9"}`，伪造值被忽略。`--revert` 后文件与 stock
逐字节一致（`diff` 为空），`--status` 回到 `not applied`。

### 运维注意：门户 HTTP 500 与 `/conf/config.xml` 属主

轮换 R1 密钥时以 root 重写 `/conf/config.xml`，文件属主从
`wwwonly:wheel 0640` 变成 `root:wheel 0640`。门户 PHP 以 `wwwonly`
运行，读不到配置，所有 `/api/captiveportal/*` 立即返回
`{"errorMessage":"Unexpected error, check log for details"}`；
`/var/lib/php/tmp/PHP_errors.log` 记录
`flock(): Argument #1 ($stream) must be of type resource, false given`。
这与补丁无关，修复为 `chown wwwonly:wheel /conf/config.xml &&
chmod 0640 /conf/config.xml`。`apply-patches.sh --check` 会预检该属主，
避免把门户 500 误判成补丁问题。

## 备选方案（不改 OPNsense）

只靠 collector 不改 OPNsense 时，`portalauth` 日志与门户返回的 `ipAddress`
仍是被拼接的伪造串，`auth_sessions` 只能保证采用最后一个合法地址并留下
`suspect_client_ip` 记录，审计结论依赖“取末位”这一约定，不满足“门户返回
值本身不可伪造”的验收口径。

现场 `/var/etc/lighttpd-cp-zone-0.conf` 只信任 `X-Real-Ip`，但代理原样透传
客户端自带的 XFF。**不要**简单清空 `extforward.headers`/`X-Real-Ip`：
`AccessController` 只读 `X-Forwarded-For`，代理不注入可信值时后端会把所有
客户端看成 127.0.0.1。可行的替代只有两种，工作量都大于补丁：

- 改造 CP zone 模板，在转发前**覆盖** `X-Forwarded-For` 为可信直连地址；
- 门户改走 HTTPS 反代并覆盖 XFF，同时调整 DHCP option 114 / ACME
  （当前明确延期）。

## 验收 / 测试

部署主机上可复现（镜像只含 runtime，需要挂载 tests；SELinux 需要
`label=disable` 与 `:z`）：

```bash
cd /root/data/stack/deploy
docker compose build session-collector
/root/data/stack/services/session-collector/run-tests.sh
```

本地开发环境：

```bash
cd services/session-collector
python -m unittest discover -s tests -v
```

单元测试覆盖：单值、逗号串、非法 IP、多合法 IP list、逗号串 + 非法 token
混合、与 `ipAddresses` 合并去重、warning 字段与 `raw` 截断、合并会话的
suspect/multi 传播、health `suspectClientIps` 与 `multiClientIpSessions`。
测试不依赖网络。

现场验收（待 OPNsense 侧处理后执行）：带伪造
`X-Forwarded-For: 192.0.2.99` 登录后，`auth_sessions` 只出现真实源 IP，
collector 日志出现 `suspect_client_ip`，health 文件 `suspectClientIps` 可观测。
