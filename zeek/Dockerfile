# Multi-stage image for the bare-mode Zeek sensor that writes selected logs
# directly to ClickHouse over HTTP.
#
#   docker build -t audit-zeek:9.0.2 .
#
# Run (SPAN interface visible in the host network namespace):
#   docker run --rm --net=host --cap-add=NET_RAW --cap-add=NET_ADMIN \
#     --stop-timeout 30 \
#     -e ZEEK_IFACE=eth1 \
#     -e CLICKHOUSE_URL=http://127.0.0.1:8123 \
#     -e CLICKHOUSE_DATABASE=audit \
#     -e CLICKHOUSE_USER=default \
#     -e CLICKHOUSE_PASSWORD=secret \
#     audit-zeek:9.0.2
#
# No local Zeek log files are written; ClickHouse is the only sink.

# ---------------------------------------------------------------------------
# Build stage: compile the plugin against the exact Zeek release in the image.
# ---------------------------------------------------------------------------
# zeek/zeek:9.0.2 pinned to its multi-arch manifest-list digest. Update the
# tag, digest, and the pinned-version notes in deploy/README.md together.
FROM zeek/zeek:9.0.2@sha256:3e411089767bdcb3c5e6c07c1326d8bbad95a7a5515c7fc345ca48373ca66366 AS plugin-builder

USER root

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
        build-essential \
        cmake \
        pkg-config \
        libcurl4-openssl-dev \
        zlib1g-dev \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /build

COPY clickhouse-writer/ /build/clickhouse-writer/

# zeek-config lives in /usr/local/zeek/bin, which is already on PATH in the
# official image. The plugin installs itself into Zeek's plugin directory.
RUN cmake -S /build/clickhouse-writer -B /build/clickhouse-writer/build \
        -DCMAKE_BUILD_TYPE=Release \
        -DZEEK_CMAKE_DIR="$(zeek-config --cmake_dir)" \
 && cmake --build /build/clickhouse-writer/build --parallel \
 && cmake --install /build/clickhouse-writer/build \
 && mkdir -p /out \
 && cp -a "$(zeek-config --plugin_dir)/ClickHouse_Writer" /out/ClickHouse_Writer

# ---------------------------------------------------------------------------
# Runtime stage: same Zeek release, only the plugin and site config added.
# ---------------------------------------------------------------------------
FROM zeek/zeek:9.0.2@sha256:3e411089767bdcb3c5e6c07c1326d8bbad95a7a5515c7fc345ca48373ca66366

USER root

# libcurl4t64 is the Debian 13 (trixie) runtime package for libcurl.so.4,
# which the plugin links against. Fall back to libcurl4 for older bases.
# zlib's runtime is already part of the image.
RUN apt-get update \
 && ( apt-get install -y --no-install-recommends libcurl4t64 \
      || apt-get install -y --no-install-recommends libcurl4 ) \
 && rm -rf /var/lib/apt/lists/*

COPY --from=plugin-builder /out/ClickHouse_Writer /tmp/ClickHouse_Writer
RUN cp -a /tmp/ClickHouse_Writer "$(zeek-config --plugin_dir)/" \
 && rm -rf /tmp/ClickHouse_Writer

COPY site/local.zeek /usr/local/zeek/share/zeek/site/local.zeek
COPY docker-entrypoint.sh /usr/local/bin/clickhouse-zeek-entrypoint

RUN chmod 0755 /usr/local/bin/clickhouse-zeek-entrypoint

WORKDIR /usr/local/zeek

# Zeek needs raw packet access and, for a SPAN interface, host networking.
# Run the container as root with NET_RAW/NET_ADMIN (see README).
STOPSIGNAL SIGTERM
ENTRYPOINT ["/usr/local/bin/clickhouse-zeek-entrypoint"]
