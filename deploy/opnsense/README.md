# OPNsense captive portal patches

Repository side of R3 (client IP trust for the captive portal). Everything here
is copied to the firewall once and then applied with a single command.

## Why the firewall has to be patched

`AccessController::getClientIp()` returns the whole `X-Forwarded-For` header
whenever the request arrives from `127.0.0.1`. The captive portal page is served
by lighttpd, which always proxies to the MVC API from loopback and *appends* the
real peer address to `X-Forwarded-For`. Any client can therefore send its own
header and have the portal record an arbitrary `ipAddress`, which then lands in
`captiveportal` sessions and in `auth_sessions`.

The collector can only sanitise single values, comma chains and junk tokens; it
cannot tell which hop is genuine, because by then the header is already
collapsed. The trustworthy address is only known inside the portal process,
which is why this one patch cannot be replaced from the CentOS side.

Alternative without touching the firewall: serve the portal over HTTPS with a
reverse proxy that overwrites `X-Forwarded-For` instead of appending, or stop
using the loopback proxy. Both are larger changes than the patch and are not
implemented.

## Patch format

`patches/*.patch` are plain `git format-patch` files whose paths are rooted at
the OPNsense core repository (`a/src/opnsense/...`). Applied from `/usr/local`
with `-p2` they map onto the installed tree, which is exactly what the stock
`opnsense-patch` tool does, so the same files can also be applied by hand or
submitted upstream.

## Deploy

Copy this directory to the firewall:

```sh
scp -r deploy/opnsense root@10.44.77.254:/root/opnsense-patch
```

Then, on the firewall, one command:

```sh
sh /root/opnsense-patch/apply-patches.sh
```

The script:

- runs the portal preflight (`/conf/config.xml` must be owned by `wwwonly`),
- renders each patch on a throwaway copy of the target and never patches in
  place (the base system ships the historical BSD `patch` 2.0, whose
  `--dry-run` silently "succeeds" on an already patched file),
- keeps a copy under `/root/qa-backup`,
- validates the rendered file (`php -l`, exactly one marker, no `.rej`) and
  restores the backup on any failure,
- flushes the OPNsense caches (`pluginctl -cq cache_flush`) so no restart is
  needed,
- probes the portal API with a spoofed `X-Forwarded-For` and fails unless the
  spoofed address is ignored.

Other modes:

```sh
sh /root/opnsense-patch/apply-patches.sh --status    # applied / not applied
sh /root/opnsense-patch/apply-patches.sh --dry-run   # render only, no install
sh /root/opnsense-patch/apply-patches.sh --check     # portal preflight only
sh /root/opnsense-patch/apply-patches.sh --revert    # roll back
```

## Verification

```sh
# on the firewall: spoof must be ignored
curl -s -H 'X-Forwarded-For: 192.0.2.77' \
  http://127.0.0.1:8000/api/captiveportal/access/status/
# -> "ipAddress":"127.0.0.1"   (patched)
# -> "ipAddress":"192.0.2.77, 127.0.0.1"   (not patched)
```

From a real client, log in through the portal and check that the recorded
address is the client address, not a value the browser sent.

Measured on 2026-12-29 (`10.44.77.254`): stock file md5
`e73f702d03495e407dbdd0cb07cca329`, patched md5
`2cd764e1789c01af8319bcce09b46115`. `--revert` restores a file that is byte
identical to stock.

## Rehearsing without touching the live tree

`QA_PREFIX` points the same script at a copy of the tree; that is how the flow
was rehearsed before the live run:

```sh
mkdir -p /tmp/qa-prefix/opnsense/mvc/app/controllers/OPNsense/CaptivePortal/Api
cp -a /usr/local/opnsense/mvc/app/controllers/OPNsense/CaptivePortal/Api/AccessController.php \
  /tmp/qa-prefix/opnsense/mvc/app/controllers/OPNsense/CaptivePortal/Api/
QA_PREFIX=/tmp/qa-prefix sh /root/opnsense-patch/apply-patches.sh --no-verify
QA_PREFIX=/tmp/qa-prefix sh /root/opnsense-patch/apply-patches.sh --status
QA_PREFIX=/tmp/qa-prefix sh /root/opnsense-patch/apply-patches.sh --revert
```

## Portal 500 checklist

A broken portal (`{"errorMessage":"Unexpected error"}` within milliseconds)
is not caused by this patch. The usual cause is `/conf/config.xml` no longer
being readable by the PHP user that serves the portal. OPNsense expects
`wwwonly:wheel 0640` (`/usr/local/opnsense/mvc/app/config/config.php`:
`'owner' => 'wwwonly:wheel'`), and the portal pool runs as `wwwonly`. Any
root-side rewrite that replaces the file drops that ownership and every portal
API call fails with `flock(): Argument #1 ($stream) must be of type resource,
false given` in `/var/lib/php/tmp/PHP_errors.log`.

```sh
ls -l /conf/config.xml                 # must be wwwonly:wheel, 0640
chown wwwonly:wheel /conf/config.xml
chmod 0640 /conf/config.xml
```

`apply-patches.sh` checks this before and after applying.

## Rollback

`--revert` restores the stock file and prints the backup path. The collector
keeps rejecting spoofed values after a revert (it drops comma chains), but the
portal itself will record the raw header again.
