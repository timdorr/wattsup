# Read-only status

A widget or integration can read `GET /api/v1/status` with a per-client bearer credential over
private HTTPS. The endpoint never polls the database. No TV session is required. Credentials
belong in a secret store, outside URLs, logs, dashboard code and version control.

## Request

Replace the hostname and supply the token at the hidden prompt. This Bash example pipes the
header to curl to keep the value out of command history and process arguments. Leave shell
tracing disabled and do not use verbose HTTP logging.

```bash
read -rs -p 'Client token: ' token
printf 'Authorization: Bearer %s\n' "$token" |
  curl --fail --silent --show-error --header @- https://monitor.example:9443/api/v1/status
unset token
```

The header format is `Authorization: Bearer <client-token>`. Never send these credentials to
`/tv` or `/events`. All status responses carry `Cache-Control: no-store`.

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
- `grid_state` is `up`, `down` or `unknown`. A missing utility signal leaves it unknown
  independently of the exchange reading. `grid_outage_since` is UTC, or null outside a
  confirmed outage. It survives an unknown interval until restoration is confirmed.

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

| HTTP | Meaning                                                           |
| ---- | ----------------------------------------------------------------- |
| 200  | Live, partial or stale snapshot                                   |
| 401  | Credential missing, invalid or revoked, or token file unavailable |
| 405  | Only GET is allowed                                               |
| 503  | `{"error":"No measurement yet"}` until the first usable snapshot  |

## Issue and revoke

On the server, give each client its own identifier. Use these commands for a client named
`widget`.

```sh
sudo /opt/wattsup-web/current/deploy/client.sh issue widget
# Later, to remove access immediately
sudo /opt/wattsup-web/current/deploy/client.sh revoke widget
```

Issuance generates 32 random bytes and writes a single root-only hex token to
`/etc/wattsup-web/clients/widget`. Transfer it privately to the client and remove the
onboarding copy after provisioning. The service only reads `TOKEN_FILE`, one client name,
space and lowercase SHA-256 digest of the token text per line. Changes take effect on the
next request. Revoke before reissuing. To leave the API locked, omit `TOKEN_FILE`.
