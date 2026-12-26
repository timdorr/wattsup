# Install and update the web service

These steps assume a systemd Linux server with the collector's existing `wattsup` database,
local PostgreSQL peer authentication and Tailscale. Inspect the current service names,
listeners and `sudo tailscale serve status` first. Choose unused ports. Keep existing proxies,
Funnel settings, database writers, alerting and the Go collector intact.

## Build a release

From `web/`, use a trusted Linux build machine matching the server architecture and libc.
Use the same supported Node 24 and pnpm 12 environment used for development. The archive
includes the Node executable, server source, compiled Waypoint output and production
dependencies. Build a new release to update the runtime. No global Node install is required.

```sh
pnpm install --frozen-lockfile
deploy/package.sh "$HOME/wattsup-web.tar.gz"
```

Transfer the archive privately into the server administrator's home directory. On the
server, extract it to a **new** root-owned directory.
Use the same release name for the remaining commands in this shell.

```sh
release=/opt/wattsup-web/releases/$(date -u +%Y%m%dT%H%M%SZ)
sudo install -d -m 755 /opt/wattsup-web/releases
sudo mkdir "$release"
sudo tar --no-same-owner -xzf "$HOME/wattsup-web.tar.gz" -C "$release"
cd "$release"
./node --version
```

## First install only

The named service account and SQL role must be unused. Review existing grants to PUBLIC and
ensure untrusted users cannot create objects in the database. The SQL grants column-level
SELECT on `public.metrics`, sets read-only transactions and caps connections and query time.
No telemetry schema migration is needed.

```sh
sudo useradd --system --user-group --no-create-home --home-dir /var/lib/wattsup-web \
  --shell /usr/sbin/nologin wattsup-web
sudo -u postgres psql -X -v ON_ERROR_STOP=1 -d wattsup < deploy/role.sql
sudo install -d -g wattsup-web -m 750 /etc/wattsup-web
sudo install -m 600 deploy/environment.example /etc/wattsup-web/environment
sudo install -m 640 -g wattsup-web /path/to/private/site.json /etc/wattsup-web/site.json
```

Prepare the private profile from [site.example.json](../site.example.json) using the
[measurement guide](measurements.md). Set the IANA time zone, device IDs, input selection,
calibration and meter groups for the actual installation. The example uses UTC.
Set [battery capacity and SOC limits](measurements.md#battery-time-estimates) for your
own system or omit `battery.capacityKwh` to disable estimates. Set or remove the optional
`battery.gridCharging` schedule to match your tariff. Check that the
[zero-watt grid outage rule](alerts.md#when-the-dashboard-says-online)
fits your installation before enabling Slack delivery.

Optionally configure the [Windy satellite map](index.md#satellite-map). Its configured
center is visible to every dashboard visitor and is sent to Windy. Use a public
regional center. If your proxy has a Content Security Policy, allow
`https://embed.windy.com` in `frame-src` while retaining your other restrictions.
The embed requires no proxy for weather data and no service credential.

Edit `/etc/wattsup-web/environment` with `sudoedit`. The value `DATABASE_URL=local` uses
the local Unix socket and peer login. For an external database supply its protected
connection URL with verified TLS and equivalent read-only grants. Set `SITE_NAME` for alert
text. Keep `DELIVERY=dry-run` during validation. Follow the
[Slack handoff](alerts.md) separately.

## Activate and check

From the release directory, activate the service. The script updates the `current` symlink,
installs the unit and restarts only this application. systemd supplies `STATE_DIRECTORY` under
`/var/lib/wattsup-web`. Keep that directory and the site profile across
releases.

```sh
sudo deploy/activate.sh
systemctl is-active wattsup-web
sudo journalctl -u wattsup-web -n 20
curl --fail --silent --output /dev/null http://127.0.0.1:3210/
```

## Route through nginx

When Tailscale Serve or Funnel forwards HTTPS to an existing local nginx server, install the
[location snippet](../deploy/nginx.conf) and include it in that server block.

```sh
sudo install -m 644 deploy/nginx.conf /etc/nginx/snippets/wattsup.conf
```

```nginx
include /etc/nginx/snippets/wattsup.conf;
```

The snippet accepts connections from the local Tailscale proxy and tailnet addresses.
With **Funnel enabled**, the dashboard, historical measurements, stream and status API
are publicly readable. There is no authentication. For private access, use Serve on a
tailnet-only port instead. Keep the Node service on loopback and configuration files
outside both the checkout and web root.

Preserve the path when proxying so Waypoint sees the same URL as the browser. The build
places scripts, styles and fonts under `/wattsup/assets/`. Proxy buffering is disabled
for live events. Test the configuration before reloading nginx.

```sh
sudo nginx -t && sudo systemctl reload nginx
curl -fsS https://monitor.example/wattsup/api/v1/status
```

Open `https://monitor.example/wattsup`. The trailing slash redirects to this URL.
Try `/wattsup?range=7d`, refresh and check that the browser receives incremental updates
on `/wattsup/events?range=7d`. One background reader builds the shared history cache
after startup. The live sampler and alerts run throughout. Check `History ready` in
the service journal for [fill progress](measurements.md#database-work-and-storage).

If removing this location, remove its include, test the configuration and reload nginx.

## Standalone routing

For a dedicated tailnet port, the same build also serves the dashboard directly at `/`.

```sh
sudo tailscale serve --bg --https=9443 http://127.0.0.1:3210
sudo tailscale serve status
```

Confirm that the new port is tailnet-only, other routes are unchanged and Node listens on
loopback. The standalone stream is `/events` and the [API](api.md) is `/api/v1/status`.

## Upgrade and rollback

Record `readlink -f /opt/wattsup-web/current`. Build and extract a new directory, then run
the activation and checks again. Retain the prior release and a private backup of the site
profile. When upgrading from the previous grid inference rule, remove the obsolete
top-level `exchange` object from the site JSON. The schema rejects unknown keys.
The minimum `LOSS_MS` is now 10000, including for older configurations that set
a shorter window. Restore the previous profile before reactivating the older
release. Rolling back uses the same script.

```sh
sudo /opt/wattsup-web/releases/PREVIOUS/deploy/activate.sh
systemctl is-active wattsup-web
```

If removing the service, remove the nginx include first. Disable the standalone port only if you added it.
Preserve state for recovery.

```sh
sudo tailscale serve --https=9443 off
sudo systemctl disable --now wattsup-web
```
