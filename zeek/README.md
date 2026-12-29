# Zeek 9.0.2 → ClickHouse audit writer

This directory contains a Zeek logging writer plugin (`ClickHouseWriter`) that
sends exactly five Zeek logs — `conn`, `dns`, `ssl`, `http`, `quic` — directly
to ClickHouse over its HTTP interface. It never opens a local Zeek log file.

The plugin is intended for the bare-mode sensor described in
`../docs/ARCHITECTURE.md` and writes into the tables defined by
`../contracts/clickhouse-schema.sql`.

```
office VLAN SPAN
  -> Zeek 9.0.2 (-b, only conn/dns/ssl/http/quic)
  -> ClickHouseWriter (in-memory batches, HTTP INSERT ... FORMAT JSONEachRow)
  -> ClickHouse audit.zeek_conn / zeek_dns / zeek_ssl / zeek_http / zeek_quic
```

## Layout

```
zeek/
├── Dockerfile                     multi-stage image (zeek/zeek:9.0.2)
├── docker-entrypoint.sh           runs `zeek -b -i $ZEEK_IFACE site/local.zeek`
├── site/local.zeek                bare-mode site configuration
├── .dockerignore
└── clickhouse-writer/
    ├── CMakeLists.txt
    ├── VERSION
    ├── scripts/ClickHouseWriter/__load__.zeek
    └── src/
        ├── Plugin.h / Plugin.cc   plugin component registration
        └── ClickHouseWriter.h/.cc WriterBackend implementation
```

## How it works

- **One writer instance per log filter.** Each filter has its own bounded
  in-memory queue and sender thread.
- **DoWrite() never blocks on the network.** It converts a Zeek log record to
  one `JSONEachRow` object, only emitting the mapped columns, and pushes it
  into the queue. When the queue is full (`queue_limit`), new rows are dropped
  and counted.
- **Batching.** A sender thread drains up to `batch_size` rows or waits at most
  `flush_interval_ms`. `Log::flush()`/the periodic logging flush also asks the
  writer to send pending rows. HTTP requests are
  `POST <url>/?query=INSERT%20INTO%20<db>.<table>%20FORMAT%20JSONEachRow`.
- **Retries.** Up to 3 attempts with 250 ms / 500 ms backoff for libcurl
  errors, HTTP 429 and HTTP 5xx. HTTP 4xx (bad schema, auth, missing table) is
  not retried because it will not succeed. If ClickHouse committed a batch but
  the response was lost (for example, a timeout on the response path), the
  retry inserts the batch again; the schema uses plain MergeTree tables without
  deduplication, so duplicate rows are possible in that failure mode.
- **Optional gzip.** Set `gzip=T` / `CLICKHOUSE_GZIP=1`; request bodies are
  compressed with zlib and sent with `Content-Encoding: gzip`.
- **No disk buffer.** A ClickHouse outage can only cause drops: after a batch
  exhausts its retries, and after the queue fills. Nothing is written to local
  storage and nothing is replayed after a Zeek restart. Counters are reported
  through Zeek's reporter (warnings rate-limited to once per minute; a stats
  line every 60 s when counters change).
- **Only five log filters, no local log output.** `site/local.zeek` redefines
  `Log::default_writer` to `Log::WRITER_NONE` and adds ClickHouse filters only
  for conn/dns/ssl/http/quic. The base protocol scripts transitively pull in
  framework support (notice/weird/files/x509 analyzers) so DNS/TLS metadata
  can be parsed; any streams those frameworks create have only the discard
  default filter, so no notice.log, weird.log, files.log or x509.log is
  written.
- **Graceful shutdown.** `DoFinish()` drains the queue for at most 10 seconds,
  then drops the remainder. Use a Docker stop timeout larger than that
  (`--stop-timeout 30`).

## Build

### Docker (recommended)

