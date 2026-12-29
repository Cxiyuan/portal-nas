##! Script API for the ClickHouseWriter plugin.
##!
##! The native writer component is registered as Log::WRITER_CLICKHOUSE.
##! Filters pass their configuration as a table[string] of string; the
##! ClickHouseWriter::Info record below is a typed convenience wrapper that is
##! converted by ClickHouseWriter::to_config().

module ClickHouseWriter;

export {
	## Configuration for one ClickHouse writer filter.
	type Info: record {
		## ClickHouse HTTP endpoint, e.g. "http://clickhouse:8123".
		## Must not contain a query string.
		url: string &default="http://127.0.0.1:8123";

		## Target database. Must already exist.
		database: string &default="audit";

		## ClickHouse user and password (HTTP Basic auth).
		user: string &default="default";
		password: string &default="";

		## Prefix prepended to the Zeek log path to form the table name:
		## table = table_prefix + path (for example "zeek_" + "conn").
		table_prefix: string &default="zeek_";

		## Maximum rows per HTTP INSERT.
		batch_size: count &default=1000;

		## Maximum time rows wait in the sender queue before a batch is sent.
		## Zeek's own Log::flush_interval (1s by default) also triggers a
		## flush, so the effective latency is the smaller of the two.
		flush_interval_ms: count &default=1000;

		## Maximum number of serialized rows kept in memory per writer. When
		## the queue is full, new rows are dropped and counted.
		queue_limit: count &default=10000;

		## Per-request total timeout (connect + transfer) in milliseconds.
		timeout_ms: count &default=5000;

		## Compress HTTP request bodies with gzip.
		gzip: bool &default=F;
	};

	## Convert an Info record into the table[string] of string expected by
	## Log::Filter$config.
	global to_config: function(info: Info): table[string] of string;

	## Add a ClickHouse filter for one log stream.
	global add_filter: function(id: Log::ID, name: string, path: string, info: Info): bool;
}

function to_config(info: Info): table[string] of string
	{
	local cfg: table[string] of string = table(
		["url"] = info$url,
		["database"] = info$database,
		["user"] = info$user,
		["password"] = info$password,
		["table_prefix"] = info$table_prefix,
		["batch_size"] = fmt("%d", info$batch_size),
		["flush_interval_ms"] = fmt("%d", info$flush_interval_ms),
		["queue_limit"] = fmt("%d", info$queue_limit),
		["timeout_ms"] = fmt("%d", info$timeout_ms),
		["gzip"] = (info$gzip ? "T" : "F")
	);

	return cfg;
	}

function add_filter(id: Log::ID, name: string, path: string, info: Info): bool
	{
	return Log::add_filter(id, [
		$name = name,
		$writer = Log::WRITER_CLICKHOUSE,
		$path = path,
		$config = to_config(info)
	]);
	}
