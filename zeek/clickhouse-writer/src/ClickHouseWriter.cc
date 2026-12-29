// ClickHouseWriter implementation.
//
// Design:
//   - DoWrite() serializes one Zeek log record into a JSONEachRow object and
//     appends it to a bounded in-memory queue. It never performs network I/O.
//   - A dedicated sender thread drains the queue (batch_size rows or after
//     flush_interval_ms) and POSTs the batch to ClickHouse via libcurl.
//   - When ClickHouse is unavailable, the queue is allowed to fill; further
//     rows are dropped and counters are reported through Zeek's reporter.
//     Nothing is buffered on disk.
//   - DoFlush()/DoFinish() request a drain; DoFinish() waits for a bounded
//     amount of time before dropping the remaining queue.

#include "ClickHouseWriter.h"

#include <arpa/inet.h>
#include <curl/curl.h>
#include <zlib.h>

#include <algorithm>
#include <cctype>
#include <cerrno>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <limits>
#include <system_error>
#include <utility>

namespace zeek::plugin::detail::ClickHouse_Writer {

using zeek::logging::WriterBackend;
using zeek::threading::Field;
using zeek::threading::Value;

namespace {

constexpr int kMaxHttpAttempts = 3;
constexpr int kShutdownDrainSeconds = 10;
constexpr std::size_t kMaxCapturedResponse = 8192;
constexpr std::size_t kMaxErrorText = 400;

// ---------------------------------------------------------------------------
// Configuration helpers
// ---------------------------------------------------------------------------

std::string ConfigValue(const WriterBackend::WriterInfo& info, const char* key) {
    auto it = info.config.find(key);
    if ( it == info.config.end() || it->second == nullptr )
        return {};

    return it->second;
}

std::string EnvValue(const char* name) {
    const char* value = std::getenv(name);
    return value ? value : "";
}

std::string ConfigOrEnv(const WriterBackend::WriterInfo& info, const char* key, const char* env,
                        const char* fallback) {
    std::string value = ConfigValue(info, key);
    if ( ! value.empty() )
        return value;

    value = EnvValue(env);
    if ( ! value.empty() )
        return value;

    return fallback;
}

// Like ConfigOrEnv(), but an explicitly present (even empty) filter config
// value wins. Used for table_prefix, where "" is a meaningful setting.
std::string ConfigPresenceOrEnv(const WriterBackend::WriterInfo& info, const char* key, const char* env,
                                const char* fallback) {
    auto it = info.config.find(key);
    if ( it != info.config.end() && it->second != nullptr )
        return it->second;

    std::string value = EnvValue(env);
    if ( ! value.empty() )
        return value;

    return fallback;
}

bool ParseU64(const std::string& text, std::uint64_t& result) {
    if ( text.empty() )
        return false;

    errno = 0;
    char* end = nullptr;
    unsigned long long value = std::strtoull(text.c_str(), &end, 10);
    if ( errno == ERANGE || end == text.c_str() || *end != '\0' )
        return false;

    result = static_cast<std::uint64_t>(value);
    return true;
}

std::uint64_t NumericConfig(const WriterBackend::WriterInfo& info, const char* key, const char* env,
                            std::uint64_t fallback, std::uint64_t min_value, std::uint64_t max_value) {
    std::uint64_t value = 0;
    if ( ! ParseU64(ConfigValue(info, key), value) && ! ParseU64(EnvValue(env), value) )
        value = fallback;

    if ( value < min_value )
        value = min_value;
    if ( value > max_value )
        value = max_value;

    return value;
}

bool BoolConfig(const WriterBackend::WriterInfo& info, const char* key, const char* env, bool fallback) {
    std::string value = ConfigValue(info, key);
    if ( value.empty() )
        value = EnvValue(env);
    if ( value.empty() )
        return fallback;

    for ( char& c : value )
        c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));

    return value == "1" || value == "true" || value == "t" || value == "yes" || value == "on";
}

// ---------------------------------------------------------------------------
// Identifier / URL / text helpers
// ---------------------------------------------------------------------------

bool IsIdentChar(char c) {
    return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_';
}

bool IsIdentifier(const std::string& text) {
    if ( text.empty() )
        return false;

    const char first = text.front();
    if ( ! ((first >= 'a' && first <= 'z') || (first >= 'A' && first <= 'Z') || first == '_') )
        return false;

    for ( char c : text )
        if ( ! IsIdentChar(c) )
            return false;

    return true;
}

bool IsValidPrefix(const std::string& text) {
    for ( char c : text )
        if ( ! IsIdentChar(c) )
            return false;

    return true;
}

std::string UrlEncode(const std::string& text) {
    static constexpr char kHex[] = "0123456789ABCDEF";

    std::string out;
    out.reserve(text.size() * 3);

    for ( unsigned char c : text ) {
        if ( std::isalnum(c) || c == '-' || c == '_' || c == '.' || c == '~' ) {
            out.push_back(static_cast<char>(c));
        }
        else {
            out.push_back('%');
            out.push_back(kHex[c >> 4]);
            out.push_back(kHex[c & 0x0f]);
        }
    }

    return out;
}

std::string SanitizeForLog(std::string text) {
    if ( text.size() > kMaxErrorText )
        text.resize(kMaxErrorText);

    for ( char& c : text )
        if ( c == '\r' || c == '\n' || c == '\t' )
            c = ' ';

    return text;
}

// ---------------------------------------------------------------------------
// JSON rendering
// ---------------------------------------------------------------------------

std::string FormatDouble(double value) {
    char buffer[64];
    const int n = std::snprintf(buffer, sizeof(buffer), "%.12g", value);
    if ( n <= 0 || static_cast<std::size_t>(n) >= sizeof(buffer) )
        return "0";

    return std::string(buffer, static_cast<std::size_t>(n));
}

