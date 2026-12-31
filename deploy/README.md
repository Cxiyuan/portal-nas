# Audit stack deployment (CentOS 7.9)

Deployment infrastructure for the 30-user office internet audit stack:
OPNsense captive portal -> FreeRADIUS -> MariaDB, Zeek -> ClickHouse, a
Next.js UI, an OPNsense session collector, and a small token-protected
ops-agent that regenerates runtime configuration and restarts containers.

All paths below are absolute on the target host. All scripts are idempotent
unless explicitly marked destructive.

---

## 1. Host layout

The repository mirrors the deployed stack. On the server the tree is:

```text
/root/data/
  stack/                         # packaged/migrated source and configuration
    deploy/
      docker-compose.yml         # compose file (run from this directory)
      .env / .env.example
      README.md
      ops-agent/                 # Python 3.12 Flask service (built here)
      mariadb/conf.d/audit.cnf
      mariadb/init/20-databases-users.sh
      scripts/
      systemd/audit-radius-firewall.service
    apps/web/                    # build context ../apps/web
    zeek/                        # build context ../zeek
    services/session-collector/  # build context ../services/session-collector
    contracts/                   # SQL schemas mounted into the databases
    docs/
    runtime/                     # ephemeral generated config (excluded from packages)
      zeek/
      collector/
      clickhouse/
      state/
  runtime/                       # collector.health.json (host-wide runtime state)
  volumes/                       # persistent container data (never packaged)
    mariadb/
    clickhouse/
    clickhouse-logs/
    freeradius/raddb/            # extracted from the FreeRADIUS image
    freeradius/log/
    nextjs/                      # reserved; web is stateless today
  packages/                      # migration tarballs
```

`DATA_ROOT` defaults to `/root/data` and can be changed in `.env`; all
compose bind mounts and scripts use it. `/root` remains mode 700.

The compose file is in `deploy/`, so its build contexts are `../apps/web`,
`../zeek` and `../services/session-collector`. Keep that layout when copying
or packaging the stack.

## 2. Prerequisites

- CentOS 7.9, 4 vCPU / 5.7 GB RAM / 95 GB disk.
- Docker CE 26.1.4 and Compose plugin 2.27.1 (`scripts/install-docker.sh`).
- SELinux enforcing; `:Z`/`:z` labels are used on bind mounts.
- firewalld active; `DOCKER-USER` + firewalld source restrictions are
  installed by `scripts/install-firewall-unit.sh` (called by `deploy.sh`).
- Host IP `10.44.77.9`; OPNsense NAS `10.44.77.254`.
- Access to `ghcr.io/cxiyuan/portal-nas-*` (public packages need no login;
  private packages require `docker login ghcr.io`, see 3.1).
- FreeRADIUS shared secret of at least 16 characters.
- OPNsense captive-portal RADIUS server: **System → Access → Servers →
  Authentication Timeout ≤ 5 s** (required, see `docs/CONFIG.md`;
  OPNsense 26.7 hard-codes 3 retries, so 300 s would mean 900 s per attempt).
- The three build contexts must contain Dockerfiles. They are produced by the
  application teams in parallel; this directory does not modify them.

## 3. First deployment

```bash
cd /root/data/stack/deploy
cp .env.example .env
vi .env          # replace every change-me value; set ZEEK_INTERFACE
# Bootstrap login is admin / admin123 on the first run. The UI forces a
# password change after that first login; the default is never accepted as a
# new password. You can also set a strong ADMIN_PASSWORD here before first boot.

./scripts/install-docker.sh     # only on a new host without pinned Docker
./scripts/init-data.sh
./scripts/deploy.sh
./scripts/healthcheck.sh --external
```

`deploy.sh` runs, in order:

1. `init-data.sh` (directories, ownership, SELinux labels).
2. `bootstrap-freeradius.sh`:
   - starts MariaDB if needed and waits for its healthcheck;
   - detects the raddb directory inside `freeradius/freeradius-server:3.2.11`
     and extracts it to `/root/data/volumes/freeradius/raddb`;
   - writes a comment-only `clients.conf` and seeds the OPNsense client into
     the SQL `nas` table (`nas.secret` widened to 128), plus the local
     `127.0.0.1` / `audit-health` probe client
     (`RADIUS_PROBE_SECRET` generated into `.env` on first run) and the
     `__audit_health_probe__` radcheck account;
   - patches `mods-available/sql` for MariaDB, enables `read_clients = yes`
     and `mods-enabled/sql`;
   - redacts plaintext passwords from the SQL post-auth query;
   - enables `session { sql }` in `sites-available/default` and
     `inner-tunnel`, and patches the SQL authorize queries so every user gets
     one effective `Simultaneous-Use` value (personal > strictest valid
     group > default 3);
   - bounds `simul_count_query` / `simul_verify_query` to `radacct` rows with
     a Start/Interim write inside the last 7200 s, so a permanently stale open
     row cannot lock a user out;
   - adds a `NAS-IP-Address := Packet-Src-IP-Address` unlang block to the
     accounting section of `sites-available/default`;
   - creates `radius`/`audit_ui` databases and users, imports both schemas
     idempotently, and runs `freeradius -XC`.
