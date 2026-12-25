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

The live query and the history reader share a pool of at most two connections. Both use a
time range and `ORDER BY time`, supported by `metrics_time_idx`. The history reader loads the
current local day and at least three hours of charts in descending 10-minute pages, with a
30,000-row limit per page. Reduce the page size for higher-rate installations. Statements
time out at 1.5 seconds, connections at 2 seconds and a 3-second client deadline resets the
pool if the network stalls. The reader retries a failed history page after a successful poll.
It revisits missed intervals when the collector drains its oldest-first queue. Older readings repair the
in-memory history only. Only a newer live observation can reach the incident evaluator.

Charts keep 540 intervals of 20 seconds, ending at the last observation. Each series preserves
its low, high and last valid value. Empty intervals stay blank. The hourly SQL view averages
all devices by register. That loses per-device scope, samples near zero crossings and gaps.
It cannot supply the dashboard's totals.

Daily kWh uses elapsed time between measured powers, including intervals clipped at local
midnight and the unfinished hour. The app integrates straight lines between valid observations
up to 15 seconds apart, allowing short staggered retries. It splits grid power at each zero
crossing before adding import and export. It never extends the last value into the future.
Longer gaps are excluded and totals are marked incomplete, including while history loads.
Closed five-minute subtotals are cached and recomputed when backfill changes a contributing
interval. The day starts at the first instant of the local date, including on clock-change days.