The multi-stage build uses the exact `zeek/zeek:9.0.2` release for both the
plugin build and the runtime, so the plugin ABI always matches Zeek.

```sh
cd /path/to/stack/zeek
docker build -t audit-zeek:9.0.2 .
```

The builder stage installs `build-essential`, `cmake`, `pkg-config`,
`libcurl4-openssl-dev` and `zlib1g-dev`, builds the plugin with
`zeek_add_plugin()`, and installs it into Zeek's plugin directory. The runtime
stage adds only the libcurl runtime (`libcurl4t64` on Debian 13, falling back
to `libcurl4`), the installed plugin and `site/local.zeek`.

### Native build (CentOS/RHEL example)

Zeek 9.0.2 must be installed from source with its development files
(`zeek-config`, headers and `share/zeek/cmake`). Do not mix a plugin built
against one Zeek build with another Zeek binary.

```sh
sudo dnf install -y cmake gcc-c++ make libcurl-devel zlib-devel

cd /path/to/stack/zeek
cmake -S clickhouse-writer -B clickhouse-writer/build \
      -DCMAKE_BUILD_TYPE=Release
cmake --build clickhouse-writer/build --parallel
sudo cmake --install clickhouse-writer/build

sudo install -m 0644 site/local.zeek /usr/local/zeek/share/zeek/site/local.zeek
```

`CMakeLists.txt` locates Zeek through `zeek-config --cmake_dir`; pass
`-DZEEK_CMAKE_DIR=...` if `zeek-config` is not on `PATH`. `cmake --install`
installs a plugin package into `$(zeek-config --plugin_dir)` (normally
`/usr/local/zeek/lib/zeek/plugins`).

## Run

Docker with a SPAN interface visible in the host network namespace:

```sh
# ZEEK_CAPTURE_FILTER below is a placeholder exclusion of server/industrial
# subnets; replace it with the real non-office networks.
docker run -d --name zeek-audit \
  --net=host --cap-add=NET_RAW --cap-add=NET_ADMIN \
  --stop-timeout 30 \
  -e ZEEK_IFACE=eth1 \
  -e ZEEK_CAPTURE_FILTER='not (net 192.168.50.0/24 or net 10.99.0.0/16)' \
  -e CLICKHOUSE_URL=http://127.0.0.1:8123 \
  -e CLICKHOUSE_DATABASE=audit \
  -e CLICKHOUSE_USER=default \
  -e CLICKHOUSE_PASSWORD='change-me' \
  audit-zeek:9.0.2
```

Native:

```sh
sudo ZEEK_IFACE=eth1 CLICKHOUSE_URL=http://127.0.0.1:8123 \
  sh ./docker-entrypoint.sh
# equivalent to:
#   zeek -b -i eth1 /usr/local/zeek/share/zeek/site/local.zeek
```

`-b` is important: it prevents the default policy scripts from loading. In
bare mode Zeek does **not** auto-activate dynamic plugins, so
`site/local.zeek` uses `@load-plugin ClickHouse::Writer` before
`@load ClickHouseWriter`.

### Environment variables

| Variable | Default in `site/local.zeek` | Meaning |
|---|---|---|
| `ZEEK_IFACE` | — (required) | Capture interface (SPAN/mirror). |
| `ZEEK_CAPTURE_FILTER` | empty | Optional BPF filter passed as `-f`. |
| `ZEEK_LOCAL_SCRIPT` | `/usr/local/zeek/share/zeek/site/local.zeek` | Site script path. |
| `CLICKHOUSE_URL` | `http://clickhouse:8123` | ClickHouse HTTP endpoint; no query string. |
| `CLICKHOUSE_DATABASE` | `audit` | Database that must already exist. |
| `CLICKHOUSE_USER` | `default` | HTTP Basic auth user. |
| `CLICKHOUSE_PASSWORD` | empty | HTTP Basic auth password. |
| `CLICKHOUSE_TABLE_PREFIX` | `zeek_` | Table name = prefix + Zeek log path. |
| `CLICKHOUSE_BATCH_SIZE` | `1000` | Max rows per INSERT. |
| `CLICKHOUSE_FLUSH_INTERVAL_MS` | `1000` | Max queue wait before sending. |
| `CLICKHOUSE_QUEUE_LIMIT` | `10000` | Max serialized rows kept in memory per writer. |
| `CLICKHOUSE_TIMEOUT_MS` | `5000` | Per-HTTP-request timeout. |
| `CLICKHOUSE_GZIP` | `0` | `1/true/t/yes/on` enables gzip request bodies. |