3. `install-firewall-unit.sh` (RADIUS source restriction is in place before
   the ports are published).
4. `docker compose build` and `docker compose up -d` (or `USE_CI_IMAGES=1`
   to pull the CI-built GHCR images instead; see 3.1).
5. `healthcheck.sh --wait` then idempotent schema re-application/verification
   for ClickHouse and MariaDB (runs on every deploy, not only on empty volumes).

Placeholders containing `change-me` are rejected by `deploy.sh`. For a lab
only, `ALLOW_PLACEHOLDER_SECRETS=1 ./scripts/deploy.sh` overrides that.

## 3.1 Images from CI (GHCR)

`.github/workflows/images.yml` builds four `linux/amd64` images and pushes them
to GitHub Container Registry:

| Service | Image | Build context |
|---|---|---|
| web | `ghcr.io/cxiyuan/portal-nas-web` | `apps/web` |
| ops-agent | `ghcr.io/cxiyuan/portal-nas-ops-agent` | `deploy/ops-agent` |
| session-collector | `ghcr.io/cxiyuan/portal-nas-session-collector` | `services/session-collector` |
| zeek | `ghcr.io/cxiyuan/portal-nas-zeek` | `zeek` |

Tag policy:

- `push` to `main`: `latest` and `sha-<short>` (for example `sha-1a2b3c4`).
- Pull requests: build only, no push.
- `workflow_dispatch`: manual rebuild of `main`.

Pin production to `sha-<short>`; `latest` moves on every `main` push. The
`*_IMAGE` variables in `.env` decide which reference Compose uses (defaults are
in `deploy/.env.example`).

### CI checks, scanning, and pinned versions

Every run executes three checks before any image build:

- `test-web`: `npm ci`, `npx next typegen` (route types only, not a build),
  and `npx tsc --noEmit --incremental false` in `apps/web`; `next build` is
  never run.
- `test-collector`: Python 3.12, installs
  `services/session-collector/requirements.txt`, then runs
  `python -m unittest discover -s tests` (currently 48 tests).
- `lint`: `bash -n deploy/scripts/*.sh`; pull requests also run
  `git diff --check` against the base commit.

The `build` matrix declares `needs: [test-web, test-collector, lint]`, so a
failing check stops all four image builds and no GHCR push happens. The three
checks run in parallel; the four image builds run in parallel after them.

After each image build, Trivy scans the image's OS packages and language
dependencies (`vuln-type: os,library`) and prints HIGH/CRITICAL findings. The
default is report-only (`exit-code: 0`) because the first scans may expose
inherited base-image findings. A manual `workflow_dispatch` with
`fail_on_critical=true` scans CRITICAL only and fails the run on findings.
Pull-request builds are loaded into the runner's daemon and scanned without
pushing. On `main` the image is pushed before the scan, so a failed opt-in gate
marks the run as failed but does not delete the already-pushed `sha-<short>`
tag: never deploy a run whose scan gate failed. Making scanning a hard
pre-push gate would require splitting build, scan, and push into separate
steps/jobs.

Pinned inputs:

- Workflow actions use full commit SHAs with the release in a comment, for
  example `actions/checkout@<sha> # v4.4.0`. To update one, resolve the new
  tag with
  `git ls-remote https://github.com/<owner>/<repo>.git refs/tags/<tag> 'refs/tags/<tag>^{}'`
  and replace both the SHA and the comment.
- Dockerfile base images use a tag plus the multi-arch manifest-list digest:
  - `apps/web/Dockerfile`: `node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400`
  - `deploy/ops-agent/Dockerfile`: `python:3.12-slim@sha256:df5f432ededef71dda688441d1e57f631b2427541ac6cce5cf65da41745d3f76`
  - `services/session-collector/Dockerfile`: `python:3.12-slim@sha256:df5f432ededef71dda688441d1e57f631b2427541ac6cce5cf65da41745d3f76`
  - `zeek/Dockerfile`: `zeek/zeek:9.0.2@sha256:3e411089767bdcb3c5e6c07c1326d8bbad95a7a5515c7fc345ca48373ca66366`

  The digest is the manifest-list/index digest, not a per-platform manifest, so
  it still resolves for `linux/amd64` and other platforms; the tag stays in the
  reference for readability. Digest pins freeze base-image updates: bump the
  tag and digest together, rebuild, and rerun the Trivy job when a base-image
  release is needed. Compose service images (MariaDB, ClickHouse, FreeRADIUS)
  are not covered by this workflow and keep their existing tags.

First release:

1. Push `main` (or run the workflow manually); the four matrix jobs build and
   push the images.
2. Watch the run with `gh run list --workflow images.yml` and
   `gh run watch <run-id>`.
3. Set package visibility (public is simplest for anonymous pulls).
4. On the host, pin the four `*_IMAGE` values to the `sha-<short>` tags from
   that run, then run `USE_CI_IMAGES=1 ./scripts/deploy.sh`.

