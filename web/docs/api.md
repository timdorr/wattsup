# Read-only status

A widget or integration can read the latest snapshot with a plain GET. No credentials or
browser session are required. The endpoint never polls the database. Anyone who can reach the
service can read the measurements. All responses carry `Cache-Control: no-store`.

## Request

Use the shared nginx location or the standalone service.

```sh
curl --fail --silent --show-error https://monitor.example/wattsup/api/v1/status
curl --fail --silent --show-error https://monitor.example:9443/api/v1/status
```

## Response

A complete synthetic reading looks like this.

```json
{
  "measured_at": "2026-01-15T17:30:00.000Z",
  "status": "live",
  "solar_w": 18400,
  "home_w": 6200,
  "battery_w": 10000,
  "battery_direction": "charging",
  "battery_soc_pct": 78,
  "grid_w": 2200,
  "grid_direction": "exporting",
  "grid_state": "up",
  "grid_outage_since": null
}
```

- `measured_at` is the latest contributing measurement in UTC. `live` means all applicable
  readings are fresh. `partial` means some are missing. Missing fields and their directions
  are null. A confirmed outage can be live with no applicable grid exchange.
- Power is a nonnegative integer magnitude in watts. `battery_direction` is `charging`,
  `discharging` or `idle`. `grid_direction` is `importing`, `exporting` or `idle`. Zero
  power is a reading. Battery charge is a percentage.
- `grid_state` is `up`, `down` or `unknown`. WattsUp
  [infers outages from grid power](alerts.md#when-the-dashboard-says-online).
  Brief zero readings can appear as idle while the grid is up. Ten seconds of
  continuous zero readings confirm an outage by default. While down, grid power
  and direction are null. `grid_outage_since` gives the first zero's UTC time
  and survives unknown intervals until nonzero flow confirms restoration.

A stale reading during a previously confirmed outage retains both timestamps.

```json
{
  "measured_at": "2026-01-15T17:45:00.000Z",
  "status": "stale",
  "solar_w": null,
  "home_w": null,
  "battery_w": null,
  "battery_direction": null,
  "battery_soc_pct": null,
  "grid_w": null,
  "grid_direction": null,
  "grid_state": "unknown",
  "grid_outage_since": "2026-01-15T17:36:00.000Z"
}
```

| HTTP | Meaning                                                          |
| ---- | ---------------------------------------------------------------- |
| 200  | Live, partial or stale snapshot                                  |
| 405  | Only GET is allowed                                              |
| 503  | `{"error":"No measurement yet"}` until the first usable snapshot |
