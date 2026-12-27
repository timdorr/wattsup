# Register groups and overnight charging

WattsUp reads Modbus holding registers with FC03. The Go collector records integer observations. The web server uses a site profile to interpret selected readings for the dashboard. Neither component changes inverter settings.

## Add a measurement

Keep the existing `devices`, `registers`, database and buffer settings in `wattsup.json`. To record the TOU flags on device 1 every five minutes, add this top-level field. Check the address and encoding against your inverter's register map first.

```json
{
  "register_groups": [
    {
      "name": "Schedule flags",
      "interval": "5m",
      "devices": [1],
      "encoding": "uint16",
      "registers": [{ "name": "TOU flags", "address": 248 }]
    }
  ]
}
```

To add another measurement at that frequency, append a register object with its own address. For example, `{ "name": "Time 1 start", "address": 250 }` adds a separate read and leaves 249 untouched. For a different frequency or device list, add a group. Run `./wattsup --check-config` in the configuration directory, then restart the service. Validation runs offline. No rebuild is necessary.

- Each group needs a unique name, a Go duration of at least one second and at least one register. Omit `devices` to include every device. Explicit lists must contain unique, configured device IDs. Use a separate serial port for each device.
- Declare each address once across the primary list and all groups. Addresses are decimal, from 0 through 65535. The default encoding is signed `int16`. Set `uint16` to retain all flag bits as 0 through 65535. A register can override its group's encoding.
- Primary registers are still read individually in their original order. After buffering a complete sweep, the monitor starts its normal one-second wait and uses that same connection for at most one due block. Adjacent addresses in a group share a request, up to 125 words. Gaps and group boundaries always split requests.
- Blocks are due at startup. The earliest due block runs first. Intervals are minimum times between attempts, rounded up to the next available sweep. Missed periods do not accumulate. Allow enough sweeps for all configured blocks.
- A failed optional block leaves primary telemetry intact. Illegal function, address or value exceptions delay that block for at least 15 minutes. A transient error gets one retry after 10 seconds, then exponential backoff from one to 15 minutes, respecting longer configured intervals. A timeout can extend a sweep. The monitor waits for the serial operation to finish and reopens the port after transport or framing failures.

Every successful block, including unchanged values, goes through the existing memory queue, SQLite spill and PostgreSQL sync. Words in a response share one measurement time. Allow for the extra rows when sizing buffers. Use raw `metrics` by device, address and time for configuration history. The hourly average groups by address and can mix devices and versions of a setting. It cannot reconstruct a flag word or a target change.

## Sol-Ark 15K time of use

[Copy the five groups](solark-tou.json) into the existing collector configuration to sample all 25 verified addresses once per minute. The example includes all devices. Adapt it for your hardware and omit any earlier example that would duplicate an address.

| Address | Interpretation |
| --- | --- |
| 248 | Raw TOU and day-selection word. The dashboard leaves its bits uninterpreted. |
| 250–255 | Periods 1–6 start in decimal HHMM. For example, 700 means 07:00 and 2315 means 23:15. Each period ends at the next start, wrapping from 6 to 1. |
| 256–261 | Discharge power limits in watts. These do not measure the charging rate. |
| 268–273 | Battery SOC targets in percent. |
| 274–279 | Period flags. Bit 0 permits AC charging. Other bits can be set independently. |

For an overnight period in slot 6, set `battery.gridCharging` in the server's `SITE_FILE` as shown below. The example uses two inverters. List all the inverters that share the setting. The four addresses must differ from each other and from the site's ordinary measurement addresses.

```json
{
  "startHour": 22,
  "endHour": 6,
  "tou": {
    "devices": [1, 2],
    "startRegister": 255,
    "endRegister": 250,
    "targetSocRegister": 273,
    "flagsRegister": 279,
    "chargeMask": 1,
    "maxAgeSeconds": 180
  }
}
```

Keep the existing static hours. Without `tou`, they drive the original comparison with reserve and charging estimates use `maximumSoc`. With `tou`, the observed times govern the comparison, including midnight and daylight saving transitions in the site's `timeZone`. An invalid or missing observation never substitutes the static hours or maximum as confirmed settings. Restart the web service after editing the profile. Changes read from the inverters appear automatically.

The server checks the latest four words per device on startup and every ten seconds, or half the freshness limit if shorter. Allow one read-only database connection in addition to the live and history connections. The default freshness limit is 180 seconds (allowed range 10–86,400). Set it above the collection interval with room for retries. Settings cannot keep power readings, the status API or incident monitoring alive. Historical queries filter to the site's telemetry addresses before applying the page limit.

A strict majority of configured devices must supply complete fresh readings. All fresh words, including those from partially available devices, must agree on the decoded settings. For example, three of four complete devices suffice unless the fourth contradicts them. The timestamp shown is the oldest word needed by the freshest majority. The server accepts the first uncontested schedule. A change requires another complete majority observed after the first agreeing set. Replaying a query or backfilling older readings cannot confirm a change.

## Read the battery meter

The heading shows the confirmed overnight target independently of the selected history, current SOC and ETA. Hover, focus or tap for the window, permission and observation time. A disabled period retains its target. Missing, stale or conflicting settings show a status in its place. Sites without `tou` omit the target.

- **Before the window**, the dashboard projects the current discharge rate to the next start, stopping at reserve. The heading shows the projected SOC and runtime left above reserve at that time, or how early the battery would reach reserve. Net discharge still gives a projection while solar supplies part of the load. The initial grid charge estimate waits for solar generation to subside. With negligible generation and power within the deadband, the dashboard projects current SOC after at least 30 seconds of stable power and SOC.
- **Initial battery charge** in kWh is `max(0, capacityKwh × (targetSoc - projectedSoc) / 100)`. Within one percentage point of the target the tooltip reports “Near target”. This estimate assumes the grid is available, the schedule applies and current behavior continues. Household demand and conversion losses can increase utility imports even when no initial top-up is expected.
- **During the window**, Charge requires `(flags & chargeMask) !== 0`. This indicates period permission only. Global source settings and active days remain unverified. The dashboard waits for observed charging with grid import, then uses at least 30 seconds of the charging session. It divides the energy still needed by measured charging kW and flags a finish after the window closes. A confirmed target change updates the destination without clearing history.
- **Solar charging** can continue toward the physical maximum beyond the AC target. The server compares measured solar, load, grid and battery power to identify clear solar charging. Mixed sources can be ambiguous. An outage suppresses grid-dependent estimates. The server can still estimate discharge to reserve.

Ordinary estimates require `battery.capacityKwh` and 90% coverage of the selected window, capped at six hours. Power is time-weighted with a half-life of one twelfth of that window. A transition can use just the current run with the same decay and a 15-second maximum gap. All ETAs assume the measured rate continues. They do not forecast sunlight, load or taper near full.