Deploy from CI images:

```bash
cd /root/data/stack/deploy
cp .env.example .env
vi .env                     # set the four *_IMAGE values (pin sha-...) and secrets
# Only needed if the GHCR packages are private:
echo "$GHCR_TOKEN" | docker login ghcr.io -u <github-user> --password-stdin
USE_CI_IMAGES=1 ./scripts/deploy.sh
```

`USE_CI_IMAGES=1` makes `deploy.sh` run `docker compose pull` and
`docker compose up -d --no-build` instead of `docker compose build`. The
default (`USE_CI_IMAGES=0`) keeps the original local-build behaviour, and
`docker compose build` still works because every `build:` section is retained.

Manual equivalent:

```bash
cd /root/data/stack/deploy
docker compose pull
docker compose up -d --remove-orphans --no-build
```

Package visibility: public packages can be pulled anonymously. If they stay
private, create a classic PAT with `read:packages` and run
`docker login ghcr.io` on the host (never commit the token). The workflow's
`GITHUB_TOKEN` can push but usually cannot change package visibility; set it in
GitHub → Packages → `portal-nas-*` → Package settings, or with a user token:

```bash
gh api --method PATCH /user/packages/container/portal-nas-web -f visibility=public
```

The optional `make_public` input of `workflow_dispatch` is best effort and
prints a warning if `GITHUB_TOKEN` lacks package-admin rights. There is no PAT
in the repository or workflow.

## 4. Services, networks, ports

| Service | Image/build | Networks | Host exposure |
|---|---|---|---|
| mariadb | `mariadb:10.11.20` | core | none |
| clickhouse | `clickhouse/clickhouse-server:25.8.33.6` | core, static `172.30.240.10` | none |
| freeradius | `freeradius/freeradius-server:3.2.11` | core + edge | `10.44.77.9:1812/udp`, `1813/udp` |
| zeek | GHCR `portal-nas-zeek` / build `../zeek` | host (`NET_RAW`, `NET_ADMIN`, not privileged) | none |
| session-collector | GHCR `portal-nas-session-collector` / build `../services/session-collector` | core + edge | none |
| web | GHCR `portal-nas-web` / build `../apps/web` | core + edge | `10.44.77.9:80/tcp` (host 80 → container 3000) |
| ops-agent | GHCR `portal-nas-ops-agent` / build `./ops-agent` | core | none |

- `core` is an internal bridge (`172.30.240.0/24`). It has no external route.
- `edge` is a normal bridge. It is required because published ports and the
  collector's outbound OPNsense API call cannot use an internal-only network.
  MariaDB, ClickHouse and ops-agent are never attached to `edge`.
- ClickHouse has a fixed core address so host-networked Zeek can reach the
  HTTP interface (port 8123) without publishing a port. `ZEEK_CH_HOST`/
  `ZEEK_CH_PORT` in `.env`
  must match the compose IPAM subnet/address if you change them.
- Log rotation for every container: json-file, 10 MB x 3.
- Healthchecks cover every service. Restart policy: `unless-stopped`.

## 5. Environment variables

`.env.example` is the complete list. Key groups:

- MariaDB: `MARIADB_ROOT_PASSWORD`, `UI_DB_NAME/USER/PASSWORD` (audit_ui),
  `RADIUS_DB_NAME/USER/PASSWORD` (radius). The UI user is granted access to
  both schemas so the UI can manage radcheck/radreply.
- Images: `WEB_IMAGE`, `OPS_AGENT_IMAGE`, `COLLECTOR_IMAGE`, `ZEEK_IMAGE`
  (GHCR references; pin `sha-<short>` in production, see 3.1).
- FreeRADIUS: `RADIUS_SHARED_SECRET`, `OPNSENSE_NAS_IP`, `RADIUS_BIND_IP`,
  `FREERADIUS_RADDB_CONTAINER_PATH`. `RADIUS_PROBE_SECRET` is generated by
  `bootstrap-freeradius.sh` when empty (leave it blank in `.env.example`);
  `RADIUS_INVALID_WINDOW_SECONDS` (default 900) controls the
  invalid-Message-Authenticator window of the health check.
- ClickHouse: `CH_DB`, `CH_USER`, `CH_PASSWORD`, `CH_RETENTION_DAYS`,
  `ZEEK_CH_HOST`, `ZEEK_CH_PORT`, `CH_MEM_LIMIT`, `CH_MAX_*`.
  `deploy.sh` derives `CH_SERVER_MAX_MEMORY_USAGE` as ~80% of `CH_MEM_LIMIT`
  and writes it back to `.env` (idempotent) so the server stays below the
  cgroup limit; see `docs/CONFIG.md`.
