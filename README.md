# 办公网认证审计系统（Portal NAS）

OPNsense 强制门户 + FreeRADIUS + MariaDB + Zeek + ClickHouse + Next.js 组成的
办公网认证审计栈：门户登录、RADIUS 认证、会话/IP 审计、事件检索与管理后台。

## 目录

| 路径 | 内容 |
|---|---|
| `apps/web/` | Next.js 15 管理后台（standalone 输出，端口 3000） |
| `services/session-collector/` | OPNsense 会话采集器（Python 3.12） |
| `deploy/ops-agent/` | 受 token 保护、可重启容器的运维代理 |
| `zeek/` | Zeek 9.0.2 镜像与 ClickHouse writer 插件 |
| `deploy/` | Compose、部署脚本、FreeRADIUS/MariaDB/ClickHouse 配置 |
| `contracts/` | MariaDB / ClickHouse schema |
| `docs/` | 架构、API、配置与验收文档 |

## 镜像

GitHub Actions（`.github/workflows/images.yml`）在 `linux/amd64` 上构建并推送到
GHCR：

| 服务 | 镜像 | 构建上下文 |
|---|---|---|
| Web | `ghcr.io/cxiyuan/portal-nas-web` | `apps/web` |
| ops-agent | `ghcr.io/cxiyuan/portal-nas-ops-agent` | `deploy/ops-agent` |
| session-collector | `ghcr.io/cxiyuan/portal-nas-session-collector` | `services/session-collector` |
| Zeek | `ghcr.io/cxiyuan/portal-nas-zeek` | `zeek` |

- `push` 到 `main`：推送 `latest` 与 `sha-<short>`；PR 只构建不推送。
- 生产部署建议固定 `sha-<short>`，不要跟 `latest`。
- 拉取、登录与可见性设置见 [`deploy/README.md`](deploy/README.md) 的
  “Images from CI (GHCR)” 一节。

## 本地构建 / 运行

```bash
cd deploy
cp .env.example .env      # 填入真实密钥；.env 不会被提交
vi .env
./scripts/deploy.sh       # 本地构建镜像并启动整套服务
```

只用 Docker Compose 时：

```bash
cd deploy
docker compose build      # 构建四个应用镜像
docker compose up -d
```

采集器测试：

```bash
services/session-collector/run-tests.sh
```

## 部署与配置

- 部署、迁移、备份与故障排查：[`deploy/README.md`](deploy/README.md)
- 运行时配置与 R4 内存/查询参数：[`docs/CONFIG.md`](docs/CONFIG.md)
- 架构与数据流：[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
- HTTP API：[`docs/API.md`](docs/API.md)

## 安全

仓库不包含 `.env`、运行时数据、日志、构建产物或密钥。所有部署密钥由操作员在
目标主机生成（`openssl rand -hex 32`）；Compose 通过环境变量注入。公开仓库中的
验收文档已对真实客户端地址、账号姓名和凭据做脱敏处理。