void AppendJsonString(std::string& out, const char* data, std::size_t len) {
    static constexpr char kHex[] = "0123456789abcdef";

    out.push_back('"');

    for ( std::size_t i = 0; i < len; ++i ) {
        const unsigned char c = static_cast<unsigned char>(data[i]);

        switch ( c ) {
            case '"': out += "\\\""; break;
            case '\\': out += "\\\\"; break;
            case '\b': out += "\\b"; break;
            case '\f': out += "\\f"; break;
            case '\n': out += "\\n"; break;
            case '\r': out += "\\r"; break;
            case '\t': out += "\\t"; break;
            default:
                if ( c < 0x20 ) {
                    out += "\\u00";
                    out.push_back(kHex[(c >> 4) & 0x0f]);
                    out.push_back(kHex[c & 0x0f]);
                }
                else {
                    // UTF-8 bytes pass through. ClickHouse expects UTF-8; the
                    // audit fields (hostnames, URIs, UA) are normally valid.
                    out.push_back(static_cast<char>(c));
                }
                break;
        }
    }

    out.push_back('"');
}

bool AppendAddressJson(std::string& out, const Value::addr_t& address) {
    char buffer[INET6_ADDRSTRLEN];
    const void* source = nullptr;
    int family = 0;

    if ( address.family == IPv4 ) {
        source = &address.in.in4;
        family = AF_INET;
    }
    else if ( address.family == IPv6 ) {
        source = &address.in.in6;
        family = AF_INET6;
    }
    else {
        return false;
    }

    if ( inet_ntop(family, source, buffer, sizeof(buffer)) == nullptr )
        return false;

    out.push_back('"');
    out += buffer;
    out.push_back('"');
    return true;
}

bool AppendRawAddress(std::string& out, const Value::addr_t& address) {
    char buffer[INET6_ADDRSTRLEN];
    const void* source = nullptr;
    int family = 0;

    if ( address.family == IPv4 ) {
        source = &address.in.in4;
        family = AF_INET;
    }
    else if ( address.family == IPv6 ) {
        source = &address.in.in6;
        family = AF_INET6;
    }
    else {
        return false;
    }

    if ( inet_ntop(family, source, buffer, sizeof(buffer)) == nullptr )
        return false;

    out += buffer;
    return true;
}

bool AppendTimeJson(std::string& out, const Value* value) {
    if ( value->type != TYPE_TIME )
        return false;

    const double timestamp = value->val.double_val;
    if ( ! std::isfinite(timestamp) )
        return false;

    const double whole_seconds = std::floor(timestamp);
    std::int64_t seconds = static_cast<std::int64_t>(whole_seconds);
    int milliseconds = static_cast<int>(std::llround((timestamp - whole_seconds) * 1000.0));

    if ( milliseconds >= 1000 ) {
        ++seconds;
        milliseconds = 0;
    }
    if ( milliseconds < 0 )
        milliseconds = 0;

    const std::time_t tt = static_cast<std::time_t>(seconds);
    struct tm tm_value {};
    if ( gmtime_r(&tt, &tm_value) == nullptr )
        return false;

    char buffer[64];
    const int n = std::snprintf(buffer, sizeof(buffer), "\"%04d-%02d-%02d %02d:%02d:%02d.%03d\"",
                                tm_value.tm_year + 1900, tm_value.tm_mon + 1, tm_value.tm_mday,
                                tm_value.tm_hour, tm_value.tm_min, tm_value.tm_sec, milliseconds);
    if ( n <= 0 || static_cast<std::size_t>(n) >= sizeof(buffer) )
        return false;

    out.append(buffer, static_cast<std::size_t>(n));
    return true;
}

bool AppendUIntJson(std::string& out, const Value* value) {
    std::uint64_t number = 0;

    switch ( value->type ) {
        case TYPE_COUNT: number = static_cast<std::uint64_t>(value->val.uint_val); break;
        case TYPE_PORT: number = static_cast<std::uint64_t>(value->val.port_val.port); break;
        case TYPE_INT:
            if ( value->val.int_val < 0 )
                return false;
            number = static_cast<std::uint64_t>(value->val.int_val);
            break;
        case TYPE_BOOL:
            number = value->val.int_val ? 1 : 0;
            break;
        case TYPE_DOUBLE:
        case TYPE_TIME:
        case TYPE_INTERVAL: {
            const double d = value->val.double_val;
            if ( ! std::isfinite(d) || d < 0.0 )
                return false;
            number = static_cast<std::uint64_t>(std::llround(d));
            break;
        }
        default: return false;
    }

    out += std::to_string(number);
    return true;
}

bool AppendFloatJson(std::string& out, const Value* value) {
    double number = 0.0;

    switch ( value->type ) {
        case TYPE_INTERVAL:
        case TYPE_TIME:
        case TYPE_DOUBLE: number = value->val.double_val; break;
        case TYPE_COUNT: number = static_cast<double>(value->val.uint_val); break;
        case TYPE_INT: number = static_cast<double>(value->val.int_val); break;
        default: return false;
    }

    if ( ! std::isfinite(number) )
        return false;

    out += FormatDouble(number);
    return true;
}

// Render a scalar as a JSON string value. Used both for String columns and for
// elements of Array(String) columns.
bool AppendScalarJson(std::string& out, const Value* value) {
    if ( value == nullptr )
        return false;

    switch ( value->type ) {
        case TYPE_STRING:
        case TYPE_ENUM:
        case TYPE_FILE: {
            const char* data = value->val.string_val.data ? value->val.string_val.data : "";
            const std::size_t len =
                value->val.string_val.length > 0 ? static_cast<std::size_t>(value->val.string_val.length) : 0;
            AppendJsonString(out, data, len);
            return true;
        }

        case TYPE_ADDR: return AppendAddressJson(out, value->val.addr_val);

        case TYPE_PORT:
            out.push_back('"');
            out += std::to_string(static_cast<std::uint64_t>(value->val.port_val.port));
            out.push_back('"');
            return true;

        case TYPE_COUNT:
            out.push_back('"');
            out += std::to_string(static_cast<std::uint64_t>(value->val.uint_val));
            out.push_back('"');
            return true;

        case TYPE_INT:
            out.push_back('"');
            out += std::to_string(static_cast<std::int64_t>(value->val.int_val));
            out.push_back('"');
            return true;

        case TYPE_BOOL: out += value->val.int_val ? "\"T\"" : "\"F\""; return true;

        case TYPE_DOUBLE:
        case TYPE_TIME:
        case TYPE_INTERVAL:
            if ( ! std::isfinite(value->val.double_val) )
                return false;
            out.push_back('"');
            out += FormatDouble(value->val.double_val);
            out.push_back('"');
            return true;

        default: return false;
    }
}

