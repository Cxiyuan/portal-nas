# 上网认证审计系统 — 架构与边界

## 目标

面向 30 人左右办公网，基于 OPNsense 26.7 强制门户 + FreeRADIUS + Zeek + ClickHouse，记录：

- 认证账号与内网客户端 IP 的会话关系（RADIUS Accounting / OPNsense Session API）
- 账号时间区间内的 DNS 查询（qname/qtype/rcode/answers）
- 账号时间区间内的 TLS SNI（及版本/套件/ALPN；TLS 1.2 可见证书链）
- 明文 HTTP 的 method/host/uri/UA/referer
- 以账号为主视角的在线状态、IP 活跃列表、Top 域名、历史检索与导出

## 非目标

- 不做 SSL 解密 / 中间人 / 终端安装 CA
- 不做 IDS/IPS、安全事件、文件还原、威胁情报
- 不采集数据库、工控、数据中心 VLAN
- 不部署 Kafka / Flink / Grafana / ELK

## 当前阶段的证书策略

- 暂不启用 ACME / 自签证书自动续签
- OPNsense Captive Portal 保持 HTTP-only，门户端口 9000（zone 0）
- 暂不下发 DHCP option 114 HTTPS API
- 后续需要 HTTPS 时，再使用公网域名 + DNS-01 证书（优先 OPNsense 自带 ACME Client，自动续签并重启 Captive Portal）
- Zeek 抓包接口固定为 ENS192（SPAN 目的接口）

## 数据流

```
办公 VLAN SPAN
  -> Zeek 9.0.2（bare mode，仅 conn/dns/ssl/http/quic）
  -> 自定义 ClickHouse Log Writer（C++，内存批量，不落盘）
  -> ClickHouse audit.zeek_*

OPNsense Captive Portal -> FreeRADIUS -> MariaDB radius.radacct
OPNsense Session API -> session-collector -> ClickHouse audit.auth_sessions

Next.js + shadcn/ui
  -> ClickHouse：事件检索、ASOF JOIN 账号关联
  -> MariaDB：RADIUS 用户/记账、UI 用户、系统设置
  -> ops-agent：受控地生成 Zeek/collector 配置并重载容器
```

## 组件

| 组件 | 作用 | 镜像/实现 |
|---|---|---|
| opnsense | 强制门户/NAS | 现网 10.44.77.254 |
| freeradius | RADIUS AAA | freeradius/freeradius-server:3.2.11 |
| mariadb | RADIUS SQL / UI 元数据 | mariadb:10.11.20 |
| zeek | DNS/SNI/HTTP/conn 元数据 | zeek/zeek:9.0.2 + 自建 CH writer |
| clickhouse | 审计事件库 | clickhouse/clickhouse-server:25.8.33.6 |
| session-collector | 轮询 OPNsense Session API + 读 radacct，写 auth_sessions | Python |
| ops-agent | 白名单配置生成/重载 | Python |
| web | Next.js 15 + shadcn/ui 管理/查询 UI | 自建 Node 镜像 |

## 前端实时数据

所有展示 API 数据的页面通过 `hooks/use-api.ts` 自动轮询，不依赖手动刷新：

| 页面 | 自动同步间隔 |
|---|---|
| 运营概览 / 会话管理 / 事件检索 / 认证日志 | 5 秒 |
| 账号详情 / 用户管理 / 用户组 / NAS 客户端 / 审计日志 / 系统健康 | 10 秒 |
| 系统设置 | 30 秒，且存在未保存修改时暂停 |

页面切到后台标签页时暂停轮询，切回时立即补一次。每次请求使用
`cache: "no-store"`，表格/图表保留旧数据直到新响应到达，页头
`实时同步 HH:mm:ss` 徽标显示最近一次成功更新时间并随请求脉冲。保存/删除
等写操作仍会立即 `refresh()`，不等待下一个轮询周期。

## 账号/IP 关联

ClickHouse `audit.auth_sessions` 每个客户端 IP 一行，保证同一 IP 的时间段可做 ASOF JOIN：

```sql
SELECT e.*, s.account
FROM audit.zeek_dns e
ASOF LEFT JOIN audit.auth_sessions s
  ON e.client_ip = s.client_ip AND e.ts >= s.start_ts
WHERE e.ts < s.end_ts;
```

- OPNsense RADIUS Accounting 的 Start 包不带 Framed-IP-Address；实时 IP 以 Session API 为准。
- `sessionId` 与 RADIUS `Acct-Session-Id` 对齐，用于对账。
- 打印机等设备会话没有账号：`account = ''`、`principal_type = 'device'`，通过 MAC/资产表补全；UI 中以“设备”展示。
- IP 复用、IPv6 roaming 多地址：collector 拆行；查询时先按时间区间过滤，再按最近 start_ts 取一条。

## 数据边界

- Zeek 不写本地日志；CH writer 内存队列有界，ClickHouse 不可用时丢弃并暴露指标。
- 只保留审计维度字段，不保存 payload/body/文件。
- HTTPS：TLS 1.3 证书链不可见；只记录 SNI/版本/套件/ALPN。
- DNS：只记录可见的明文 DNS；DoH/DoT 盲区由 UI 标记为“不可见”，不伪造。
- 采集面：SPAN 只镜像办公 VLAN；Zeek 启动 BPF 排除服务器/工控/数据中心网段。

## 部署与迁移

- 全部持久数据：`/root/data/volumes/*`
- 全部代码/配置/脚本：`/root/data/stack/*`
- 运行时临时数据：`/root/data/runtime/*`（不持久、不打包）
- 迁移包只包含 `stack/`（代码、compose、配置模板、脚本），排除 `volumes/`、`runtime/`、`.env`、测试数据。
- 新环境：安装 Docker/Compose -> 解压 stack -> 复制 `.env.example` 为 `.env` 填密钥 -> `init-data.sh` -> `docker compose up -d --build`。
- Docker data-root 使用 `/var/lib/docker`，不放入迁移包；新环境重新拉取镜像。
