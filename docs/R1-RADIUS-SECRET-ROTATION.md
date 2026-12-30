# R1：RADIUS 共享密钥策略与轮换

## 决策

目标状态：**OPNsense 与 FreeRADIUS 统一使用 64 位 hex 共享密钥**
（`openssl rand -hex 32`）。不把 `validate_shared_secret` 放宽到 8 字符；
本次故障使用的 8 字符应急值（已脱敏）与 OPNsense root 口令复用，不应保留。

当前状态（2026-12-30）：**已完成轮换**。`.env` 与 `radius.nas` 均为 64 hex
且 sha256 一致；OPNsense `authserver` 的 `radius_secret` 哈希已比对一致，
`bootstrap-freeradius.sh` 与 `freeradius -XC` 均通过。以下两阶段流程保留，
供后续定期轮换或迁移使用。

当前 `.env` 与 `radius.nas` 不再是 8 字符应急值。轮换前二者一致；在 OPNsense
侧未同步修改前，**不要单边修改 CentOS 侧的 secret**，否则门户会立即认证失败。

## 两阶段轮换（窗口可压到秒级）

### 第 1 步：生成并填入 OPNsense（不写任何文件）

```bash
cd /root/data/stack/deploy
./scripts/rotate-radius-secret.sh --generate-only
```

脚本把新 secret 只打印到 `/dev/tty`（不写 stdout，避免 `tee`/重定向落盘）。
复制该值到 OPNsense：

**System → Access → Servers → 编辑 RADIUS 服务器 → Shared Secret**，保存并
应用。此时 CentOS 侧仍是旧值，门户暂时不可用，应尽快完成第 2 步。

### 第 2 步：落盘并重启 FreeRADIUS

```bash
./scripts/rotate-radius-secret.sh --apply
# 交互式提示 New RADIUS shared secret:，粘贴第 1 步的值（不回显）
```

也可以从权限为 600 的文件读取：

```bash
install -m 600 /dev/null /root/radius.secret
# 把第 1 步的值写入 /root/radius.secret 后：
./scripts/rotate-radius-secret.sh --apply --secret-file /root/radius.secret
rm -f /root/radius.secret
```

`--apply` 会：

1. 校验 `nas` 表中恰好存在一行 `nasname = OPNSENSE_NAS_IP`；
2. 备份 `.env` 为 `.env.bak.<时间戳>`，并打印恢复命令；
3. 更新 `.env` 与 `radius.nas`；
4. 校验两侧 sha256 前 12 位一致；失败时自动恢复 `.env` 和 `nas`；
5. 重启 FreeRADIUS 加载新的 SQL client secret。

`--apply --no-reload` 只落盘不重启，适合先落盘、稍后统一重启的窗口。

### 只重启（不改变 secret）

```bash
./scripts/rotate-radius-secret.sh --reload   # --restart 是别名
```

该模式先校验 `.env` 与 `radius.nas` 一致，再重启；**不会生成新 secret**。
连续执行多次 secret 不变。

### 只检查

```bash
./scripts/rotate-radius-secret.sh --check
```

只打印 `.env`/`nas` 的长度与 sha256 前 12 位，不打印 secret，不修改任何东西。

## 读取 OPNsense 侧 radius_secret 的 sha256（只读）

在能 SSH 登录 OPNsense 的机器上执行（只输出 host 和 hash，不输出 secret）：

```bash
ssh root@10.44.77.254 php <<'PHP'
<?php
$c = simplexml_load_file('/conf/config.xml');
$found = 0;
foreach ($c->xpath('//authserver') as $s) {
    if ((string)$s->type === 'radius') {
        echo (string)$s->host, ' ', substr(hash('sha256', (string)$s->radius_secret), 0, 12), "\n";
        $found++;
    }
}
if ($found === 0) { fwrite(STDERR, "no radius authserver found\n"); exit(1); }
PHP
```

输出形如 `10.44.77.9 <sha256 前 12 位>`。取门户实际使用的那条 RADIUS
记录的 host 与 sha256 前 12 位，与 `--check` 的输出比较。匹配不到时脚本
以非零退出并打印 `no radius authserver found`，不会静默输出空。
该命令只读 `/conf/config.xml`，不修改 OPNsense。

## 验收对照

| 验收项 | 命令 |
|---|---|
| `.env` 与 `nas` 一致、`.env` 权限 600 | `./scripts/rotate-radius-secret.sh --check`；`stat -c '%a' .env` |
| OPNsense 侧 hash 一致 | 上面的 OPNsense PHP 命令，与 `--check` 的 sha256 前 12 位比较 |
| `bootstrap --skip-db` 通过 | `bash scripts/bootstrap-freeradius.sh --skip-db` |
| 错误密码 5 秒内 Reject | 见 R2 健康页/radtest |
| 幂等 | 连续执行 `--apply`（同一 secret）或 `--reload`，`--check` hash 不变 |

## 注意事项

- 不要把 `--generate-only` 的输出重定向、`tee`、贴到聊天或工单。它只写到
  `/dev/tty`；没有控制终端时会直接拒绝。粘贴到 OPNsense 后，清理终端
  scrollback 或关闭该会话。
- 不要在 OPNsense 已填入新值后再次执行 `--generate-only`；那会生成第三个值，
  造成两侧再次不一致。需要重试时用 `--apply` 输入同一个值，或 `--reload`。
- `.env.bak.<时间戳>` 含旧 secret（权限 600）。验证通过、门户登录恢复后，
  删除旧备份或移出主机；不要长期保留多份。脚本成功后会打印备份路径。
- `--apply` 的幂等性已在 64 hex 轮换后验证：同一个值连续执行两次
  `--apply --no-reload`，再执行 `--reload`，`--check` 的 sha256 前 12 位
  保持不变。8 字符应急值仍会被 `validate_shared_secret` 拒绝，这是预期行为。
- 轮换属于运维动作，需要 Owner 批准并在维护窗口执行。
- 新环境部署时由操作员生成 64 hex secret，并同步写入 OPNsense；迁移包不包含
  `.env` 实际值。
- 在 OPNsense 上以 root 改完 `radius_secret` / `radius_timeout` 后，必须确认
  `/conf/config.xml` 仍是 `wwwonly:wheel 0640`：

  ```sh
  ls -l /conf/config.xml          # 期望 -rw-r----- wwwonly wheel
  chown wwwonly:wheel /conf/config.xml && chmod 0640 /conf/config.xml
  ```

  回写方式如果是“root 新建临时文件再 mv/cp 覆盖”，属主会变成 `root:wheel`，
  门户 PHP（以 `wwwonly` 运行）读不到配置，所有 `/api/captiveportal/*`
  立即返回 HTTP 500 `Unexpected error`，日志
  `/var/lib/php/tmp/PHP_errors.log` 记录 `flock(): Argument #1 ($stream)
  must be of type resource, false given`。2026-12-29 轮换时实际发生过一次。