- Web: `AUTH_SECRET`, `ADMIN_USER`, `ADMIN_PASSWORD`, `NEXTAUTH_URL`,
  `WEB_BIND_IP`, and optional `MFA_ENCRYPTION_KEY` (dedicated AES-256-GCM key
  for console TOTP secrets; falls back to `AUTH_SECRET` when empty).
  `ADMIN_PASSWORD` only seeds an empty `audit_ui.users` table; the default is
  accepted for the first login only and the UI forces a change.
- Collector: `OPNSENSE_URL`, `OPNSENSE_API_KEY`, `OPNSENSE_API_SECRET`,
  `OPNSENSE_ZONE_ID`, `OPNSENSE_VERIFY_TLS`, `COLLECTOR_POLL_SECONDS`,
  `COLLECTOR_RADACCT_REAP_GRACE_SECONDS`,
  `COLLECTOR_RADACCT_REAP_NAS_IP`, `COLLECTOR_ACCOUNTING_STALE_SECONDS`,
  `COLLECTOR_ACCOUNTING_ALERT_POLLS`.
- ops-agent: `OPS_AGENT_TOKEN`.
- Zeek defaults: `ZEEK_INTERFACE`, `ZEEK_BPF_FILTER`, `ZEEK_ENABLED_LOGS`.
- Firewall helper: `OPEN_WEB_FIREWALL`, `WEB_ALLOW_CIDR`.

Secrets written into FreeRADIUS SQL config (`RADIUS_DB_PASSWORD`) and the
shared secret are restricted to `[A-Za-z0-9._:@%+=-]` (shared secret also
allows `/`). Generate values with `openssl rand -hex 32`. The scripts source
`.env` as shell, so quote any value containing spaces, for example
`ZEEK_BPF_FILTER="not net 10.44.77.0/24"`.

The web and collector containers receive both `MARIADB_*`/`DB_*` and
`RADIUS_DB_*` aliases plus `CLICKHOUSE_*`/`CH_*` aliases; see
`docker-compose.yml` for the exact set. The application code in the parallel
build contexts should consume these names (or be adjusted accordingly).

## 6. FreeRADIUS bootstrap details and fallback

`bootstrap-freeradius.sh` flags:

```bash
./scripts/bootstrap-freeradius.sh              # extract/patch + DB (normal)
./scripts/bootstrap-freeradius.sh --force      # re-extract from the image (backup kept)
./scripts/bootstrap-freeradius.sh --skip-db    # config only
./scripts/bootstrap-freeradius.sh --db-only    # DB users/schema only
```

The 3.2.11 image stores its configuration at `/etc/freeradius`; `/etc/raddb`
is a symlink to `/etc/freeradius`. Compose therefore mounts the host raddb at
`${FREERADIUS_RADDB_CONTAINER_PATH}` (default `/etc/freeradius`), never at
`/etc/raddb`. If you mount over `/etc/raddb`, the symlink is shadowed and the
server keeps reading the image copy — do not do that.

The script detects the real config path at runtime and writes it to `.env`.
If a future image moves the directory:

```bash
# inspect
docker run --rm --entrypoint sh freeradius/freeradius-server:3.2.11 \
  -c 'ls -l /etc/raddb; ls /etc/freeradius/radiusd.conf'
# re-extract after updating FREERADIUS_RADDB_CONTAINER_PATH in .env
./scripts/bootstrap-freeradius.sh --force
```

Other details:

- `clients.conf` is comment-only. NAS clients live in the SQL `nas` table
  (`read_clients = yes`); manage them in 认证管理 → NAS 客户端 and restart
  FreeRADIUS after changing the secret or NAS IP. OPNsense's RADIUS shared
  secret must match the `nas.secret` value.
- `mods-enabled/sql` is a symlink to `../mods-available/sql`; the module is
  patched to `dialect = "mysql"`, `driver = "rlm_sql_mysql"`,
  `server = "mariadb"`, `login/password` from `.env`, `radius_db = "radius"`.
- The MySQL post-auth query's `User-Password/Chap-Password` value is replaced
  with `[redacted]`.
- `sites-available/default` and `sites-available/inner-tunnel` have
  `session { sql }` enabled (idempotent). Without it FreeRADIUS accepts
  `Simultaneous-Use` check items but never enforces them.
- `queries.conf`'s `authorize_check_query` is rewritten to return exactly one
  `Simultaneous-Use` row per user: personal `radcheck` value (1-6), else the
  **smallest valid value across all group memberships** (1-6; strictest limit
  wins), else `3`. `radusergroup.priority` is not consulted for concurrency.
  `authorize_group_check_query` excludes `Simultaneous-Use` so the value is not
  duplicated. Change desktop concurrent limits in 认证管理 → 用户管理/用户组.
- `simul_count_query` and `simul_verify_query` also require
  `COALESCE(a.acctupdatetime, a.acctstarttime) > NOW() - INTERVAL 7200 SECOND`.
  This is the SQL-side guard against stale open `radacct` rows; it assumes
  OPNsense keeps sending Interim-Updates (`Acct-Interim-Interval=300`) for
  active sessions. A bootstrap run patches it; the running FreeRADIUS keeps
  using the old query until `docker restart audit-freeradius`.