The writer has built-in defaults for an empty URL/database/user and reads
`CLICKHOUSE_*` environment variables when the filter does not supply a value.
`site/local.zeek` reads the environment explicitly with `getenv()` and passes
the resolved values into every filter, so both paths agree in the Docker
deployment.

### Zeek script configuration record

The filter config is passed as `table[string] of string`, so
`ClickHouseWriter::Info` is a typed convenience record converted by
`ClickHouseWriter::to_config()`. `ClickHouseWriter::add_filter()` adds one
filter:

```zeek
local cfg = ClickHouseWriter::Info(
    $url = "http://127.0.0.1:8123",
    $database = "audit",
    $user = "default",
    $password = "secret",
    $table_prefix = "zeek_",
    $batch_size = 1000,
    $flush_interval_ms = 1000,
    $queue_limit = 10000,
    $timeout_ms = 5000,
    $gzip = F
);

ClickHouseWriter::add_filter(Conn::LOG, "clickhouse-conn", "conn", cfg);
```

`site/local.zeek` adds filters only for `Conn::LOG`, `DNS::LOG`, `SSL::LOG`,
`HTTP::LOG` and `QUIC::LOG` (the last one only if the Spicy QUIC analyzer is
present).

## Field mapping

Flattened Zeek field names use the logging framework's default `.` scope
separator (`id.orig_h`). The writer accepts `id_orig_h` variants as well.

### `audit.zeek_conn`

| Zeek field | ClickHouse column | Type emitted |
|---|---|---|
| `ts` | `ts` | DateTime64(3) string, UTC |
| `uid` | `uid` | String |
| `id.orig_h` | `client_ip` | String |
| `id.resp_h` | `server_ip` | String |
| `id.resp_p` | `server_port` | UInt16 number |
| `proto` | `proto` | String |
| `duration` | `duration` | Float64 number (omitted if unset) |
| `orig_bytes` | `orig_bytes` | UInt64 number (omitted if unset) |
| `resp_bytes` | `resp_bytes` | UInt64 number (omitted if unset) |
| `community_id` | `community_id` | String (see community ID note) |
| `service` | `service` | String (comma-separated in Zeek 9) |

### `audit.zeek_dns`

| Zeek field | ClickHouse column |
|---|---|
| `ts` | `ts` |
| `uid` | `uid` |
| `id.orig_h` | `client_ip` |
| `query` | `qname` |
| `qtype_name` | `qtype` |
| `rcode_name` | `rcode` |
| `answers` (`vector of string`) | `answers` (Array(String)) |
| `community_id` | `community_id` (normally empty) |

### `audit.zeek_ssl`

| Zeek field | ClickHouse column |
|---|---|
| `ts` | `ts` |
| `uid` | `uid` |
| `id.orig_h` | `client_ip` |
| `id.resp_h` | `server_ip` |
| `id.resp_p` | `server_port` |
| `server_name` | `sni` |
| `version` | `version` |
| `cipher` | `cipher` |
| `next_protocol` | `alpn` |
| `subject` | `subject` |
| `issuer` | `issuer` |
| `cert_chain_fps` (`vector of string`) | `cert_chain_fps` (Array(String)) |
| `community_id` | `community_id` (normally empty) |

### `audit.zeek_http`