// Render a scalar without JSON quoting, for joining set/vector members into a
// single String column (conn.log's service field in older Zeek versions).
bool AppendRawScalar(std::string& out, const Value* value) {
    if ( value == nullptr )
        return false;

    switch ( value->type ) {
        case TYPE_STRING:
        case TYPE_ENUM:
        case TYPE_FILE: {
            const char* data = value->val.string_val.data ? value->val.string_val.data : "";
            const std::size_t len =
                value->val.string_val.length > 0 ? static_cast<std::size_t>(value->val.string_val.length) : 0;
            out.append(data, len);
            return true;
        }

        case TYPE_ADDR: return AppendRawAddress(out, value->val.addr_val);

        case TYPE_PORT: out += std::to_string(static_cast<std::uint64_t>(value->val.port_val.port)); return true;
        case TYPE_COUNT: out += std::to_string(static_cast<std::uint64_t>(value->val.uint_val)); return true;
        case TYPE_INT: out += std::to_string(static_cast<std::int64_t>(value->val.int_val)); return true;
        case TYPE_BOOL: out += value->val.int_val ? "T" : "F"; return true;
        case TYPE_DOUBLE:
        case TYPE_TIME:
        case TYPE_INTERVAL:
            if ( ! std::isfinite(value->val.double_val) )
                return false;
            out += FormatDouble(value->val.double_val);
            return true;

        default: return false;
    }
}

bool AppendStringJson(std::string& out, const Value* value) {
    if ( value->type == TYPE_VECTOR || value->type == TYPE_TABLE ) {
        const Value::set_t& container =
            value->type == TYPE_VECTOR ? value->val.vector_val : value->val.set_val;

        std::string joined;
        bool first = true;

        for ( zeek_int_t i = 0; i < container.size; ++i ) {
            if ( container.vals[i] == nullptr )
                continue;

            if ( ! first )
                joined.push_back(',');

            first = false;
            if ( ! AppendRawScalar(joined, container.vals[i]) )
                return false;
        }

        AppendJsonString(out, joined.data(), joined.size());
        return true;
    }

    return AppendScalarJson(out, value);
}

bool AppendStringArrayJson(std::string& out, const Value* value) {
    if ( value->type == TYPE_VECTOR || value->type == TYPE_TABLE ) {
        const Value::set_t& container =
            value->type == TYPE_VECTOR ? value->val.vector_val : value->val.set_val;

        out.push_back('[');

        bool first = true;
        for ( zeek_int_t i = 0; i < container.size; ++i ) {
            if ( container.vals[i] == nullptr )
                continue;

            if ( ! first )
                out.push_back(',');

            first = false;
            if ( ! AppendScalarJson(out, container.vals[i]) )
                out += "\"\"";
        }

        out.push_back(']');
        return true;
    }

    std::string scalar;
    if ( ! AppendScalarJson(scalar, value) )
        return false;

    out.push_back('[');
    out += scalar;
    out.push_back(']');
    return true;
}

// ---------------------------------------------------------------------------
// libcurl write callback
// ---------------------------------------------------------------------------

std::size_t CaptureResponse(char* ptr, std::size_t size, std::size_t nmemb, void* userdata) {
    auto* response = static_cast<std::string*>(userdata);
    const std::size_t bytes = size * nmemb;

    if ( response->size() < kMaxCapturedResponse ) {
        const std::size_t room = kMaxCapturedResponse - response->size();
        response->append(ptr, std::min(bytes, room));
    }

    // Always report the full amount so libcurl does not treat this as a
    // write error.
    return bytes;
}

// ---------------------------------------------------------------------------
// Schema definitions
// ---------------------------------------------------------------------------