- The session collector additionally closes matching `radacct` rows as soon as
  the portal confirms a session ended (`AcctStopTime IS NULL` guard plus
  username/acct-session-id/NAS when known). Orphan rows absent from the portal
  and older than `COLLECTOR_RADACCT_REAP_GRACE_SECONDS` (default 300 s) are
  swept. This keeps the `radacct` open count aligned with the dashboard and is
  independent of the FreeRADIUS SQL window.
- The accounting section starts with an `if (!&NAS-IP-Address)` block that
  copies `Packet-Src-IP-Address`, so radacct rows always carry the NAS IP.
- Radb/log ownership is set to uid/gid 101 (`freerad`).

Manual config check (MariaDB must be healthy):

```bash
docker run --rm --network audit_core \
  -v /root/data/volumes/freeradius/raddb:/etc/freeradius:z \
  --entrypoint freeradius freeradius/freeradius-server:3.2.11 -XC
```

## 7. Database initialization and fallback

MariaDB first boot mounts and runs:

- `contracts/mariadb-ui-schema.sql` -> `/docker-entrypoint-initdb.d/10-ui-schema.sql`
- `deploy/mariadb/init/20-databases-users.sh` -> creates radius/user grants
  after the UI schema exists (including `SELECT` on `audit_ui.assets` for the
  session collector).

`bootstrap-freeradius.sh` repeats users/grants and imports the FreeRADIUS
schema from
`raddb/mods-config/sql/main/mysql/schema.sql` idempotently
(the schema uses `CREATE TABLE IF NOT EXISTS`).

Fallback imports if a data directory predates the init scripts:

```bash
cd /root/data/stack/deploy
docker compose exec -T mariadb sh -c 'exec mysql -uroot -p"$MARIADB_ROOT_PASSWORD"' \
  < ../contracts/mariadb-ui-schema.sql
docker compose exec -T mariadb sh -c 'exec mysql -uroot -p"$MARIADB_ROOT_PASSWORD" radius' \
  < /root/data/volumes/freeradius/raddb/mods-config/sql/main/mysql/schema.sql
```

`deploy.sh` now re-applies `contracts/mariadb-ui-schema.sql` on **every**
deploy (not only when tables are missing), then verifies the 4 audit_ui tables.
The file is idempotent (`CREATE TABLE IF NOT EXISTS`); future columns must be
added as `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` (MariaDB 10.11 supports it).

ClickHouse mounts `contracts/clickhouse-schema.sql` into
`/docker-entrypoint-initdb.d`; init scripts only run on an empty data
directory. `deploy.sh` therefore **always** re-applies the whole file instead
of skipping when the 8 objects exist:

```bash
cd /root/data/stack/deploy
docker compose exec -T clickhouse sh -c \
  'exec clickhouse-client --user "$CLICKHOUSE_USER" --password "$CLICKHOUSE_PASSWORD" --multiquery' \
  < ../contracts/clickhouse-schema.sql
```

The file is idempotent: `CREATE ... IF NOT EXISTS`, `ALTER TABLE ... ADD COLUMN
IF NOT EXISTS` and `DROP VIEW IF EXISTS audit.events; CREATE VIEW ...`. After
import, `deploy.sh` verifies 8 objects plus `zeek_http.status_code`,
`zeek_ssl.established`, `audit.events.success` and `audit.events.server_ip`,
so an upgrade of an existing volume cannot silently keep the old view. Upgrades must use `deploy.sh` (or the
manual import above); starting `docker compose up -d` without re-applying the
schema can leave the web UI querying columns/views that do not exist.

Before manually re-applying on a live host, back up the current view:

```bash
cd /root/data/stack/deploy
mkdir -p /root/data/backup
docker compose exec -T clickhouse sh -c \
  'exec clickhouse-client --user "$CLICKHOUSE_USER" --password "$CLICKHOUSE_PASSWORD" --query "SHOW CREATE VIEW audit.events"' \
  > "/root/data/backup/audit.events.$(date +%Y%m%d%H%M%S).sql"
```

Verify the upgrade (expect `4`):

```bash
cd /root/data/stack/deploy
docker compose exec -T clickhouse sh -c \
  'exec clickhouse-client --user "$CLICKHOUSE_USER" --password "$CLICKHOUSE_PASSWORD" --multiquery' <<'SQL'
SELECT count() AS required_columns
  FROM system.columns
 WHERE database = 'audit'
   AND ((table = 'zeek_http' AND name = 'status_code')
     OR (table = 'zeek_ssl' AND name = 'established')
     OR (table = 'events' AND name = 'success')
     OR (table = 'events' AND name = 'server_ip'));
SQL
```

Then log in as an admin and confirm `/api/events` and `/api/overview?range=24h`
both return HTTP 200 and a non-empty `topDomains`; clicking a Top IP should
open `/events?serverIp=...&range=...` with matching rows.

The MariaDB server time zone is pinned to `+08:00` in
`deploy/mariadb/conf.d/audit.cnf` to match `TZ=Asia/Shanghai` and the
FreeRADIUS `FROM_UNIXTIME()` accounting values. Change both together.

