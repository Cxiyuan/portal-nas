# python:3.12-slim pinned to its multi-arch manifest-list digest. Update the
# tag, digest, and the pinned-version notes in deploy/README.md together.
FROM python:3.12-slim@sha256:df5f432ededef71dda688441d1e57f631b2427541ac6cce5cf65da41745d3f76

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    DOCKER_HOST=unix:///var/run/docker.sock

WORKDIR /app

# tcpdump is used only for BPF syntax validation (`tcpdump -d`), not capture.
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends tcpdump \
 && rm -rf /var/lib/apt/lists/*

COPY requirements.txt ./
RUN pip install --no-cache-dir --disable-pip-version-check -r requirements.txt

COPY ops_agent.py ./

# Runs as root intentionally: it must talk to /var/run/docker.sock and write
# configuration under /root/data/stack/runtime. This is the only container
# with the Docker socket mounted, and it exposes no host port.
EXPOSE 8080

CMD ["gunicorn", "--bind", "0.0.0.0:8080", "--worker-class", "gthread", \
     "--workers", "1", "--threads", "4", "--timeout", "90", \
     "--access-logfile", "-", "--error-logfile", "-", "ops_agent:app"]