std::vector<ColumnSpec> SpecsForPath(const std::string& path) {
    using K = ColumnKind;

    // Field names are as produced by the logging framework with the default
    // scope separator ".": nested records are flattened to "id.orig_h" etc.
    // The underscore variants are accepted for filters configured with a
    // different scope separator.

    if ( path == "conn" ) {
        return {
            {"ts", K::Time, {"ts"}},
            {"uid", K::String, {"uid"}},
            {"client_ip", K::String, {"id.orig_h", "id_orig_h"}},
            {"server_ip", K::String, {"id.resp_h", "id_resp_h"}},
            {"server_port", K::UInt, {"id.resp_p", "id_resp_p"}},
            {"proto", K::String, {"proto"}},
            {"duration", K::Float, {"duration"}},
            {"orig_bytes", K::UInt, {"orig_bytes"}},
            {"resp_bytes", K::UInt, {"resp_bytes"}},
            {"community_id", K::String, {"community_id"}},
            {"service", K::String, {"service"}},
        };
    }

    if ( path == "dns" ) {
        return {
            {"ts", K::Time, {"ts"}},
            {"uid", K::String, {"uid"}},
            {"client_ip", K::String, {"id.orig_h", "id_orig_h"}},
            {"qname", K::String, {"query"}},
            {"qtype", K::String, {"qtype_name"}},
            {"rcode", K::String, {"rcode_name"}},
            {"answers", K::StringArray, {"answers"}},
            {"community_id", K::String, {"community_id"}},
        };
    }

    if ( path == "ssl" ) {
        return {
            {"ts", K::Time, {"ts"}},
            {"uid", K::String, {"uid"}},
            {"client_ip", K::String, {"id.orig_h", "id_orig_h"}},
            {"server_ip", K::String, {"id.resp_h", "id_resp_h"}},
            {"server_port", K::UInt, {"id.resp_p", "id_resp_p"}},
            {"sni", K::String, {"server_name"}},
            {"version", K::String, {"version"}},
            {"cipher", K::String, {"cipher"}},
            {"alpn", K::String, {"next_protocol"}},
            {"subject", K::String, {"subject"}},
            {"issuer", K::String, {"issuer"}},
            {"cert_chain_fps", K::StringArray, {"cert_chain_fps"}},
            {"established", K::UInt, {"established"}},
            {"community_id", K::String, {"community_id"}},
        };
    }

    if ( path == "http" ) {
        return {
            {"ts", K::Time, {"ts"}},
            {"uid", K::String, {"uid"}},
            {"client_ip", K::String, {"id.orig_h", "id_orig_h"}},
            {"server_ip", K::String, {"id.resp_h", "id_resp_h"}},
            {"server_port", K::UInt, {"id.resp_p", "id_resp_p"}},
            {"method", K::String, {"method"}},
            {"host", K::String, {"host"}},
            {"uri", K::String, {"uri"}},
            {"user_agent", K::String, {"user_agent"}},
            {"referer", K::String, {"referrer"}},
            {"status_code", K::UInt, {"status_code"}},
            {"community_id", K::String, {"community_id"}},
        };
    }

    if ( path == "quic" ) {
        return {
            {"ts", K::Time, {"ts"}},
            {"uid", K::String, {"uid"}},
            {"client_ip", K::String, {"id.orig_h", "id_orig_h"}},
            {"server_ip", K::String, {"id.resp_h", "id_resp_h"}},
            {"server_port", K::UInt, {"id.resp_p", "id_resp_p"}},
            {"sni", K::String, {"server_name"}},
            {"version", K::String, {"version"}},
            {"alpn", K::String, {"client_protocol"}},
            {"community_id", K::String, {"community_id"}},
        };
    }

    return {};
}

} // namespace

// ---------------------------------------------------------------------------
// Writer lifecycle
// ---------------------------------------------------------------------------

ClickHouseWriter::ClickHouseWriter(zeek::logging::WriterFrontend* frontend)
    : zeek::logging::WriterBackend(frontend, /* send_heartbeats = */ true) {}

ClickHouseWriter::~ClickHouseWriter() {
    StopSender();

    if ( curl_ != nullptr ) {
        curl_easy_cleanup(static_cast<CURL*>(curl_));
        curl_ = nullptr;
    }
}

bool ClickHouseWriter::ParseConfig(const WriterBackend::WriterInfo& info) {
    url_ = ConfigOrEnv(info, "url", "CLICKHOUSE_URL", "http://127.0.0.1:8123");

    while ( ! url_.empty() && url_.back() == '/' )
        url_.pop_back();

    if ( url_.rfind("http://", 0) != 0 && url_.rfind("https://", 0) != 0 ) {
        Error(Fmt("%s: url must start with http:// or https:// (got '%s')", filter_name_.c_str(),
                  url_.c_str()));
        return false;
    }

    if ( url_.find('?') != std::string::npos || url_.find('#') != std::string::npos ) {
        Error(Fmt("%s: url must not contain a query string or fragment", filter_name_.c_str()));
        return false;
    }

    database_ = ConfigOrEnv(info, "database", "CLICKHOUSE_DATABASE", "audit");
    user_ = ConfigOrEnv(info, "user", "CLICKHOUSE_USER", "default");
    password_ = ConfigPresenceOrEnv(info, "password", "CLICKHOUSE_PASSWORD", "");
    table_prefix_ =
        ConfigPresenceOrEnv(info, "table_prefix", "CLICKHOUSE_TABLE_PREFIX", "zeek_");

    if ( ! IsIdentifier(database_) ) {
        Error(Fmt("%s: invalid database name '%s'", filter_name_.c_str(), database_.c_str()));
        return false;
    }

    if ( ! IsValidPrefix(table_prefix_) ) {
        Error(Fmt("%s: invalid table_prefix '%s' (only [A-Za-z0-9_] allowed)", filter_name_.c_str(),
                  table_prefix_.c_str()));
        return false;
    }

    batch_size_ = static_cast<int>(
        NumericConfig(info, "batch_size", "CLICKHOUSE_BATCH_SIZE", 1000, 1, 100000));
    flush_interval_ms_ = static_cast<int>(
        NumericConfig(info, "flush_interval_ms", "CLICKHOUSE_FLUSH_INTERVAL_MS", 1000, 50, 3600000));
    queue_limit_ = static_cast<std::size_t>(
        NumericConfig(info, "queue_limit", "CLICKHOUSE_QUEUE_LIMIT", 10000, 1, 10000000));
    timeout_ms_ = static_cast<int>(
        NumericConfig(info, "timeout_ms", "CLICKHOUSE_TIMEOUT_MS", 5000, 100, 600000));
    gzip_enabled_ = BoolConfig(info, "gzip", "CLICKHOUSE_GZIP", false);

    return true;
}

