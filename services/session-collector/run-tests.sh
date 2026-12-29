#!/usr/bin/env bash
# Run the collector unit tests inside the built runtime image.
#
#   docker compose build session-collector
#   services/session-collector/run-tests.sh
#
# The image intentionally contains only the runtime package, so mount the
# tests read-only. SELinux hosts need both label=disable and :z.
set -euo pipefail

cd "$(dirname "$0")"
IMAGE="${COLLECTOR_IMAGE:-ghcr.io/cxiyuan/portal-nas-session-collector:latest}"

exec docker run --rm --security-opt label=disable \
  -v "$PWD/tests:/app/tests:ro,z" \
  "$IMAGE" python -m unittest discover -s tests -v