## 8. ops-agent

Internal-only Flask service on port 8080, built from `deploy/ops-agent`.
It authenticates every endpoint except `/health` with
`Authorization: Bearer $OPS_AGENT_TOKEN` (constant-time compare), has no
arbitrary shell, and only restarts the compose services `zeek`,
`session-collector` and `freeradius` through the Docker socket.

Endpoints:

| Method/path | Effect |
|---|---|
| `GET /health` | liveness + MariaDB/ClickHouse/Docker dependency flags |
| `GET /health/radius` | local `radtest` probe + `invalid Message-Authenticator` count from radius.log (always HTTP 200; `ok=false` on failure) |
| `POST /apply/zeek` | read `zeek.*` settings, write runtime/zeek, restart zeek |
| `POST /apply/collector` | read `collector.pollSeconds`/`opnsense.*`, write runtime/collector, restart collector |
| `POST /apply/clickhouse-ttl` | read `clickhouse.retentionDays`, run `ALTER TABLE ... MODIFY TTL` on the five `audit.zeek_*` tables |
| `POST /apply/freeradius` | restart freeradius to reload the SQL `nas` table |

`/health/radius` finds the `freeradius` compose container by label, runs
`radtest __audit_health_probe__ invalid-password 127.0.0.1 0` with a 5 s
timeout via `exec_run` (secret passed as argv, never logged or returned), and
requires `Access-Reject`. The probe account exists in `radcheck` with a
different fixed password, so the SQL authorize path runs; after the reply,
ops-agent requires a new `radpostauth` row for the account with
`reply = Access-Reject`, proving the SQL post-auth write. It also reads the last 5000 lines of
`/host/freeradius-log/radius.log` — the ops-agent service mounts
`${DATA_ROOT}/volumes/freeradius/log` read-only at `/host/freeradius-log` —
and counts `invalid Message-Authenticator` lines within
`RADIUS_INVALID_WINDOW_SECONDS` (default 900 s). Results are cached for 10 s.

Settings come from MariaDB `audit_ui.settings` (missing rows fall back to the
defaults injected into the container environment). A request may override
values:

```json
{"settings": {"zeek.interface": "ens192", "zeek.bpfFilter": "not net 10.44.77.0/24"}}
```

Only the allowlisted keys listed in `docs/API.md` are accepted; unknown keys,
control characters and invalid integers/URLs are rejected. Secret values are
returned masked.

Manual call without publishing a port:

```bash
cd /root/data/stack/deploy
docker compose exec -T ops-agent python - <<'PY'
import json, os, urllib.request
req = urllib.request.Request(
    "http://127.0.0.1:8080/apply/zeek",
    data=b"{}",
    headers={"Authorization": "Bearer " + os.environ["OPS_AGENT_TOKEN"],
             "Content-Type": "application/json"},
    method="POST")
print(urllib.request.urlopen(req, timeout=120).read().decode())
PY
```

### Runtime configuration contract

ops-agent writes atomically:

```text
/root/data/stack/runtime/zeek/zeek.env       # shell-sourceable, exported vars
/root/data/stack/runtime/zeek/zeek.json
/root/data/stack/runtime/zeek/site.zeek     # only when enabledLogs is a subset
/root/data/stack/runtime/zeek/last-applied.json
/root/data/stack/runtime/collector/collector.env
/root/data/stack/runtime/collector/collector.json
/root/data/stack/runtime/collector/last-applied.json
```

They are bind-mounted into the containers as `/run/audit/zeek` and
`/run/audit/collector` (read-only). The compose service for the collector
sources `/run/audit/collector/collector.env` before it execs
`python -m collector`, and the Zeek service sources
`/run/audit/zeek/zeek.env` before exec'ing the image's
`clickhouse-zeek-entrypoint`. Docker `restart` does not re-read compose
`env_file`, so this file is how a UI-triggered change reaches the process.
`zeek.env` includes `ZEEK_IFACE`, `ZEEK_CAPTURE_FILTER`, `ZEEK_ENABLED_LOGS`
and the ClickHouse connection variables (`CLICKHOUSE_URL`,
`CLICKHOUSE_DATABASE`, ...). When the UI disables a log, ops-agent also writes
`site.zeek`, which loads the installed `site/local.zeek` and removes the
corresponding `clickhouse-<log>` filter; `ZEEK_LOCAL_SCRIPT` points at it.
`collector.env` includes the OPNsense URL/key/secret, zone ID and poll
interval.

## 9. Firewall

`scripts/install-firewall-unit.sh` installs
`/etc/systemd/system/audit-radius-firewall.service` and runs
`scripts/firewall-docker-user.sh` now and after Docker/firewalld start:

- Dedicated `AUDIT_RADIUS` chain in `DOCKER-USER`:
  UDP 1812/1813 from `OPNSENSE_NAS_IP` is allowed, all other sources are
  dropped.