| Zeek field | ClickHouse column |
|---|---|
| `ts` | `ts` |
| `uid` | `uid` |
| `id.orig_h` | `client_ip` |
| `id.resp_h` | `server_ip` |
| `id.resp_p` | `server_port` |
| `method` | `method` |
| `host` | `host` |
| `uri` | `uri` |
| `user_agent` | `user_agent` |
| `referrer` | `referer` |
| `community_id` | `community_id` (normally empty) |

### `audit.zeek_quic`

| Zeek field | ClickHouse column |
|---|---|
| `ts` | `ts` |
| `uid` | `uid` |
| `id.orig_h` | `client_ip` |
| `id.resp_h` | `server_ip` |
| `id.resp_p` | `server_port` |
| `server_name` | `sni` |
| `version` | `version` |
| `client_protocol` | `alpn` |
| `community_id` | `community_id` (normally empty) |

String columns that are absent in a record are sent as `""`; array columns
are sent as `[]`. Numeric fields that are not logged are omitted, so
ClickHouse applies the column's type default (`0`). This affects optional
`duration`/`orig_bytes`/`resp_bytes`, which cannot be represented as NULL by
the current schema.

## ClickHouse expectations

- The schema in `../contracts/clickhouse-schema.sql` must already be applied.
  The writer does not create databases or tables.
- `ts` is inserted as a quoted UTC string with millisecond precision, e.g.
  `"2026-12-29 00:46:00.123"`. The columns are
  `DateTime64(3, 'UTC')`.
- Request format is `JSONEachRow`; the body is one JSON object per line.
- The configured user needs `INSERT` on the five tables. Basic auth is sent
  over the configured URL; use HTTPS or a trusted private network if the
  password must not cross the network in clear text.
- HTTP 4xx responses (missing table, wrong column, bad user, invalid JSON) are
  not retried; the affected batch is dropped and reported.

## Verification

```sh
# Plugin is visible to Zeek in the image (entrypoint overridden for -N)
docker run --rm --entrypoint zeek audit-zeek:9.0.2 -N | grep -i clickhouse

# In a running sensor's stdout/stderr, look for lines like:
#   ClickHouseWriter: writing audit.zeek_conn via http://... (batch=1000, ...)
#   clickhouse-conn: enqueued=... sent=... failed=... dropped_queue=...

# In ClickHouse:
clickhouse-client --query "SELECT count() FROM audit.zeek_conn"
clickhouse-client --query "SELECT ts, client_ip, qname, qtype, answers FROM audit.zeek_dns ORDER BY ts DESC LIMIT 5"
```

## Known risks and limitations

1. **Not built in this workspace.** The code was written against the Zeek
   9.0.2 source tree and the `zeek/zeek:9.0.2` Dockerfile, but no local
   cmake/make/docker run was performed. Verify on the target CentOS VM or
   with the Docker build before deployment.
2. **Exact Zeek ABI.** The plugin is a dynamic plugin and must be built against
   the same Zeek build it runs with (the image does this). Minor Zeek upgrades,
   or a distro Zeek built with different flags/dependencies, may require a
   rebuild. The writer uses the public `WriterBackend`,
   `threading::Field`/`threading::Value` and `WriterInfo` APIs as of 9.0.2.
3. **Bare-mode plugin activation.** `-b` disables automatic dynamic plugin
   activation. `site/local.zeek` uses
   `@load-plugin ClickHouse::Writer`; if the plugin package is renamed, update
   both the CMake plugin name and this directive.
4. **community_id availability.** Zeek does not natively put `community_id`
   into `dns.log`, `ssl.log`, `http.log` or `quic.log`. `site/local.zeek` adds
   it to `conn.log` with the built-in `community_id_v1()` (equivalent to
   `policy/protocols/conn/community-id-logging.zeek`), so only
   `zeek_conn.community_id` is populated. The other four tables receive an
   empty string. No value is invented. If you remove the inline hook, conn's
   column is empty unless you load the policy script explicitly (which the
   bare-mode rules here avoid).