bool ClickHouseWriter::BindColumns(const Field* const* fields, int num_fields) {
    const auto specs = SpecsForPath(log_path_);
    if ( specs.empty() ) {
        Error(Fmt("%s: unsupported log path '%s' (supported: conn, dns, ssl, http, quic)",
                  filter_name_.c_str(), log_path_.c_str()));
        return false;
    }

    columns_.clear();
    columns_.reserve(specs.size());

    for ( const auto& spec : specs ) {
        BoundColumn bound;
        bound.name = spec.name;
        bound.kind = spec.kind;

        for ( const char* source : spec.sources ) {
            for ( int i = 0; i < num_fields; ++i ) {
                const Field* field = fields[i];
                if ( field != nullptr && field->name != nullptr && std::strcmp(field->name, source) == 0 ) {
                    bound.field_index = i;
                    break;
                }
            }

            if ( bound.field_index >= 0 )
                break;
        }

        columns_.push_back(std::move(bound));
    }

    auto index_of = [this](const char* name) -> int {
        for ( const auto& column : columns_ )
            if ( column.name == name )
                return column.field_index;

        return -1;
    };

    ts_index_ = index_of("ts");
    client_ip_index_ = index_of("client_ip");

    if ( ts_index_ < 0 || client_ip_index_ < 0 || index_of("uid") < 0 ) {
        Error(Fmt("%s: required log fields ts/uid/id.orig_h are missing from the '%s' stream",
                  filter_name_.c_str(), log_path_.c_str()));
        return false;
    }

    if ( log_path_ != "dns" ) {
        const int server_ip = index_of("server_ip");
        const int server_port = index_of("server_port");

        if ( server_ip < 0 || server_port < 0 ) {
            Error(Fmt("%s: required log fields id.resp_h/id.resp_p are missing from '%s'",
                      filter_name_.c_str(), log_path_.c_str()));
            return false;
        }

        if ( fields[server_ip]->type != TYPE_ADDR ) {
            Error(Fmt("%s: server_ip source field has unexpected type", filter_name_.c_str()));
            return false;
        }

        if ( fields[server_port]->type != TYPE_PORT && fields[server_port]->type != TYPE_COUNT ) {
            Error(Fmt("%s: server_port source field has unexpected type", filter_name_.c_str()));
            return false;
        }
    }

    if ( fields[ts_index_]->type != TYPE_TIME ) {
        Error(Fmt("%s: ts source field is not a Zeek time value", filter_name_.c_str()));
        return false;
    }

    if ( fields[client_ip_index_]->type != TYPE_ADDR ) {
        Error(Fmt("%s: client_ip source field is not a Zeek address", filter_name_.c_str()));
        return false;
    }

    if ( log_path_ == "ssl" &&
         (index_of("subject") < 0 || index_of("issuer") < 0 || index_of("cert_chain_fps") < 0) ) {
        Warning(Fmt("%s: SSL stream lacks subject/issuer/cert_chain_fps fields; those ClickHouse "
                    "columns will be empty",
                    filter_name_.c_str()));
    }

    return true;
}

bool ClickHouseWriter::DoInit(const WriterBackend::WriterInfo& info, int num_fields,
                              const Field* const* fields) {
    filter_name_ = info.filter_name.empty() ? std::string("clickhouse") : info.filter_name;
    log_path_ = info.path ? info.path : "";

    if ( log_path_.empty() ) {
        Error(Fmt("%s: empty log path; configure a $path of conn, dns, ssl, http or quic",
                  filter_name_.c_str()));
        return false;
    }

    if ( ! ParseConfig(info) )
        return false;

    if ( ! BindColumns(fields, num_fields) )
        return false;

    table_ = table_prefix_ + log_path_;
    if ( ! IsIdentifier(table_) ) {
        Error(Fmt("%s: invalid target table name '%s'", filter_name_.c_str(), table_.c_str()));
        return false;
    }

    const std::string insert_sql =
        "INSERT INTO " + database_ + "." + table_ + " FORMAT JSONEachRow";
    // Batch inserts are small. Cap their per-query memory so the ClickHouse
    // overcommit tracker does not count five writer streams at the server-wide
    // 2.25 GiB default and kill concurrent web queries.
    request_url_ = url_ + "/?query=" + UrlEncode(insert_sql) +
                   "&max_memory_usage=134217728&max_threads=1&max_insert_threads=1";

    static std::once_flag curl_once;
    static CURLcode curl_init_result = CURLE_FAILED_INIT;
    std::call_once(curl_once, []() { curl_init_result = curl_global_init(CURL_GLOBAL_DEFAULT); });

    if ( curl_init_result != CURLE_OK ) {
        Error(Fmt("%s: curl_global_init failed with code %d", filter_name_.c_str(),
                  static_cast<int>(curl_init_result)));
        return false;
    }

    CURL* curl = curl_easy_init();
    if ( curl == nullptr ) {
        Error(Fmt("%s: curl_easy_init failed", filter_name_.c_str()));
        return false;
    }

    curl_ = curl;

    curl_easy_setopt(curl, CURLOPT_NOSIGNAL, 1L);
    curl_easy_setopt(curl, CURLOPT_TIMEOUT_MS, static_cast<long>(timeout_ms_));
    curl_easy_setopt(curl, CURLOPT_CONNECTTIMEOUT_MS,
                     static_cast<long>(std::min(timeout_ms_, 5000)));
    curl_easy_setopt(curl, CURLOPT_HTTP_VERSION, CURL_HTTP_VERSION_1_1);
    curl_easy_setopt(curl, CURLOPT_FOLLOWLOCATION, 0L);

    if ( ! user_.empty() ) {
        curl_easy_setopt(curl, CURLOPT_HTTPAUTH, static_cast<long>(CURLAUTH_BASIC));
        curl_easy_setopt(curl, CURLOPT_USERNAME, user_.c_str());
        curl_easy_setopt(curl, CURLOPT_PASSWORD, password_.c_str());
    }

    if ( ! StartSender() ) {
        curl_easy_cleanup(curl);
        curl_ = nullptr;
        return false;
    }

    Info(Fmt("%s: writing %s.%s via %s (batch=%d, flush=%dms, queue=%zu, gzip=%s)",
             filter_name_.c_str(), database_.c_str(), table_.c_str(), url_.c_str(), batch_size_,
             flush_interval_ms_, queue_limit_, gzip_enabled_ ? "on" : "off"));

    return true;
}

