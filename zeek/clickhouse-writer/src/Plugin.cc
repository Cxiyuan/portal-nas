// Plugin registration for ClickHouse::Writer.
//
// The logging component name "ClickHouse" becomes Log::WRITER_CLICKHOUSE in
// script-land. The plugin name must match the ClickHouse::Writer marker that
// Zeek's CMake plugin module writes into __zeek_plugin__ (derived from
// zeek_add_plugin(ClickHouse Writer ...)).

#include "Plugin.h"

#include "ClickHouseWriter.h"
#include "zeek/logging/Component.h"

namespace zeek::plugin::detail::ClickHouse_Writer {

Plugin plugin;

zeek::plugin::Configuration Plugin::Configure() {
    AddComponent(new zeek::logging::Component("ClickHouse", ClickHouseWriter::Instantiate));

    zeek::plugin::Configuration config;
    config.name = "ClickHouse::Writer";
    config.description = "Writes selected Zeek logs to ClickHouse over HTTP";
    config.version.major = 1;
    config.version.minor = 0;
    config.version.patch = 0;
    return config;
}

} // namespace zeek::plugin::detail::ClickHouse_Writer
