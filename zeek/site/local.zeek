##! Site configuration for the bare-mode Zeek sensor.
##!
##! This sensor receives a SPAN/mirror feed of the office VLAN and ships only
##! the auditing metadata of five protocols (conn/dns/ssl/http/quic) to
##! ClickHouse through the ClickHouseWriter plugin. It never writes Zeek log
##! files to disk and intentionally does not load the default notice, weird,
##! file-extraction, x509 log or policy/security scripts.
##!
##! Capture / SPAN notes
##! --------------------
##! - Attach Zeek to the mirror/SPAN interface, for example:
##!       zeek -b -i eth1 /usr/local/zeek/share/zeek/site/local.zeek
##!   or run the container with --net=host and ZEEK_IFACE=eth1.
##! - Mirror only the office VLAN. Servers, industrial and data-center VLANs
##!   must be excluded upstream on the switch or with an explicit BPF filter,
##!   for example (replace the placeholder subnets with the real ones):
##!       zeek -b -i eth1 \
##!         -f 'not (net 192.168.50.0/24 or net 10.99.0.0/16)' \
##!         site/local.zeek
##!   The container entrypoint passes ZEEK_CAPTURE_FILTER as -f when set.
##! - Do not mirror the management VLAN and do not enable promiscuous capture
##!   on the management NIC.
##! - HTTPS/QUIC content is never decrypted. Only SNI/ALPN, TLS version/cipher
##!   and (for TLS <= 1.2, when visible) certificate metadata are recorded.
##!
##! No local log files
##! ------------------
##! - Log::default_writer is set to WRITER_NONE, so every stream created by
##!   the base protocol scripts has a discard-only default filter.
##! - The base protocol scripts transitively pull in framework support
##!   (notice/weird/files/x509 analyzers) so that DNS/TLS metadata can be
##!   parsed. Those frameworks may create log streams, but they only have the
##!   discard default filter here; no notice.log, weird.log, files.log or
##!   x509.log is ever written.
##! - The only filters added below are the five ClickHouse filters. No ASCII
##!   writer and no rotation is configured here.
##! - When ClickHouse is unavailable the writer drops rows from its bounded
##!   in-memory queue. Nothing is spilled to disk and nothing is replayed
##!   after a restart.
##!
##! Bare-mode note: Zeek does not auto-activate dynamic plugins under -b, so
##! @load-plugin is required before @load of the plugin's script directory.

@load base/protocols/conn
@load base/protocols/dns
@load base/protocols/ssl
@load base/protocols/http
@load base/protocols/quic

# Activate the dynamic plugin (no-op if already active) and load its script
# API (ClickHouseWriter::Info / add_filter).
@load-plugin ClickHouse::Writer
@load ClickHouseWriter

redef Log::default_writer = Log::WRITER_NONE;
redef Log::enable_remote_logging = F;

# Add the standard Community ID to conn.log without loading the policy script
# policy/protocols/conn/community-id-logging.zeek. community_id_v1 is a core
# built-in; this is the same computation as that script with its defaults.
#
# If you later load the community-id policy explicitly, delete this block to
# avoid redefining Conn::Info twice.
redef record Conn::Info += {
	community_id: string &optional &log;
};

event new_connection(c: connection) &priority=5
	{
	if ( c?$conn )
		c$conn$community_id = community_id_v1(c$id);
	}

# ---------------------------------------------------------------------------
# Environment helpers. Docker passes ClickHouse settings through the
# environment; values may also be set explicitly in the calls below.
# ---------------------------------------------------------------------------

function ch_env_str(name: string, fallback: string): string
	{
	local value = getenv(name);
	return value == "" ? fallback : value;
	}

function ch_env_count(name: string, fallback: count): count
	{
	local value = getenv(name);
	if ( value == "" )
		return fallback;

	local parsed = to_count(value);
	return parsed == 0 ? fallback : parsed;
	}

function ch_env_bool(name: string, fallback: bool): bool
	{
	local value = to_lower(getenv(name));
	if ( value == "" )
		return fallback;

	return value == "1" || value == "true" || value == "t" || value == "yes" ||
	       value == "on";
	}

event zeek_init() &priority=-10
	{
	local cfg = ClickHouseWriter::Info(
		$url = ch_env_str("CLICKHOUSE_URL", "http://clickhouse:8123"),
		$database = ch_env_str("CLICKHOUSE_DATABASE", "audit"),
		$user = ch_env_str("CLICKHOUSE_USER", "default"),
		$password = ch_env_str("CLICKHOUSE_PASSWORD", ""),
		$table_prefix = ch_env_str("CLICKHOUSE_TABLE_PREFIX", "zeek_"),
		$batch_size = ch_env_count("CLICKHOUSE_BATCH_SIZE", 1000),
		$flush_interval_ms = ch_env_count("CLICKHOUSE_FLUSH_INTERVAL_MS", 1000),
		$queue_limit = ch_env_count("CLICKHOUSE_QUEUE_LIMIT", 10000),
		$timeout_ms = ch_env_count("CLICKHOUSE_TIMEOUT_MS", 5000),
		$gzip = ch_env_bool("CLICKHOUSE_GZIP", F)
	);

	local filters: table[Log::ID] of string = table(
		[Conn::LOG] = "conn",
		[DNS::LOG] = "dns",
		[SSL::LOG] = "ssl",
		[HTTP::LOG] = "http"
	);

	# The QUIC analyzer is a Spicy analyzer. If Zeek was built without Spicy,
	# base/protocols/quic is empty and QUIC::LOG does not exist.
	@ifdef ( QUIC::LOG )
	filters[QUIC::LOG] = "quic";
	@endif

	for ( id in filters )
		{
		local path = filters[id];
		local filter_name = fmt("clickhouse-%s", path);

		if ( ! ClickHouseWriter::add_filter(id, filter_name, path, cfg) )
			Reporter::error(fmt("ClickHouseWriter: failed to add filter %s for %s",
			                    filter_name, path));
		}
	}