bool ClickHouseWriter::StartSender() {
    std::lock_guard<std::mutex> lock(mu_);

    stop_ = false;
    flush_requested_ = false;
    shutdown_deadline_ = {};

    try {
        sender_ = std::thread(&ClickHouseWriter::SenderLoop, this);
    } catch ( const std::system_error& e ) {
        Error(Fmt("%s: unable to start sender thread: %s", filter_name_.c_str(), e.what()));
        return false;
    }

    sender_started_ = true;
    last_report_ = std::chrono::steady_clock::now();

    return true;
}

void ClickHouseWriter::StopSender() {
    std::thread to_join;

    {
        std::lock_guard<std::mutex> lock(mu_);
        if ( ! sender_started_ )
            return;

        stop_ = true;
        flush_requested_ = true;
        shutdown_deadline_ =
            std::chrono::steady_clock::now() + std::chrono::seconds(kShutdownDrainSeconds);
        to_join = std::move(sender_);
        sender_started_ = false;
    }

    cv_.notify_all();

    if ( to_join.joinable() )
        to_join.join();
}

bool ClickHouseWriter::ShutdownDeadlinePassed() {
    std::lock_guard<std::mutex> lock(mu_);
    return stop_ && shutdown_deadline_ != std::chrono::steady_clock::time_point{} &&
           std::chrono::steady_clock::now() >= shutdown_deadline_;
}

void ClickHouseWriter::SenderLoop() {
    std::unique_lock<std::mutex> lock(mu_);

    while ( true ) {
        if ( queue_.empty() ) {
            if ( stop_ )
                break;

            cv_.wait(lock, [this] { return stop_ || ! queue_.empty(); });
            continue;
        }

        if ( ! stop_ && ! flush_requested_ &&
             queue_.size() < static_cast<std::size_t>(batch_size_) ) {
            const auto deadline =
                first_pending_ + std::chrono::milliseconds(flush_interval_ms_);

            if ( std::chrono::steady_clock::now() < deadline ) {
                cv_.wait_until(lock, deadline, [this] {
                    return stop_ || flush_requested_ ||
                           queue_.size() >= static_cast<std::size_t>(batch_size_);
                });
                continue;
            }
        }

        if ( stop_ && shutdown_deadline_ != std::chrono::steady_clock::time_point{} &&
             std::chrono::steady_clock::now() >= shutdown_deadline_ ) {
            rows_dropped_shutdown_ += queue_.size();
            queue_.clear();
            break;
        }

        const std::size_t count =
            std::min(static_cast<std::size_t>(batch_size_), queue_.size());

        std::string body;
        body.reserve(count * 256);

        for ( std::size_t i = 0; i < count; ++i ) {
            body += queue_.front();
            body.push_back('\n');
            queue_.pop_front();
        }

        flush_requested_ = false;

        if ( ! queue_.empty() )
            first_pending_ = std::chrono::steady_clock::now();

        const bool shutting_down = stop_;

        lock.unlock();
        SendBatch(body, count);
        lock.lock();

        if ( shutting_down && queue_.empty() )
            break;
    }
}

// ---------------------------------------------------------------------------
// Record serialization
// ---------------------------------------------------------------------------

bool ClickHouseWriter::AppendColumnValue(std::string& out, const Value* value, ColumnKind kind) const {
    if ( value == nullptr || ! value->present )
        return false;

    switch ( kind ) {
        case ColumnKind::Time: return AppendTimeJson(out, value);
        case ColumnKind::UInt: return AppendUIntJson(out, value);
        case ColumnKind::Float: return AppendFloatJson(out, value);
        case ColumnKind::String: return AppendStringJson(out, value);
        case ColumnKind::StringArray: return AppendStringArrayJson(out, value);
    }

    return false;
}

bool ClickHouseWriter::BuildRow(Value** vals, int num_fields, std::string& out) const {
    out.clear();
    out.reserve(512);
    out.push_back('{');

    bool first = true;

    for ( const auto& column : columns_ ) {
        std::string encoded;
        bool have_value = false;

        if ( column.field_index >= 0 && column.field_index < num_fields )
            have_value = AppendColumnValue(encoded, vals[column.field_index], column.kind);

        // Never emit a row with a synthesized timestamp or client address.
        // DoWrite() validates these too; this guards against serialization
        // failures such as an out-of-range time value.
        if ( ! have_value &&
             (column.field_index == ts_index_ || column.field_index == client_ip_index_) )
            return false;

        if ( ! have_value ) {
            switch ( column.kind ) {
                case ColumnKind::String: encoded = "\"\""; have_value = true; break;
                case ColumnKind::StringArray: encoded = "[]"; have_value = true; break;
                default:
                    // Omit optional numeric fields that were not logged. The
                    // ClickHouse columns are NOT NULL, so the server applies
                    // its type default (0) for omitted keys.
                    break;
            }
        }

        if ( ! have_value )
            continue;

        if ( ! first )
            out.push_back(',');

        first = false;
        AppendJsonString(out, column.name.data(), column.name.size());
        out.push_back(':');
        out += encoded;
    }

    out.push_back('}');
    return true;
}

bool ClickHouseWriter::DoWrite(int num_fields, const Field* const* /*fields*/, Value** vals) {
    if ( num_fields != NumFields() || vals == nullptr ) {
        Error(Fmt("%s: malformed log record (%d fields, expected %d)", filter_name_.c_str(),
                  num_fields, NumFields()));
        return false;
    }

    if ( ts_index_ < 0 || ts_index_ >= num_fields || vals[ts_index_] == nullptr ||
         ! vals[ts_index_]->present || vals[ts_index_]->type != TYPE_TIME ||
         ! std::isfinite(vals[ts_index_]->val.double_val) || client_ip_index_ < 0 ||
         client_ip_index_ >= num_fields || vals[client_ip_index_] == nullptr ||
         ! vals[client_ip_index_]->present || vals[client_ip_index_]->type != TYPE_ADDR ) {
        std::lock_guard<std::mutex> lock(mu_);
        ++rows_invalid_;
        return true;
    }

    std::string row;
    if ( ! BuildRow(vals, num_fields, row) ) {
        std::lock_guard<std::mutex> lock(mu_);
        ++rows_invalid_;
        return true;
    }

    EnqueueRow(std::move(row));
    return true;
}