- firewalld rich rules allow UDP 1812/1813 from the NAS only (covers the
  docker-proxy/host INPUT path).
- When `OPEN_WEB_FIREWALL=1`, TCP `${WEB_PORT:-80}` (default 80) is allowed from `WEB_ALLOW_CIDR`
  (default `10.44.77.0/24`). Set it to `0` when using a reverse proxy or a
  different management subnet.

Re-apply after changing the NAS IP or a firewalld reload:

```bash
/root/data/stack/deploy/scripts/install-firewall-unit.sh
```

## 10. Backup, migration, reset

```bash
./scripts/package.sh
# -> /root/data/packages/audit-stack-YYYYmmdd-HHMMSS.tar.gz (mode 600)
```

The archive contains `stack/` only and excludes `.env`, `volumes/`,
`runtime/`, `packages/`, `node_modules/`, `.next/`, `__pycache__`, `.git/`,
PCAPs and test-data/fixture directories. The script aborts if a `.env` file
sneaks into the archive. Docker images, `/var/lib/docker` and database volumes
are intentionally not packaged.

Restore on a new host:

```bash
mkdir -p /root/data
tar -C /root/data -xzf audit-stack-YYYYmmdd-HHMMSS.tar.gz
cd /root/data/stack/deploy
cp .env.example .env    # fill secrets again
./scripts/init-data.sh
./scripts/deploy.sh
```

Destructive reset (stops containers, deletes `volumes/` and `runtime/`; keeps
source and `packages/`):

```bash
./scripts/reset-data.sh --yes
# non-interactive: CONFIRM_RESET=RESET ./scripts/reset-data.sh --yes
```

## 11. Health and operations

```bash
cd /root/data/stack/deploy
./scripts/healthcheck.sh            # snapshot; exits non-zero if unhealthy
./scripts/healthcheck.sh --wait --timeout 420
./scripts/healthcheck.sh --external # also checks 1812/1813 sockets and the UI
docker compose ps
docker compose logs -f --tail=100 freeradius
```

Container logs rotate at 10 MB x 3. FreeRADIUS also writes detail/accounting
logs under `/root/data/volumes/freeradius/log`; ClickHouse server logs under
`/root/data/volumes/clickhouse-logs`.

### RADIUS acceptance checklist (R2)

- OPNsense **System → Access → Servers → RADIUS → Authentication Timeout** is
  **5 s or less** and the captive portal still logs in. OPNsense 26.7
  hard-codes 3 retries, so this caps one attempt at 15 s (not 900 s).
- The SQL `nas` table contains the generated probe row `nasname=127.0.0.1`,
  `shortname=audit-health` — it is hidden from the NAS page and protected by
  the API; it must survive NAS edits and secret rotations.
  FreeRADIUS must be restarted after the row/secret changes.
- `/api/admin/health` returns a `radius` dimension with
  `probeReply: "Access-Reject"` and `invalidAuthenticatorCount: 0`. Verify from
  inside the ops-agent container (no published port):

  ```bash
  docker compose exec -T ops-agent python - <<'PY'
  import os, urllib.request
  req = urllib.request.Request(
      "http://127.0.0.1:8080/health/radius",
      headers={"Authorization": "Bearer " + os.environ["OPS_AGENT_TOKEN"]})
  print(urllib.request.urlopen(req, timeout=15).read().decode())
  PY
  ```

  or open 系统管理 → 系统健康 and confirm the FreeRADIUS card is green.
  Wait at least 10 s between probe checks: the 10 s cache keeps `checkedAt`
  unchanged and does not insert a new `radpostauth` row.
- Negative test: change the OPNsense RADIUS shared secret so it no longer
  matches `nas.secret`, trigger a login, and confirm the FreeRADIUS card turns
  red within one 15 s refresh (`invalidAuthenticatorCount` > 0), then restore
  the secret. Login attempts should fail within ~15 s, never hang the portal.

## 11.1 OPNsense captive portal patch (R3)

`deploy/opnsense/` contains the `opnsense-patch` form of the R3 fix
(`AccessController::getClientIp()` must take the trusted last hop, not the
client-supplied `X-Forwarded-For`). It is included in the migration tarball.

Deploy / verify / roll back from CentOS:

```bash
scp -r /root/data/stack/deploy/opnsense root@10.44.77.254:/root/opnsense-patch
ssh root@10.44.77.254 'sh /root/opnsense-patch/apply-patches.sh'
ssh root@10.44.77.254 'sh /root/opnsense-patch/apply-patches.sh --status'
ssh root@10.44.77.254 'sh /root/opnsense-patch/apply-patches.sh --revert'
```

After any OPNsense upgrade the `/usr/local` tree is replaced. Run `--status`
first; if it is not `applied`, stop and re-check the patch context/reapply
instead of silently continuing. `--check` also verifies the P0 prerequisite:
`/conf/config.xml` must be `wwwonly:wheel 0640`. A root-side rewrite that
changes that ownership makes every portal API return HTTP 500; restore it with
`chown wwwonly:wheel /conf/config.xml && chmod 0640 /conf/config.xml`.