5. **Certificate fields.** `subject`, `issuer` and `cert_chain_fps` are only
   populated when Zeek actually sees a certificate. TLS 1.3 encrypts the
   certificate handshake, so these columns are usually empty for modern TLS.
   `base/protocols/ssl` transitively loads the files/x509 analyzers to extract
   fingerprints; no `x509.log` is written because the default writer is NONE.
   If a future Zeek removes these `SSL::Info` fields, the writer logs a warning
   and leaves the ClickHouse columns empty.
6. **QUIC SNI is best-effort.** QUIC v1 encrypts handshake data after the
   Initial packet, and Encrypted Client Hello hides SNI. `server_name` and
   `client_protocol` (ALPN) can be empty; no payload is recorded.
7. **Cleartext HTTP only.** The `http` log is the HTTP analyzer's cleartext
   traffic. HTTPS requests are represented by TLS/`ssl` metadata, not URLs.
8. **Optional numeric fields become 0.** The schema columns are NOT NULL, so
   an absent `duration`/`orig_bytes`/`resp_bytes` is not distinguishable from
   a measured zero. This is a schema limitation; the writer omits unknown
   values rather than inventing them.
9. **No replay / no disk buffer.** ClickHouse downtime, HTTP 4xx errors or a
   full queue lose data. The counters show how much. Plan monitoring around
   the reporter's warnings and ClickHouse row counts.
10. **Retries can duplicate rows.** If ClickHouse inserts a batch but the HTTP
    response is lost (timeout/reset), the retry writes the same rows again.
    The schema uses plain MergeTree tables without insert deduplication, so a
    query may see duplicate rows after such a failure. This is the trade-off
    for retrying; de-duplicate in queries if it matters.
11. **Batching latency is bounded by Zeek.** Zeek's logging framework buffers
    up to `Log::write_buffer_size` (1000) rows and flushes every
    `Log::flush_interval` (1 s). The backend additionally batches, but a
    `flush_interval_ms` above ~1000 does not delay rows much beyond Zeek's
    own flush. Increase `batch_size` for larger INSERTs.
12. **Invalid UTF-8 strings.** Control characters are JSON-escaped, but other
    non-UTF-8 bytes in URIs/user agents pass through. ClickHouse may reject
    such a batch; the batch is dropped and reported. URI/UA fields are
    normally valid UTF-8.
13. **SPAN/filter hygiene is operational.** Mirroring server or data-center
    VLANs inflates storage and can associate traffic with the wrong client IP.
    Exclude them on the switch or with `ZEEK_CAPTURE_FILTER`.
14. **Credentials.** The password is held in memory and sent via HTTP Basic
    auth. Plain HTTP exposes it on the network; use a private link, a
    TLS-terminating proxy (an `https://` URL) or ClickHouse's network
    restrictions.
15. **Shutdown timing.** The writer's internal drain deadline is 10 seconds.
    Docker's default stop timeout is 10 seconds; use `--stop-timeout 30` so
    Zeek can finish flushing before SIGKILL. Retries started after shutdown use
    a 2 s timeout, but a request already in flight when shutdown begins can
    still run up to the configured `timeout_ms`; keep that value modest.
16. **Package naming differs by base image.** The Docker build assumes the
    Debian 13-based `zeek/zeek:9.0.2` image (`libcurl4t64`,
    `libcurl4-openssl-dev`, `zlib1g-dev`). On CentOS/RHEL use `libcurl-devel`
    and `zlib-devel`; on older Debian use `libcurl4` (the Dockerfile already
    falls back).
17. **QUIC analyzer availability.** QUIC is a Spicy analyzer. On a Zeek built
    with `--disable-spicy`, `QUIC::LOG` does not exist; `site/local.zeek`
    guards the QUIC filter with `@ifdef` and simply omits it.
