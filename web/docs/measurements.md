# Reading a site

Copy [site.example.json](../site.example.json) to a private path outside the repository. Set
`SITE_FILE` to that path and `timeZone` to the site's IANA time zone. Restart the web service
after editing the file. Keep the collector configuration separate. The web service only reads
`public.metrics` and never opens a Modbus connection.

## Mapping and calibration

The example models four parallel units with a common battery percentage. Check the collector's
device IDs, configured inputs, wiring and meter scope before adapting it. Verify each channel
against a known display or meter during ordinary operation. Units and signs vary by installation.

| Reading         | Example register | Conversion and scope                                                                    |
| --------------- | ---------------- | --------------------------------------------------------------------------------------- |
| Solar           | 186, 187, 188    | Sum watts from each enabled device and PV input pair.                                   |
| Home            | 178              | Multiply each distinct load share by 10 W per raw unit and sum.                         |
| Battery         | 190              | Sum signed watts across distinct inverters. Positive means discharging.                 |
| Grid            | 169              | Multiply each distinct exchange by 10 W per raw unit and sum. Positive means importing. |
| State of charge | 184              | Use the newest valid percentage from each bank, weighted by usable capacity.            |

- Each inner array in `meters` identifies the reporters for **one** meter. Use `[[1], [2]]`
  for two contributions, or `[[1, 2]]` if both report a shared meter. Similar load readings
  alone do not establish that a meter is shared. Parallel inverters can split load almost evenly.
- List PV inputs explicitly. A measured zero counts. Remove a register from the profile only
  after confirming the input is unused. Do not infer wiring from a string of zeroes.
- `wattsPerUnit` is signed. For example, use `-1` for a battery reporting positive charging
  watts. Apply site calibration exactly once, in [measurements.ts](../server/measurements.ts).
  The example's two factors of ten come from calibration and are not general hardware defaults.
- Put all copies of one battery percentage in the same `banks[].devices` list. For independent
  banks specify `usableKwh` on **each** bank. The app refuses to assume equal capacities.
  Battery power and bank percentage can have different scopes.

To check scope, compare `solar + battery + grid` with `home` over several steady windows.
Allow for conversion losses, standby power and sampling skew. During dark, grid-powered charging,
expect positive grid power, negative battery power and increasing state of charge. Compare the
sum of the load shares with a single load reading under both light and heavy loads. In testing,
the sum tracked the energy balance while one copy substantially understated load. Independent
PV and battery channels diverged even when the percentages agreed within one point. This supports
one logical percentage signal. Physical bank wiring still needs separate confirmation.

