// Plugin declaration for ClickHouse::Writer.

#pragma once

#include "zeek/plugin/Plugin.h"

namespace zeek::plugin::detail::ClickHouse_Writer {

class Plugin final : public zeek::plugin::Plugin {
public:
    zeek::plugin::Configuration Configure() override;
};

extern Plugin plugin;

} // namespace zeek::plugin::detail::ClickHouse_Writer
