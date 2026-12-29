# 项目待办 / 搁置任务

更新：2026-12-29

## 当前优先级

后台管理系统（shadcn/ui 重构后的 Web 控制台）优先。Zeek gait/JA4/Flink 行为画像任务暂时搁置，不在当前迭代排期。

## 搁置：Zeek gait + JA4 + Flink 翻墙概率画像

### Phase 0（未开始）

- 在 `zeek/Dockerfile` 中基于 `zeek/zeek:9.0.2` 构建并验证 `zeek/foxio/ja4`（固定 v1.1.0 或 commit；9.0.2 非官方测试目标，需 btest + pcap）。
- 接入 `sandialabs/gait`（固定 commit；可去掉 SSH 相关脚本），验证 9.0.2 下 RTT/MSS/TCP options 字段。
- 扩展 `zeek/clickhouse-writer/src/ClickHouseWriter.cc`：
  - conn: gait 字段、JA4T/JA4L、pkts/bytes、conn_state/history
  - ssl: ja4/ja4s/min_rtt/handshake duration
  - http: ja4h（仅明文）
- 扩展 `contracts/clickhouse-schema.sql`，数值字段尽量 Nullable。
- 保持 `Log::default_writer=WRITER_NONE`，只保留 conn/dns/ssl/http/quic 五个 filter，不新增日志流，不落盘。
- 关闭 JA4 raw、JA4X、JA4SSH、JA4D、JA4N；QUIC 没有 JA4，只能继续用 quic.log 的 SNI/ALPN。
- 法务确认 FoxIO License：JA4 本身 BSD-3；JA4S/H/X/L 等为 FoxIO License 1.1，对外销售/托管服务需 OEM 授权。

### Phase 1（未开始）

- ClickHouse 规则/物化视图：VPN 端口、已知 provider SNI、DoH、MSS/RTT 异常、JA4/TCP 不匹配、上传占比。
- Python 轻量 scorer 定时读 ClickHouse，写 `vpn_scores`（概率/原因/证据/model_version）。
- UI 只做“风险提示 + 人工复核队列”，不自动封禁、不自动处分。

### Phase 2（未开始）

- 有足够人工确认标签后，再上逻辑回归/GBDT/ONNX；概率校准、SHAP、漂移监控、shadow mode。

### Phase 3（未开始，需资源升级）

- 只有出现亚分钟实时、多探针、复用 probe Kafka 链路等明确需求时才引入 Flink 2.3.1 + Kafka KRaft。
- 当前 4C/5.7G 主机不够：现有容器 limit 约 3840MiB，Flink JM+TM 约 3.3GB + Kafka 0.5–1GB 会超限；至少升级 16GB 或拆独立分析 VM。
- 官方 ClickHouse Flink connector 当前偏 sink-only，不能假设可直接作为 Flink 2.3.1 流式 source。

### 关键限制

- gait/JA4 是特征源，不是 VPN 检测器。
- WireGuard/Shadowsocks/VMess/Hysteria/TUIC 等无可用 TLS ClientHello；uTLS 可伪装；ECH/DoH 会造成盲区。
- 概率不是证据；必须多信号、人工复核、白名单（企业 VPN、iCloud Private Relay、CDN、运维 SSH 等）。

## 其他待办

- OPNsense API Key 在 Web UI 配置后，启动 collector 并做门户→账号关联端到端验收。
- P1-5 空列表分支自动化测试。
- CH 25.8 `FINAL` + `ASOF` 抽样比对、OPNsense sessionId 复用、QUIC ALPN 字段、丢行指标导出方式。
