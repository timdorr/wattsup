# WattsUp dashboard

Open `/` on the standalone service or `/wattsup` on the nginx host. The same dashboard
fits a 16:9 TV, adjusts chart heights on desktop and stacks full-width charts below the
readings on a phone. The header shows the site's measurement time. An amber warning
indicates old data or a disconnected browser. Grid availability can be unknown even with
a fresh flow reading.

## Choose a range

**Last hour** is the default. Use the selector above the charts to change the solar,
home, battery, grid and state-of-charge history together. The time axis follows the
latest measurement and shows dates and local midnight boundaries on longer windows.
Current readings, active incidents and today's energy remain independent of the selection.

Use `?range=1h`, `3h`, `6h`, `12h`, `24h`, `2d`, `7d`, `14d` or `30d`. For example, bookmark
`/wattsup?range=7d` on the TV while browsing `/wattsup?range=12h` on your phone.
Refresh, Back and Forward restore the URL's range. Missing, repeated or invalid values
select the last hour. See [bucket widths and data coverage](measurements.md#rolling-chart-windows).

The large numbers use [configurable colors](colors.md) for magnitude and direction.
Icons, headings and chart lines keep their category colors.

## Try the demo

Use Node 24.13 or later and pnpm 12. From `web/` run the following commands.

```sh
pnpm install --frozen-lockfile
pnpm demo
```

Open the printed Vite URL with one of the paths below. Each scene has a fixed clock, synthetic
measurements and a **Demo** label. It needs no database or credentials. The demo never starts
the live sampler or a notifier. Missing configuration in live mode fails startup.

| Scene        | Path                 | 720p                                    | 1080p                                   |
| ------------ | -------------------- | --------------------------------------- | --------------------------------------- |
| Generation   | `/`                  | [Preview](screenshots/normal-1280.png)  | [Preview](screenshots/normal-1920.png)  |
| Cloud cover  | `/?scenario=dip`     | [Preview](screenshots/dip-1280.png)     | [Preview](screenshots/dip-1920.png)     |
| Grid outage  | `/?scenario=outage`  | [Preview](screenshots/outage-1280.png)  | [Preview](screenshots/outage-1920.png)  |
| Missing data | `/?scenario=failure` | [Preview](screenshots/failure-1280.png) | [Preview](screenshots/failure-1920.png) |

See the [phone layout](screenshots/normal-390-1h.png), [landscape layout](screenshots/dip-844-2d.png)
and [week view](screenshots/normal-1440-7d.png). The demo also accepts a range, for example
`/?scenario=outage&range=24h`.

## How it works

The existing Go collector reads the inverters and queues measurements in SQLite before copying
them to PostgreSQL. It runs and builds independently. Nothing in this directory needs to be
installed on the collector.

1. [The Node entry](../start.server.ts) starts one sampler alongside
   [Waypoint's Node server](https://github.com/reduxjs/redux-waypoint/blob/main/docs/guides/deploying-to-node.md).
   A one-second timer ages the last reading even if a query is still pending. Live polls never
   overlap. A second connection handles bounded history requests.
2. [Site measurements](measurements.md) are aligned and normalized before they enter the
   history and daily integrator. Late rows can repair those results. Only fresh observations
   newer than the last accepted timestamp reach [incident detection and delivery](alerts.md).
   No browser needs to be open.
3. The [dashboard loader](../routes/dashboard.tsx) reads the selected range from the URL
   and returns the initial typed snapshot. Waypoint's store
   receives same-origin `GET /events?range=1h` messages for the chosen range. A connection starts with the complete
   window. Each tick sends current values and only changed chart buckets, including repairs.
   The service limits clients and drops slow streams after three queued frames.
4. The browser discards duplicates, recalculates age from elapsed wall time, and reconnects
   after a silent stream, page restore, visibility change or network recovery. A browser can
   lose its connection without changing server incident state.
5. Waypoint request middleware serves the [read-only status endpoint](api.md) from the
   same in-memory snapshot. Anyone who can reach the service can view the readings.
   Under nginx, the dashboard, stream and API all share the `/wattsup` prefix.

## Development

For live development, export `SITE_FILE`, `DATABASE_URL` and `STATE_DIRECTORY` in your shell.
Use a separate local state directory, a read-only database account and `DELIVERY=dry-run`.
Keep these files outside the checkout and serve Vite only on loopback. See the
[deployment guide](deployment.md) for configuration, upgrades and rollback.

```sh
pnpm dev
```

After changing route modules, run `pnpm typegen` and commit the updated `waypoint.d.ts`.
Run the checks from `web/`. Playwright launches the production build on loopback and writes
the demo images under `test-results/`. Review the screenshots before refreshing the
copies in this guide. Never substitute production screenshots.

```sh
pnpm lint
pnpm format:check
pnpm typecheck
pnpm test
pnpm build
pnpm exec playwright install chromium
pnpm test:browser
```

To try the production build locally, run `WATTSUP_DEMO=1 pnpm start` and open
`http://127.0.0.1:3210/`. Without that flag, `pnpm start` requires live configuration.
