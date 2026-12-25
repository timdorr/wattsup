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

None of these registers measures utility presence. The live adapter supplies unknown utility
status and no verified backup flag, even at zero grid exchange. A grid-loss detector requires
a separately validated read-only signal. Adding an unverified register to the collector can lose
an entire device sweep on a single failed read.

## Sampling and history

The collector timestamps each register separately. In a representative installation a sweep
took about 310 ms and successive sweeps were typically 1.36 seconds apart. Each second the app
reads the last 12 seconds plus 2.5 seconds of overlap. It aligns inputs within 2.5 seconds of
the newest observation in each second and retains the actual latest contributing timestamp.
A missing required contribution makes only that total null. A usable frame needs a complete
site reading and some valid power input. For example, a shared battery percentage can remain
usable when one inverter falls behind and the sums are unknown.

If all four power totals drop out briefly, the display and API can retain a coherent complete
reading until the 8-second freshness limit. It keeps its original measurement time. Independent
fresh totals still take precedence over older ones. The incident evaluator sees the underlying
observations, never repeated copies of the retained reading.

## Rolling chart windows

Every chart uses the same time range. A window is an elapsed duration ending at the most
recent observation. Selecting 24 hours spans 24 elapsed hours even on a clock-change day.
The axis uses the site's local time. The daily summary always starts at local midnight.

| Range          | Width      | Points per trace |
| -------------- | ---------- | ---------------: |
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

## Daily energy

Daily kWh uses elapsed time between measured powers, including intervals clipped at local
midnight and the unfinished hour. The app integrates straight lines between valid observations
up to 15 seconds apart, allowing short staggered retries. It splits grid power at each zero
crossing before adding import and export. It never extends the last value into the future.
Longer gaps are excluded and totals are marked incomplete, including while history loads.
Closed five-minute subtotals are cached and recomputed when backfill changes a contributing
interval. The day starts at the first instant of the local date, including on clock-change days.