void ClickHouseWriter::EnqueueRow(std::string&& row) {
    std::lock_guard<std::mutex> lock(mu_);

    if ( stop_ ) {
        ++rows_dropped_shutdown_;
        return;
    }

    if ( queue_.size() >= queue_limit_ ) {
        ++rows_dropped_full_;
        return;
    }

    const bool was_empty = queue_.empty();
    queue_.push_back(std::move(row));
    ++rows_enqueued_;

    if ( was_empty )
        first_pending_ = std::chrono::steady_clock::now();

    cv_.notify_one();
}

// ---------------------------------------------------------------------------
// Flushing / HTTP
// ---------------------------------------------------------------------------

bool ClickHouseWriter::DoSetBuf(bool enabled) {
    if ( ! enabled ) {
        std::lock_guard<std::mutex> lock(mu_);
        if ( ! queue_.empty() ) {
            flush_requested_ = true;
            cv_.notify_one();
        }
    }

    return true;
}

bool ClickHouseWriter::DoFlush(double /*network_time*/) {
    {
        std::lock_guard<std::mutex> lock(mu_);
        if ( ! queue_.empty() ) {
            flush_requested_ = true;
            cv_.notify_one();
        }
    }

    MaybeReport(false);
    return true;
}

bool ClickHouseWriter::DoRotate(const char* /*rotated_path*/, double /*open*/, double /*close*/,
                                bool /*terminating*/) {
    // This writer has no files to rotate. Acknowledge so the logging manager
    // can run any registered postprocessor.
    return FinishedRotation();
}

bool ClickHouseWriter::DoHeartbeat(double /*network_time*/, double /*current_time*/) {
    MaybeReport(false);
    return true;
}

bool ClickHouseWriter::DoFinish(double /*network_time*/) {
    StopSender();
    MaybeReport(true);

    if ( curl_ != nullptr ) {
        curl_easy_cleanup(static_cast<CURL*>(curl_));
        curl_ = nullptr;
    }

    return true;
}

bool ClickHouseWriter::CompressGzip(const std::string& in, std::string& out) const {
    if ( in.size() > static_cast<std::size_t>(std::numeric_limits<uInt>::max()) )
        return false;

    z_stream stream {};
    if ( deflateInit2(&stream, Z_DEFAULT_COMPRESSION, Z_DEFLATED, 15 + 16, 8,
                      Z_DEFAULT_STRATEGY) != Z_OK )
        return false;

    stream.next_in = reinterpret_cast<Bytef*>(const_cast<char*>(in.data()));
    stream.avail_in = static_cast<uInt>(in.size());

    out.clear();
    out.reserve(in.size() / 2 + 64);

    unsigned char buffer[16384];
    int result = Z_OK;

    do {
        stream.next_out = buffer;
        stream.avail_out = static_cast<uInt>(sizeof(buffer));

        result = deflate(&stream, Z_FINISH);
        if ( result != Z_OK && result != Z_STREAM_END ) {
            deflateEnd(&stream);
            return false;
        }

        const std::size_t produced = sizeof(buffer) - stream.avail_out;
        out.append(reinterpret_cast<const char*>(buffer), produced);
    } while ( result != Z_STREAM_END );

    deflateEnd(&stream);
    return true;
}

void ClickHouseWriter::SendBatch(const std::string& body, std::size_t rows) {
    if ( rows == 0 )
        return;

    std::string compressed;
    const std::string* payload = &body;
    bool gzip_encoded = false;

    if ( gzip_enabled_ ) {
        if ( CompressGzip(body, compressed) ) {
            payload = &compressed;
            gzip_encoded = true;
        }
        else {
            RecordError("gzip compression failed for a batch; sending it uncompressed");
        }
    }

    long http_status = 0;
    std::string error;
    const bool ok = HttpPost(*payload, gzip_encoded, http_status, error);

    {
        std::lock_guard<std::mutex> lock(mu_);
        last_http_status_ = http_status;

        if ( ok ) {
            rows_sent_ += rows;
            ++batches_sent_;
        }
        else {
            rows_failed_ += rows;
        }
    }

    if ( ! ok )
        RecordError(std::move(error));
}

