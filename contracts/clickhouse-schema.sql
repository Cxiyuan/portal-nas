-- ClickHouse schema for 30-user office internet audit.
-- All timestamps are UTC DateTime64(3). Insert ISO-8601 strings or epoch millis.
--
-- deploy/scripts/deploy.sh re-applies this whole file on EVERY deploy,
-- including upgrades of an existing volume. Keep every statement idempotent:
-- CREATE ... IF NOT EXISTS, ALTER TABLE ... ADD COLUMN IF NOT EXISTS, and the
-- intentionally DROP/CREATE'd audit.events view (to keep its definition
-- current). Never add a destructive statement here.

CREATE DATABASE IF NOT EXISTS audit;

-- Zeek conn: 5-tuple + bytes, used for session/volume context.
CREATE TABLE IF NOT EXISTS audit.zeek_conn
(
    ts              DateTime64(3, 'UTC'),
    uid             String,
    client_ip       String,
    server_ip       String,
    server_port     UInt16,
    proto           LowCardinality(String),
    duration        Float64,
    orig_bytes      UInt64,
    resp_bytes      UInt64,
    community_id    String,
    service         LowCardinality(String)
)
ENGINE = MergeTree
PARTITION BY toYYYYMMDD(ts)
ORDER BY (ts, client_ip)
TTL toDateTime(ts) + INTERVAL 180 DAY DELETE;

-- DNS query/answer metadata.
CREATE TABLE IF NOT EXISTS audit.zeek_dns
(
    ts              DateTime64(3, 'UTC'),
    uid             String,
    client_ip       String,
    qname           String,
    qtype           LowCardinality(String),
    rcode           LowCardinality(String),
    answers         Array(String),
    community_id    String
)
ENGINE = MergeTree
PARTITION BY toYYYYMMDD(ts)
ORDER BY (ts, client_ip)
TTL toDateTime(ts) + INTERVAL 180 DAY DELETE;

-- TLS metadata. No decryption. TLS 1.3 certificate fields are expected empty.
CREATE TABLE IF NOT EXISTS audit.zeek_ssl
(
    ts              DateTime64(3, 'UTC'),
    uid             String,
    client_ip       String,
    server_ip       String,
    server_port     UInt16,
    sni             String,
    version         LowCardinality(String),
    cipher          String,
    alpn            LowCardinality(String),
    subject         String,
    issuer          String,
    cert_chain_fps  Array(String),
    established     UInt8 DEFAULT 1,
    community_id    String
)
ENGINE = MergeTree
PARTITION BY toYYYYMMDD(ts)
ORDER BY (ts, client_ip)
TTL toDateTime(ts) + INTERVAL 180 DAY DELETE;

-- Cleartext HTTP only.
CREATE TABLE IF NOT EXISTS audit.zeek_http
(
    ts              DateTime64(3, 'UTC'),
    uid             String,
    client_ip       String,
    server_ip       String,
    server_port     UInt16,
    method          LowCardinality(String),
    host            String,
    uri             String,
    user_agent      String,
    referer         String,
    status_code     UInt16 DEFAULT 0,
    community_id    String
)
ENGINE = MergeTree
PARTITION BY toYYYYMMDD(ts)
ORDER BY (ts, client_ip)
TTL toDateTime(ts) + INTERVAL 180 DAY DELETE;

-- QUIC/HTTP3 metadata. SNI only; no application payload.
CREATE TABLE IF NOT EXISTS audit.zeek_quic
(
    ts              DateTime64(3, 'UTC'),
    uid             String,
    client_ip       String,
    server_ip       String,
    server_port     UInt16,
    sni             String,
    version         LowCardinality(String),
    alpn            LowCardinality(String),
    community_id    String
)
ENGINE = MergeTree
PARTITION BY toYYYYMMDD(ts)
ORDER BY (ts, client_ip)
TTL toDateTime(ts) + INTERVAL 180 DAY DELETE;

-- One row per (client_ip, session). Multi-IP roaming produces multiple rows
-- with the same session_id. ReplacingMergeTree keeps the newest update.
CREATE TABLE IF NOT EXISTS audit.auth_sessions
(
    session_id      String,
    account         String,
    principal_type  LowCardinality(String), -- user | device
    client_ip       String,
    mac             String,
    start_ts        DateTime64(3, 'UTC'),
    end_ts          Nullable(DateTime64(3, 'UTC')),
    updated_ts      DateTime64(3, 'UTC'),
    updated_ms      UInt64,
    auth_method     LowCardinality(String), -- radius | ldap | api | mac | mab
    zone            UInt16,
    nas_id          String,
    bytes_in        UInt64,
    bytes_out       UInt64,
    source          LowCardinality(String), -- session_api | radius | external_portal
    end_reason      String
)
ENGINE = ReplacingMergeTree(updated_ms)
PARTITION BY toYYYYMM(start_ts)
ORDER BY (client_ip, session_id)
TTL toDateTime(start_ts) + INTERVAL 365 DAY DELETE;

-- Current state of each session, deduplicated.
CREATE VIEW IF NOT EXISTS audit.auth_sessions_current AS
SELECT * FROM audit.auth_sessions FINAL;

-- Existing deployments created before status_code/established were added.
-- status_code=0 means "unknown" (old rows or no captured status); it is treated
-- as success so historical data is not lost. Known 4xx/5xx are excluded.
-- established defaults to 1 for old rows and is written as 0/1 for new
-- handshakes.
ALTER TABLE audit.zeek_ssl ADD COLUMN IF NOT EXISTS established UInt8 DEFAULT 1 AFTER cert_chain_fps;
ALTER TABLE audit.zeek_http ADD COLUMN IF NOT EXISTS status_code UInt16 DEFAULT 0 AFTER referer;

-- Useful normalized event view for the UI search endpoint.
-- account is resolved at query time via ASOF JOIN, not stored here.
-- success: DNS NOERROR, TLS established, HTTP 2xx/3xx or unknown status 0,
-- QUIC handshake observed.
-- server_ip is the destination IP for connection events (empty for DNS); it
-- backs the Top IP -> /events?serverIp=... drill-down.
-- Recreate on deploy so the definition stays current.
DROP VIEW IF EXISTS audit.events;
CREATE VIEW audit.events AS
SELECT ts, uid, client_ip, 'dns' AS event_type,
       qname AS host, qname AS target, toString(qtype) AS detail,
       community_id, toUInt8(rcode = 'NOERROR') AS success,
       '' AS server_ip
FROM audit.zeek_dns
UNION ALL
SELECT ts, uid, client_ip, 'tls' AS event_type,
       sni AS host, sni AS target, concat(version, ' / ', alpn) AS detail,
       community_id, established AS success,
       server_ip
FROM audit.zeek_ssl
UNION ALL
SELECT ts, uid, client_ip, 'http' AS event_type,
       host, concat(method, ' ', uri) AS target, user_agent AS detail,
       community_id,
       toUInt8(status_code = 0 OR (status_code >= 200 AND status_code < 400)) AS success,
       server_ip
FROM audit.zeek_http
UNION ALL
SELECT ts, uid, client_ip, 'quic' AS event_type,
       sni AS host, sni AS target, concat(version, ' / ', alpn) AS detail,
       community_id, toUInt8(1) AS success,
       server_ip
FROM audit.zeek_quic;
