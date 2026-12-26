# WattsUp dashboard

Open `/` on the standalone service or `/wattsup` on the nginx host. The same dashboard
fits a 16:9 TV and adapts to desktop and phone screens. Four live readings sit above
the charts. With the [Windy map](#satellite-map) enabled, the three plots share the
same time axis on the left. The map, daily energy totals and measurement clock occupy
the right column. On phones, the clock moves to the top and the charts stack above
the map and totals.

The clock shows site-local measurement time while live. During an interruption, it
shows the current site time and the amber banner gives the age of the last reading.
Grid shows Online during import, export and brief transitions through zero.
After ten seconds of continuous 0 W readings, a coral banner marks the inferred
outage. Read the [grid detection rule and limitations](alerts.md#when-the-dashboard-says-online).

## Satellite map

To opt in, add this top-level property to the private site JSON and restart the web
service. This example shows the Lisbon region.

```json
{
  "weather": { "latitude": 38.7, "longitude": -9.1, "zoom": 9 }
}
```

**Anyone who can view the dashboard can see the exact configured coordinates.**
Funnel makes them public. The browser also sends them to Windy in the iframe URL.
Use a regional center, such as a nearby city, instead of a home address or precise
device location. Reducing zoom alone does not hide coordinates.

Latitude accepts −90 to 90 and longitude −180 to 180. Zoom is an integer from 1 to 11
and defaults to 9. Omit `weather` to make no requests to Windy and put the battery
graph above Today in the desktop sidebar.

The map uses Windy's satellite overlay and native controls. On a touchscreen phone,
swipe to scroll past the map or tap to interact. Scroll outside it or touch elsewhere
to return to page scrolling. Live readings, changes of range and reconnects preserve
the same map. Windy controls imagery updates independently of WattsUp.

If the browser reports that embedding is blocked, a link opens the map separately.
Some cross-origin failures can only be displayed by the browser inside the frame.
Map availability never affects readings or alerts.

## Choose a range

**Last hour** is the default. Use the selector above the charts to change the solar,
home, battery, grid and state-of-charge history together. The time axis follows the
latest measurement and shows dates and local midnight boundaries on longer windows.
Current readings, active incidents and today's energy remain independent of the selection.

Use `?range=5m`, `15m`, `30m`, `1h`, `3h`, `6h`, `12h`, `24h`, `2d`, `7d`, `14d` or `30d`.
For example, bookmark `/wattsup?range=7d` on the TV while browsing
`/wattsup?range=5m` on your phone.
Refresh, Back and Forward restore the URL's range. Missing, repeated or invalid values
select the last hour. See [bucket widths and data coverage](measurements.md#rolling-chart-windows).

The large readings show kW to one decimal place. Below each one, the direction
and whole watts give the detail, for example **Generating · 19,023 W** under
**19.0 kW**. Both figures keep their last measured value until the next valid
reading, including a real zero.

After 15 seconds without a new value, the affected numbers dim and an amber clock
appears beside each affected heading. **Data delayed** names the missing channels.
If all four stop updating, the banner shows the last reading time and its age.
**Connection interrupted** indicates the browser lost its stream. Each number
returns to its usual color when its own measurements resume.

The [colors](colors.md) reflect magnitude and direction. Icons and headings keep
their category colors. The battery trace changes color with signed watts. Read
discharge above zero and charging below it. The lavender line shows grid exchange.

## Read the battery estimate

When [battery capacity is configured](measurements.md#battery-time-estimates),
**Battery level** includes the time to the charge limit or reserve. Hover, focus or
tap the estimate for weighted power, remaining energy and time. The estimate
weights recent battery power more heavily so it follows changes in household
loads and solar production. Inspecting a past point leaves the estimate anchored
to the current battery percentage.

Choose **Last 5 minutes** for the quickest response to a load change, or 15 or
30 minutes for a steadier projection. In the default **Last hour** view the
latest five minutes carry about half the weight when readings are continuous.
Longer views react more gradually. The [forecast window](measurements.md#how-the-estimate-works)
stops at six hours while the charts show the full selection.

With a [grid charging window](measurements.md#grid-charging-window), the estimate
also shows the projected battery percentage and runtime above reserve when the
window opens. For example, `7:09 to 20% · 42% at 11p (3:09 left)` means that at
11 PM the battery should still have 42% charge, enough for another 3 hours and
9 minutes before reaching 20% at the same discharge rate.

A green check means the battery should reach the window. A coral warning such as
`20% at 11p (1:43 short)` means the battery could reach reserve 1 hour and 43
minutes early. The forecast assumes it then stays at reserve. The comparison
only appears while discharging outside the charging window with a usable estimate.

## Inspect a chart

Hover, tap or drag horizontally on either power plot or the charge trend. The cursor
marks the same instant on all three plots while current readings keep updating.
Tap outside a chart to clear the selection. With keyboard focus on a plot use the arrow
keys to move, Home or End to jump to an endpoint and Escape to dismiss.

On views up to three hours, pausing briefly snaps to the nearest normalized
observation within 2.5 seconds. If a measurement is missing, **≈** marks an estimate
from the line at the cursor. Lines connect across gaps in an individual signal
throughout the selected range, leaving longer site-wide interruptions blank.
The battery trend smooths whole-percentage steps. Its dot tracks the curve while
the tooltip keeps the measured percentage. A dash means there is no line to sample.

When moving quickly or browsing longer windows, the tooltip identifies the bucket and shows the
last available value for each series. Those values can come from different measurements
within that interval. The [curves and sparklines](measurements.md#chart-presentation)
are for display only.

## Screenshots

These captures use synthetic readings and a regional map centered on Lisbon.
[See the layout without weather](screenshots/without-weather-1280.png).

| View                | Desktop or TV                                     | Phone                                             |
| ------------------- | ------------------------------------------------- | ------------------------------------------------- |
| Short windows       | [Last 5 minutes](screenshots/evening-1280-5m.png) | [Last 15 minutes](screenshots/mixed-390-15m.png)  |
| Last hour           | [Generation](screenshots/normal-1920.png)         | [Daily sparklines](screenshots/normal-390-1h.png) |
| Average discharge   | [Three-hour estimate](screenshots/mixed-1280.png) | [Mixed flow](screenshots/battery-mixed-390.png)   |
| Past the cutoff     | [TV](screenshots/evening-1280.png)                | [Phone](screenshots/evening-390.png)              |
| Short of the cutoff | [TV](screenshots/shortfall-1280.png)              | [Phone](screenshots/shortfall-390.png)            |
| Holding steady      | [TV](screenshots/holding-1280.png)                | [Phone](screenshots/battery-holding-390.png)      |
| Fully charged       | [TV](screenshots/full-1280.png)                   | [Phone](screenshots/battery-full-390.png)         |
| At reserve          | [TV](screenshots/reserve-1280.png)                | [Phone](screenshots/battery-reserve-390.png)      |
| Chart inspection    | [Pointer](screenshots/inspection-1440.png)        | [Touch](screenshots/inspection-390.png)           |
| Grid outage         | [Last hour](screenshots/outage-1920.png)          | [Last 24 hours](screenshots/outage-430-24h.png)   |
| Data delayed        | [Solar and grid](screenshots/partial-1280.png)    | [Phone](screenshots/partial-390.png)              |
| Data unavailable    | [Last hour](screenshots/failure-1920.png)         | [Last 30 days](screenshots/failure-360-30d.png)   |
| Solar dip           | [Last 12 hours](screenshots/dip-1024-12h.png)     | [Landscape](screenshots/dip-844-2d.png)           |

Compare [partial coverage](screenshots/partial-history.png) with
[a site-wide interruption](screenshots/interrupted-history.png). Both examples use
whole-percentage battery readings.

See the [estimate details](screenshots/estimate-details-1280.png). Compare [heavy charging](screenshots/charge-1920.png) with
[heavy discharge](screenshots/discharge-1920.png).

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
   and returns the initial typed snapshot. Waypoint's store receives same-origin events
   for that range. A connection starts with the complete window. Each tick sends current
   values and changed chart and daily buckets, including repairs.
   The service limits clients and drops slow streams after three queued frames.
4. The browser discards duplicates, recalculates age from elapsed wall time, and reconnects
   after a silent stream, page restore, visibility change or network recovery. A browser can
   lose its connection without changing server incident state.
5. Waypoint request middleware serves the [read-only status endpoint](api.md) from the
   same in-memory snapshot. Anyone who can reach the service can view the readings.
   Under nginx, the dashboard, stream and API all share the `/wattsup` prefix.

## Development

Use Node 24.13 or later and pnpm 12. From `web/`, export `SITE_FILE`, `DATABASE_URL` and `STATE_DIRECTORY` in your shell.
Use a separate local state directory, a read-only database account and `DELIVERY=dry-run`.
Keep these files outside the checkout and serve Vite only on loopback. See the
[deployment guide](deployment.md) for configuration, upgrades and rollback.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

After changing route modules, run `pnpm typegen` and commit the updated `waypoint.d.ts`.
The tests need no installation credentials. Playwright starts the built application on
loopback with an isolated provider from [the test suite](../tests/browser.ts). The tests
intercept the Windy embed and use a static placeholder. For visual review with the actual
embed, use synthetic readings and a generic location. Never publish live site captures.

```sh
pnpm lint
pnpm format:check
pnpm typecheck
pnpm test
pnpm build
pnpm exec playwright install chromium
pnpm test:browser
```

Run `pnpm start` after building to serve `http://127.0.0.1:3210/`. Both startup commands
require the same configuration. Missing settings fail startup. Database outages activate
the normal stale data and recovery behavior.