bool ClickHouseWriter::HttpPost(const std::string& body, bool gzip_encoded, long& http_status,
                                std::string& error) {
    CURL* curl = static_cast<CURL*>(curl_);
    if ( curl == nullptr ) {
        error = "libcurl handle is not initialized";
        return false;
    }

    http_status = 0;

    for ( int attempt = 0; attempt < kMaxHttpAttempts; ++attempt ) {
        if ( attempt > 0 ) {
            std::this_thread::sleep_for(std::chrono::milliseconds(250 * attempt));

            {
                std::lock_guard<std::mutex> lock(mu_);
                ++http_retries_;
            }

            if ( ShutdownDeadlinePassed() ) {
                error += " (shutdown drain deadline reached)";
                return false;
            }
        }

        char error_buffer[CURL_ERROR_SIZE];
        error_buffer[0] = '\0';

        std::string response;
        response.reserve(512);

        curl_slist* headers = nullptr;
        headers = curl_slist_append(headers, "Content-Type: application/x-ndjson");
        headers = curl_slist_append(headers, "Expect:");
        if ( gzip_encoded )
            headers = curl_slist_append(headers, "Content-Encoding: gzip");

        // Keep shutdown bounded even if the operator configured a very large
        // timeout: once the writer is stopping, retries use a short timeout.
        long effective_timeout = static_cast<long>(timeout_ms_);
        {
            std::lock_guard<std::mutex> lock(mu_);
            if ( stop_ )
                effective_timeout = std::min<long>(effective_timeout, 2000);
        }

        curl_easy_setopt(curl, CURLOPT_TIMEOUT_MS, effective_timeout);
        curl_easy_setopt(curl, CURLOPT_CONNECTTIMEOUT_MS,
                         std::min<long>(effective_timeout, 5000));
        curl_easy_setopt(curl, CURLOPT_URL, request_url_.c_str());
        curl_easy_setopt(curl, CURLOPT_POST, 1L);
        curl_easy_setopt(curl, CURLOPT_POSTFIELDS, body.data());
        curl_easy_setopt(curl, CURLOPT_POSTFIELDSIZE_LARGE,
                         static_cast<curl_off_t>(body.size()));
        curl_easy_setopt(curl, CURLOPT_HTTPHEADER, headers);
        curl_easy_setopt(curl, CURLOPT_ERRORBUFFER, error_buffer);
        curl_easy_setopt(curl, CURLOPT_WRITEFUNCTION, &CaptureResponse);
        curl_easy_setopt(curl, CURLOPT_WRITEDATA, &response);

        const CURLcode result = curl_easy_perform(curl);
        long status = 0;
        curl_easy_getinfo(curl, CURLINFO_RESPONSE_CODE, &status);
        http_status = status;

        curl_slist_free_all(headers);
        headers = nullptr;

        if ( result == CURLE_OK && status >= 200 && status < 300 )
            return true;

        std::string detail;

        if ( result != CURLE_OK ) {
            detail = "libcurl error ";
            detail += std::to_string(static_cast<int>(result));
            detail += " (";
            detail += curl_easy_strerror(result);
            detail += ")";
            if ( error_buffer[0] != '\0' ) {
                detail += ": ";
                detail += error_buffer;
            }
        }
        else {
            detail = "ClickHouse HTTP ";
            detail += std::to_string(status);
            if ( ! response.empty() ) {
                detail += ": ";
                detail += SanitizeForLog(response);
            }
        }

        error = SanitizeForLog(std::move(detail));

        const bool retryable = result != CURLE_OK || status == 429 || (status >= 500 && status <= 599);
        if ( ! retryable || attempt + 1 >= kMaxHttpAttempts ) {
            if ( attempt + 1 >= kMaxHttpAttempts )
                error += " (after " + std::to_string(kMaxHttpAttempts) + " attempts)";
            else
                error += " (not retrying)";
            return false;
        }
    }

    return false;
}

// ---------------------------------------------------------------------------
// Status reporting
// ---------------------------------------------------------------------------

void ClickHouseWriter::RecordError(std::string msg) {
    std::lock_guard<std::mutex> lock(mu_);
    last_error_ = std::move(msg);
    error_pending_ = true;
}

void ClickHouseWriter::MaybeReport(bool force) {
    using Clock = std::chrono::steady_clock;

    const auto now = Clock::now();
    std::string error;
    bool report_stats = false;

    std::uint64_t enqueued = 0;
    std::uint64_t sent = 0;
    std::uint64_t failed = 0;
    std::uint64_t dropped_full = 0;
    std::uint64_t dropped_shutdown = 0;
    std::uint64_t invalid = 0;
    std::uint64_t batches = 0;
    std::uint64_t retries = 0;
    std::size_t queue_depth = 0;
    long last_status = 0;

    {
        std::lock_guard<std::mutex> lock(mu_);

        if ( error_pending_ &&
             (force || now - last_error_report_ >= std::chrono::seconds(60)) ) {
            error.swap(last_error_);
            error_pending_ = false;
            last_error_report_ = now;
        }

        const bool changed = rows_enqueued_ != reported_enqueued_ ||
                             rows_sent_ != reported_sent_ || rows_failed_ != reported_failed_ ||
                             rows_dropped_full_ != reported_dropped_full_ ||
                             rows_dropped_shutdown_ != reported_dropped_shutdown_ ||
                             rows_invalid_ != reported_invalid_;

        const bool due = force || now - last_report_ >= std::chrono::seconds(60);

        if ( due && (changed || force) ) {
            enqueued = rows_enqueued_;
            sent = rows_sent_;
            failed = rows_failed_;
            dropped_full = rows_dropped_full_;
            dropped_shutdown = rows_dropped_shutdown_;
            invalid = rows_invalid_;
            batches = batches_sent_;
            retries = http_retries_;
            queue_depth = queue_.size();
            last_status = last_http_status_;

            reported_enqueued_ = rows_enqueued_;
            reported_sent_ = rows_sent_;
            reported_failed_ = rows_failed_;
            reported_dropped_full_ = rows_dropped_full_;
            reported_dropped_shutdown_ = rows_dropped_shutdown_;
            reported_invalid_ = rows_invalid_;

            last_report_ = now;
            report_stats = true;
        }
    }

    if ( ! error.empty() )
        Warning(Fmt("%s: %s", filter_name_.c_str(), error.c_str()));

    if ( report_stats ) {
        Info(Fmt("%s: enqueued=%llu sent=%llu failed=%llu dropped_queue=%llu "
                 "dropped_shutdown=%llu invalid=%llu batches=%llu retries=%llu queue=%zu "
                 "last_http=%ld",
                 filter_name_.c_str(), static_cast<unsigned long long>(enqueued),
                 static_cast<unsigned long long>(sent), static_cast<unsigned long long>(failed),
                 static_cast<unsigned long long>(dropped_full),
                 static_cast<unsigned long long>(dropped_shutdown),
                 static_cast<unsigned long long>(invalid),
                 static_cast<unsigned long long>(batches),
                 static_cast<unsigned long long>(retries), queue_depth, last_status));
    }
}

} // namespace zeek::plugin::detail::ClickHouse_Writer