Register 169 measures signed exchange. The [outage rule](alerts.md#when-the-dashboard-says-online)
checks each fresh, complete site total for exactly zero watts before formatting or
rounding. It depends on a small continuous flow while connected. No additional
registers or collector changes are needed.

## Sampling and history

The collector timestamps each register separately. In a representative installation a sweep
took about 310 ms and successive sweeps were typically 1.36 seconds apart. Each second the app
reads the last 12 seconds plus 2.5 seconds of overlap. It aligns inputs within 2.5 seconds of
the newest observation in each second and retains the actual latest contributing timestamp.
A missing required contribution makes only that total null. A usable frame needs a complete
site reading and some valid power input. For example, a shared battery percentage can remain
usable when one inverter falls behind and the sums are unknown.

The four dashboard power readings age independently. The live query saves the most
recent valid total for each channel, including a real zero. It uses the latest
contributing measurement time for that channel. A new reading on a different
channel cannot refresh it. The last measured kW, whole watts and direction stay
visible across range changes, missing sweeps and stream interruptions. After
15 seconds, the dashboard flags that channel as delayed. The warning uses
measurement age even when updates stop arriving.

After a restart, the normal history load can restore missing display values from
timestamped readings without another database query. An open tab keeps any newer
values it already has. N/A means there is no known measurement to show. A confirmed
grid outage takes priority over retained exchange. Old watts never establish
grid availability.

This display hold does not fill historical samples or feed the API, predictions or
incident evaluator. The API retains its separate coherent-frame behavior. When all
four power totals disappear together, it can keep a complete reading with its
original timestamp until the site freshness limit (eight seconds by default).
Independent fresh totals still take precedence over older ones.

## Rolling chart windows

Every chart uses the same time range. A window is an elapsed duration ending at the most
recent observation. Selecting 24 hours spans 24 elapsed hours even on a clock-change day.
The axis uses the site's local time. The daily summary always starts at local midnight.

| Range          | Width      | Points per trace |
| -------------- | ---------- | ---------------: |
| `5m`           | 1 second   |              300 |
| `15m`          | 2 seconds  |              450 |
| `30m`          | 3 seconds  |              600 |
| `1h` (default) | 5 seconds  |              720 |
| `3h`           | 20 seconds |              540 |
| `6h`           | 30 seconds |              720 |
| `12h`          | 1 minute   |              720 |
| `24h`          | 2 minutes  |              720 |
| `2d`           | 5 minutes  |              576 |
| `7d`           | 15 minutes |              672 |
| `14d`          | 30 minutes |              672 |
| `30d`          | 1 hour     |              720 |

Each interval keeps the last valid value, minimum and maximum **of aligned site totals**.
Combining the peak of each inverter separately would invent a peak if those peaks occurred
at different times. An empty interval is a gap. Zoom in to see interruptions shorter than a
bucket. The hourly SQL view averages all devices by register. That discards meter scope,
extrema, coverage and flow reversals, so these charts and daily totals use `metrics` directly.

### Database work and storage

The live sampler and background history reader each use one read-only connection with
independent timeouts. The history reader works newest-first in 10-minute pages with an
overlap for alignment, a 30,000-row cap and a 10 ms pause between queries. Reduce the
page size for higher-rate installations. Statements time out at 1.5 seconds, connections
at 2 seconds and a 3-second client deadline resets a stalled connection. A failed page
is retried after a successful live poll. A recovered feed takes priority over older pages
so buffered Pi readings can fill gaps. Historical data never reaches the incident evaluator.

TimescaleDB can prune chunks by time, use `metrics_time_idx` for recent readings and
filter compressed batches on older chunks. No changes to the telemetry database are
required. The history reader builds all ranges once for the service. Changing ranges
and opening more dashboards only read that shared history. A cold start may take several
minutes to populate the longest windows. Check the journal for `History ready` messages
with cumulative milliseconds from the start of the first successful fill.

The service keeps aligned seconds for the most recent 26 to 27 hours to cover long civil
days and midnight crossings. Older hours are compacted into five-minute intervals shared
by the multi-day charts. Only these compacted intervals are persisted under
`STATE_DIRECTORY/history`. The service discards expired hours and ignores cache files
from other databases or meter configurations. Display colors do not invalidate readings.
The cache contains private telemetry. To rebuild after a manual correction to old data,
stop the web service, move just its `history` directory aside, then restart. Preserve
`incidents.json`.

## Battery time estimates

To enable the estimate, set `capacityKwh` in the existing `battery` meter configuration.
Use the combined capacity over **0% to 100%** of all independent stacks, counted once.
Leave it out to hide the feature. Keep the meter's register, sign, scale and groups.
For example, a 40 kWh installation with a 10% reserve and a 90% charge limit could use
the following battery section.

```json
{
  "battery": {
    "register": 190,
    "wattsPerUnit": 1,
    "meters": [[1], [2]],
    "capacityKwh": 40,
    "minimumSoc": 10,
    "maximumSoc": 90,
    "deadbandW": 100,
    "gridCharging": { "startHour": 23, "endHour": 7 }
  }
}
```

| Field         | Meaning                                                | Default |
| ------------- | ------------------------------------------------------ | ------- |
| `capacityKwh` | Full nominal system capacity in kWh, greater than zero | Omitted |
| `minimumSoc`  | Discharge target in percent                            | 20      |
| `maximumSoc`  | Charge target in percent                               | 100     |
| `deadbandW`   | Magnitudes at or below this many watts count as steady | 100     |

Both limits must be between 0 and 100, with the minimum strictly below the maximum.
The 100 W deadband avoids long projections from small residual flows. Set it to zero
to treat only exact zero as steady. These settings affect the display only. They never
change the battery controller, inverter or alert thresholds.

The optional `soc.banks[].usableKwh` values only weight separate percentage signals.
The application never infers total capacity from those weights. For example, 153.6 kWh
at 100% with a 20% reserve leaves 122.88 kWh above reserve. Entering that smaller
number as `capacityKwh` would subtract the reserve twice.

### How the estimate works

The projection uses the selected rolling window through six hours. Longer charts
still use the last six hours for the estimate. Recent readings get exponentially
more weight. Each half-life is one twelfth of the forecast window, so a reading
one half-life old has half the weight of a current reading of the same duration.

| Selected range    | Half-life            |
| ----------------- | -------------------- |
| 5 minutes         | 25 seconds           |
| 15 minutes        | 1 minute 15 seconds  |
| 30 minutes        | 2 minutes 30 seconds |
| Last hour         | 5 minutes            |
| 3 hours           | 15 minutes           |
| 6 hours or longer | 30 minutes           |

For example, if discharge rises from 2 kW to 10 kW and stays there for five
minutes, the one-hour estimate uses about 6 kW. The five-minute estimate
already uses 10 kW. The dashboard continues to show actual power at the top.

The window ends at the latest observation. The server models power as a straight
line between consecutive measured endpoints. It integrates signed power against
`2 ^ (−age / half-life)` and divides by the integrated weight over covered time.
The weights use elapsed time so bursts of samples carry no extra influence.
Positive power discharges the battery, negative power charges it and idle time
contributes zero watts. Opposing flows cancel before the direction is chosen.
Gaps over 15 seconds contribute neither power nor weight.

The 90% coverage check still uses actual elapsed time. The estimate stays
hidden if coverage is insufficient, SOC is stale, or the relevant window is
loading or being repaired. Loading earlier chart history does not delay a
ready estimate. Energy totals still use unweighted trapezoidal integration.

For charging, the energy to the target is `capacityKwh × (maximumSoc − currentSoc) / 100`.
For discharge, the energy above reserve is `capacityKwh × (currentSoc − minimumSoc) / 100`.
Dividing by the magnitude of the signed average in kW gives hours remaining. Only the
display rounds the result. At a limit, the dashboard shows **Fully charged** or **At reserve**
until the net flow moves away from that limit. Inside the deadband it shows **Holding steady**.

The estimate assumes the observed average continues. Conversion losses, charge taper,
degradation and changing loads can all change the outcome. Small imbalances across many
charge and discharge cycles can dominate a long-window average. A long-range projection
can point in the opposite direction from current power or the observed change in SOC.
The calculation uses no efficiency correction and never fits a rate to rounded SOC values.

### Grid charging window

The optional `battery.gridCharging` setting describes the hours when grid charging is
permitted. Use two different whole hours from 0 through 23 in the site's time zone.
The example above starts at 11 PM and ends at 7 AM the next day. Omit the setting to hide
the comparison. This setting never schedules charging or changes inverter behavior.

The server compares the predicted time of reaching reserve with the next local start,
accounting for clock changes. It adds the unrounded remaining duration to the SOC
measurement time and subtracts the scheduled start time. A positive difference gives
the projected runtime above reserve at that point, assuming the same average
discharge continues without charging. A negative difference tells how early the
battery would reach reserve. Reaching reserve exactly at the start counts as making
the cutoff with zero time to spare.

The projected percentage includes the configured reserve. With constant discharge,
the fraction of runtime left is also the fraction of usable charge left. The
dashboard adds that share of the charge above reserve to the reserve percentage.
If runtime runs out before the window opens, the projection stops at the reserve
and still reports the shortfall. Only the displayed percentage is rounded.

For the example schedule, this comparison runs from 7 AM until 11 PM. Both the current
battery reading and the average must indicate discharge. Charging from any source, idle
flow, stale data and an active charging window hide the comparison. The estimate says
nothing about whether utility power will be available or charging will actually start.

### Reusing history

All six forecast windows fit in recent memory. For each active window, completed
five-minute blocks keep the weighted mean and total weight at the block end,
signed energy, elapsed coverage and endpoint readings. When the window moves,
the block's weight decays while its mean stays fixed. Joining adjacent blocks
adds the interval between endpoints once, subject to the same gap limit.
The server clips both partial blocks using the original readings. Viewers share
results for the same window. Backfill invalidates all affected block weights.
Range changes require no additional database queries.

Version 4 of the disposable archive stores charts only. The service can still read chart
data from version 3 files and ignores their old energy summaries. Changes to capacity,
SOC limits, deadband or charging hours leave the chart cache intact.

## Daily energy

Daily kWh uses elapsed time between measured powers, including intervals clipped at local
midnight and the unfinished hour. The app integrates straight lines between valid observations
up to 15 seconds apart, allowing short staggered retries. It splits grid power at each zero
crossing before adding import and export. It never extends the last value into the future.
Longer gaps are excluded and tracked internally as missing coverage, including during
history loading. A day in progress has no missing coverage merely because time remains.
Closed five-minute subtotals are cached and recomputed when backfill changes a contributing
interval. The day starts at the first instant of the local date, including on clock-change days.

## Chart presentation

The daily rows plot mean watts in five-minute intervals from local midnight to the latest
reading. Import and export are separated before averaging and share a scale. Real zeroes
count in the mean. Missing intervals break the path. There are up to 300 points per row
on a 25-hour day. The sampler reuses each daily subtotal's readings and sends changed
points over the same stream. A new local day replaces the previous set.

All three history charts use the same site coverage. If any measurement is available,
even zero watts or only battery percentage, a missing series connects its nearest
valid points across the selected window. The interval can span nearly the full
30 days. A long interpolated segment describes a trend between known endpoints.
There is no way to recover unobserved variation inside it.

When every measurement is missing, the optional top-level `chartGapMs` controls
how much collection jitter to bridge. It accepts integer milliseconds from 1 to
60000, defaults to 15000 and is capped at two bucket widths. Longer site-wide
interruptions break all five lines and their fills. No curve extends past its
first or last observation.

Power lines use monotone cubic interpolation through the measured representatives.
Faint marks show bucket extremes without assuming their order. The battery level
trend uses the midpoint of each run of identical percentages to soften the meter's
one-point steps. Smoothing extends at most five minutes into each plateau, leaving
long holds flat and keeping the first and last percentages exact. The chart omits
vertical range marks for one-point steps but retains larger swings.

The inspection dot follows the battery trend while the tooltip gives the actual
measured percentage when available. Missing values on a curve are marked **≈**.
These display choices leave stored measurements, current readings, energy,
battery time predictions, the API and incidents unchanged.

For short windows, the client waits 150 ms after movement before calling
`GET /observation?range=1h&at=<unix-ms>` under the app prefix. Only `5m`, `15m`, `30m`,
`1h` and `3h` are accepted. The server searches at most six in-memory seconds for the nearest normalized
frame. There is no SQL query. Missing observations return JSON null. The browser cancels
superseded requests, caches at most 32 results and rechecks incomplete observations
after ten seconds. Longer windows use labeled bucket data directly.
