# WattsUp TV

Open `/tv` in a private browser session on the monitoring network. A small screen gets a
two-column preview. On the TV, the four readings and three hours of history fit a 16:9 display.
The header shows the site's measurement time. An amber warning indicates old data or a
disconnected browser. Grid availability can be unknown even with a fresh power reading.

## Try the demo

Use Node 24.13 or later and pnpm 12. From `web/` run the following commands.

```sh
pnpm install --frozen-lockfile
pnpm demo
```

Open the printed Vite URL with one of the paths below. Each scene has a fixed clock, synthetic
measurements and a **Demo** label. It needs no database or credentials. The demo never starts
the live sampler or a notifier. Missing configuration in live mode fails startup.

| Scene        | Path                   | 720p                                    | 1080p                                   |
| ------------ | ---------------------- | --------------------------------------- | --------------------------------------- |
| Generation   | `/tv`                  | [Preview](screenshots/normal-1280.png)  | [Preview](screenshots/normal-1920.png)  |
| Cloud cover  | `/tv?scenario=dip`     | [Preview](screenshots/dip-1280.png)     | [Preview](screenshots/dip-1920.png)     |
| Grid outage  | `/tv?scenario=outage`  | [Preview](screenshots/outage-1280.png)  | [Preview](screenshots/outage-1920.png)  |
| Missing data | `/tv?scenario=failure` | [Preview](screenshots/failure-1280.png) | [Preview](screenshots/failure-1920.png) |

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
3. The [TV loader](../routes/tv.tsx) returns the initial typed snapshot. Waypoint's store
   receives subsequent same-origin `GET /events` messages. A connection starts with the complete
   window. Each tick sends current values and the changed suffix of the chart, including repairs.
   The service limits clients and drops slow streams after three queued frames.
4. The browser discards duplicates, recalculates age from elapsed wall time, and reconnects
   after a silent stream, page restore, visibility change or network recovery. A browser can
   lose its connection without changing server incident state.
5. Waypoint request middleware serves the [authenticated status endpoint](api.md) from the
   same in-memory snapshot. The TV and stream rely on private network access. Anyone with
   access to those routes can see readings. Keep the entire service private.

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
the eight demo images under `test-results/`. Review the screenshots before refreshing the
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
`http://127.0.0.1:3210/tv`. Without that flag, `pnpm start` requires live configuration.