Details and troubleshooting: `deploy/opnsense/README.md`.

## 12. SELinux, firewall and troubleshooting notes

- Docker must run with `"selinux-enabled": true` (installed by
  `install-docker.sh`). Bind mounts use `:Z` for single-container data,
  `:z` for directories shared by multiple containers (FreeRADIUS raddb under
  a one-off config-check container, runtime dirs, docker.sock).
- If ops-agent gets `permission denied` on `/var/run/docker.sock`, check
  `ausearch -m avc -ts recent`. The socket is mounted `:z`; do not disable
  SELinux globally.
- `docker compose` v2 prints an "obsolete version" warning for the 2.4
  compose file; it is harmless.
- If the UI is not reachable, confirm `firewall-cmd --list-rich-rules` shows
  the `${WEB_PORT:-80}` rule and `ss -ltn` shows `10.44.77.9:80`. Docker publishing
  requires the `edge` network; do not move web to core only.
- If Zeek cannot reach ClickHouse, test from the host:
  `nc -vz 172.30.240.10 8123`. The core network is internal by design; the
  fixed address is the supported path for host-networked Zeek.
- If the collector cannot reach OPNsense, verify the API URL from inside the
  container (`edge` network) and that the API key/secret/zone are correct.
  HTTPS with the OPNsense self-signed certificate is expected;
  `OPNSENSE_VERIFY_TLS=false` is passed by default.
- If FreeRADIUS logs "failed to connect to mariadb", verify the radius DB
  user was created and the MariaDB healthcheck passes; rerun
  `bootstrap-freeradius.sh --db-only` after a password change.
- If RADIUS packets from OPNsense are dropped, confirm the NAS IP in `.env`,
  rerun `install-firewall-unit.sh`, and check
  `iptables -S DOCKER-USER` and `firewall-cmd --list-rich-rules`.
- If ClickHouse starts with an old volume that lacks tables or new columns,
  re-run `deploy.sh` (it re-applies the schema every time) or use the manual
  import in section 7. Do not assume init scripts run again on an existing
  volume.

## 13. Assumptions / integration points

These are deliberately explicit because the application build contexts are
written in parallel and are not modified here:

1. `../apps/web`, `../zeek` and `../services/session-collector` each provide a
   `Dockerfile` compatible with `docker compose build` and the CI workflow
   (no build args).
2. Zeek's image entrypoint is `/usr/local/bin/clickhouse-zeek-entrypoint`,
   requires `ZEEK_IFACE`, and reads `ZEEK_CAPTURE_FILTER`. The compose service
   sources `/run/audit/zeek/zeek.env` and then execs that entrypoint so UI
   changes apply on restart. The ClickHouse writer uses `CLICKHOUSE_URL`,
   `CLICKHOUSE_DATABASE`, `CLICKHOUSE_USER`, `CLICKHOUSE_PASSWORD` and
   `CLICKHOUSE_TABLE_PREFIX=zeek_`. Disabling a log makes ops-agent write a
   `site.zeek` wrapper that `@load site/local.zeek` and removes the matching
   `clickhouse-<log>` filter; this assumes the installed Zeek script search
   path includes `share/zeek`.
3. Session-collector reads `OPNSENSE_*`, `COLLECTOR_POLL_SECONDS`,
   `COLLECTOR_RADACCT_REAP_GRACE_SECONDS`,
   `COLLECTOR_ACCOUNTING_STALE_SECONDS`, `COLLECTOR_ACCOUNTING_ALERT_POLLS`,
   `DATA_ROOT`, `ASSET_DB`, the `MARIADB_*`/RADIUS variables and
   `CH_HOST`/`CH_PORT`/`CH_USER`/`CH_PASSWORD`/`CH_DATABASE`; the compose
   service sources `collector.env` and execs `python -m collector`. The
   collector writes `/root/data/runtime/collector.health.json`; the web
   container mounts that directory read-only at `/app/runtime` (uid 1001
   cannot traverse `/root`) and sets
   `COLLECTOR_HEALTH_FILE=/app/runtime/collector.health.json`. It can reach
   OPNsense via the edge network and the API should accept
   `OPNSENSE_VERIFY_TLS=false` for the self-signed certificate.
4. The web app consumes the env names in `docker-compose.yml` (Auth.js
   `AUTH_SECRET`/`NEXTAUTH_URL`, MariaDB/ClickHouse/ops-agent variables) and
   serves `/api/me` for the healthcheck.
5. ClickHouse uses the default user named by `CH_USER` (`default`) with
   `CH_PASSWORD`; the internal network is the only exposure.
6. Container UIDs are those of the upstream images: MariaDB 999, ClickHouse
   101, FreeRADIUS 101. A future image change may require updating
   `init-data.sh`/`bootstrap-freeradius.sh`.
7. `DATA_ROOT` is `/root/data`; paths in the systemd unit and ops-agent runtime
   contract assume the stack lives at `/root/data/stack`.
