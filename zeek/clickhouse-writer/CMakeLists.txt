# ClickHouseWriter - Zeek logging writer plugin.
#
# Builds against an installed Zeek 9.0.2 tree. The plugin is installed as an
# external dynamic plugin into Zeek's plugin directory (usually
# /usr/local/zeek/lib/zeek/plugins). No files outside the plugin package are
# touched by `cmake --install`.

cmake_minimum_required(VERSION 3.15)

project(ClickHouseWriter LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

# Locate the Zeek installation. Zeek installs ZeekPlugin.cmake,
# ZeekPluginBootstrap.cmake and ZeekConfig.cmake into <prefix>/share/zeek/cmake.
# The plugin build interface requires the Zeek source's CMake modules.
if(NOT ZEEK_CMAKE_DIR)
    find_program(ZEEK_CONFIG_EXECUTABLE
        NAMES zeek-config
        HINTS "$ENV{ZEEK_ROOT_DIR}/bin"
        PATHS /usr/local/zeek/bin /opt/zeek/bin)

    if(NOT ZEEK_CONFIG_EXECUTABLE)
        message(FATAL_ERROR
            "zeek-config was not found. Add Zeek's bin directory to PATH or "
            "pass -DZEEK_CMAKE_DIR=<path-to>/share/zeek/cmake.")
    endif()

    execute_process(
        COMMAND "${ZEEK_CONFIG_EXECUTABLE}" --cmake_dir
        OUTPUT_VARIABLE ZEEK_CMAKE_DIR
        OUTPUT_STRIP_TRAILING_WHITESPACE)
endif()

if(NOT EXISTS "${ZEEK_CMAKE_DIR}/ZeekPlugin.cmake")
    message(FATAL_ERROR
        "ZeekPlugin.cmake was not found in '${ZEEK_CMAKE_DIR}'. Verify that "
        "ZEEK_CMAKE_DIR points at Zeek's share/zeek/cmake directory.")
endif()

list(PREPEND CMAKE_MODULE_PATH "${ZEEK_CMAKE_DIR}")
include(ZeekPlugin)

find_package(CURL REQUIRED)
find_package(ZLIB REQUIRED)

# "ClickHouse::Writer" is the plugin name used by Zeek's plugin manager and
# written into the package's __zeek_plugin__ marker. The logging writer
# component is named "ClickHouse" and therefore appears in script-land as
# Log::WRITER_CLICKHOUSE.
zeek_add_plugin(ClickHouse Writer
    SOURCES
        src/Plugin.cc
        src/ClickHouseWriter.cc
    SCRIPT_FILES
        scripts/ClickHouseWriter/__load__.zeek
    DEPENDENCIES
        CURL::libcurl
        ZLIB::ZLIB)
