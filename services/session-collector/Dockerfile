# python:3.12-slim pinned to its multi-arch manifest-list digest. Update the
# tag, digest, and the pinned-version notes in deploy/README.md together.
FROM python:3.12-slim@sha256:df5f432ededef71dda688441d1e57f631b2427541ac6cce5cf65da41745d3f76

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    DATA_ROOT=/root/data

WORKDIR /app

# tzdata is needed for ZoneInfo when OPNsense startTime is a naive local
# datetime string.
RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends tzdata \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY collector ./collector

# The health file is written under DATA_ROOT/runtime; the deployment mounts
# /root/data (see docs/CONFIG.md). The container runs as root so it can write
# into that tree, matching the other services in this stack.
HEALTHCHECK --interval=30s --timeout=10s --start-period=30s --retries=3 \
    CMD python -m collector.healthcheck

CMD ["python", "-m", "collector"]
