// ClickHouseWriter: Zeek logging writer backend that ships selected Zeek logs
// to ClickHouse over its HTTP interface. No local log files are ever opened.

#pragma once

#include <chrono>
#include <condition_variable>
#include <cstddef>
#include <cstdint>
#include <deque>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include "zeek/logging/WriterBackend.h"
#include "zeek/threading/SerialTypes.h"

namespace zeek::plugin::detail::ClickHouse_Writer {

/**
 * The target column type. It controls how a threading::Value is rendered as a
 * JSONEachRow field.
 */
enum class ColumnKind {
    Time,        // Zeek time -> "YYYY-MM-DD HH:MM:SS.mmm" (UTC)
    UInt,        // JSON integer (count/port)
    Float,       // JSON number (interval/double)
    String,      // JSON string
    StringArray, // JSON array of strings
};

/**
 * One ClickHouse column and the Zeek log fields that may supply it. The first
 * matching field name wins; alternate names cover cases where the logging
 * filter was configured with a different scope separator.
 */
struct ColumnSpec {
    const char* name;
    ColumnKind kind;
    std::vector<const char*> sources;
};

/**
 * A ColumnSpec that has been matched against the current log stream's field
 * list. field_index is -1 when the source field does not exist in this stream.
 */
struct BoundColumn {
    std::string name;
    ColumnKind kind;
    int field_index = -1;
};

/**
 * Logging writer backend for ClickHouse.
 *
 * Rows are serialized to JSONEachRow on the writer (backend) thread and placed
 * in a bounded in-memory queue. A dedicated sender thread drains the queue in
 * batches and POSTs them to the ClickHouse HTTP endpoint. The sender never
 * writes to disk, so a ClickHouse outage can only cause in-memory drops.
 */
class ClickHouseWriter final : public zeek::logging::WriterBackend {
public:
    explicit ClickHouseWriter(zeek::logging::WriterFrontend* frontend);
    ~ClickHouseWriter() override;

    static zeek::logging::WriterBackend* Instantiate(zeek::logging::WriterFrontend* frontend) {
        return new ClickHouseWriter(frontend);
    }

protected:
    bool DoInit(const zeek::logging::WriterBackend::WriterInfo& info, int num_fields,
                const zeek::threading::Field* const* fields) override;
    bool DoWrite(int num_fields, const zeek::threading::Field* const* fields,
                 zeek::threading::Value** vals) override;
    bool DoSetBuf(bool enabled) override;
    bool DoRotate(const char* rotated_path, double open, double close, bool terminating) override;
    bool DoFlush(double network_time) override;
    bool DoFinish(double network_time) override;
    bool DoHeartbeat(double network_time, double current_time) override;

private:
    bool ParseConfig(const zeek::logging::WriterBackend::WriterInfo& info);
    bool BindColumns(const zeek::threading::Field* const* fields, int num_fields);
    bool StartSender();
    void StopSender();
    void SenderLoop();

    void EnqueueRow(std::string&& row);
    bool BuildRow(zeek::threading::Value** vals, int num_fields, std::string& out) const;
    bool AppendColumnValue(std::string& out, const zeek::threading::Value* value, ColumnKind kind) const;

    void SendBatch(const std::string& body, std::size_t rows);
    bool HttpPost(const std::string& body, bool gzip_encoded, long& http_status, std::string& error);
    bool CompressGzip(const std::string& in, std::string& out) const;

    void RecordError(std::string msg);
    void MaybeReport(bool force);
    bool ShutdownDeadlinePassed();

    // Configuration derived from the filter's $config table / environment.
    std::string filter_name_;
    std::string log_path_;
    std::string table_;
    std::string database_;
    std::string user_;
    std::string password_;
    std::string table_prefix_;
    std::string url_;
    std::string request_url_;
    bool gzip_enabled_ = false;
    int batch_size_ = 1000;
    int flush_interval_ms_ = 1000;
    std::size_t queue_limit_ = 10000;
    int timeout_ms_ = 5000;

    // Bound schema for this log stream.
    std::vector<BoundColumn> columns_;
    int ts_index_ = -1;
    int client_ip_index_ = -1;

    // libcurl easy handle, created in DoInit and used only by the sender
    // thread (DoFinish cleans it up after the sender has been joined).
    void* curl_ = nullptr;

    // Sender state. Everything below is protected by mu_.
    mutable std::mutex mu_;
    std::condition_variable cv_;
    std::deque<std::string> queue_;
    std::chrono::steady_clock::time_point first_pending_{};
    std::chrono::steady_clock::time_point shutdown_deadline_{};
    bool stop_ = false;
    bool flush_requested_ = false;
    bool sender_started_ = false;
    std::thread sender_;

    // Counters for status reporting.
    std::uint64_t rows_enqueued_ = 0;
    std::uint64_t rows_sent_ = 0;
    std::uint64_t rows_failed_ = 0;
    std::uint64_t rows_dropped_full_ = 0;
    std::uint64_t rows_dropped_shutdown_ = 0;
    std::uint64_t rows_invalid_ = 0;
    std::uint64_t batches_sent_ = 0;
    std::uint64_t http_retries_ = 0;
    long last_http_status_ = 0;

    std::string last_error_;
    bool error_pending_ = false;
    std::chrono::steady_clock::time_point last_report_{};
    std::chrono::steady_clock::time_point last_error_report_{};

    std::uint64_t reported_enqueued_ = 0;
    std::uint64_t reported_sent_ = 0;
    std::uint64_t reported_failed_ = 0;
    std::uint64_t reported_dropped_full_ = 0;
    std::uint64_t reported_dropped_shutdown_ = 0;
    std::uint64_t reported_invalid_ = 0;
};

} // namespace zeek::plugin::detail::ClickHouse_Writer
