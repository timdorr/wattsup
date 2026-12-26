# Alerts

The server evaluates two independent incidents on every poll, even with no viewers.
Browser disconnects only affect the display. Without a separately validated utility
signal, only monitoring failures can open an incident on a real feed.

## Evidence and timing

All settings are positive integer milliseconds in the service environment.

| Setting          | Default | Effect                                            |
| ---------------- | ------: | ------------------------------------------------- |
| `STALE_MS`       |    8000 | Expire API values and break pending confirmations |
| `LOSS_MS`        |    3000 | Confirm sustained utility absence                 |
| `RESTORE_MS`     |   10000 | Confirm sustained utility presence after loss     |
| `UNAVAILABLE_MS` |   30000 | Open after this long without usable site readings |
| `RECOVER_MS`     |   10000 | Confirm a sustained return of readings            |

Set freshness above ordinary polling skew and flush jitter, below the notification
timeout. Confirmation windows advance on distinct, fresh measurement timestamps.
The effective transition time is the first observation in the confirmed run. An empty
poll between flushes cannot advance a confirmation. A gap longer than `STALE_MS`
restarts it. Duplicate and historical observations never count.

Query failures, empty results and a stalled or unusable site feed all age the last
usable measurement. That timestamp marks the beginning of the unobserved interval.
Before the first sample, the clock starts on the first poll. A fresh reading can
repopulate the dashboard while recovery is still being confirmed. The incident
remains open until the recovery window passes.

The dashboard warns after 15 seconds without a fresh power reading and keeps
the last known value visible. This display timer is independent of `STALE_MS`
and `UNAVAILABLE_MS` and never sends a notification.

Missing individual inputs have no dedicated incident. Monitoring recovery does not
resolve a grid outage. A stale or conflicting utility signal makes grid status
unknown while preserving the open incident and the last confirmed loss time.
Recovery messages qualify outage durations if coverage was interrupted.

### When the dashboard says Online

The API reports `grid_state: "up"` for both a verified connection and an inference.
The evaluator tracks the distinction internally in `grid.evidence`. It never sends a
grid alert from inference, and a confirmed outage can only be resolved by verified
restoration.

- **Verified** means an independent utility indication reports presence. Zero
  exchange is compatible with this state. A down indication must remain valid for
  `LOSS_MS` to confirm an outage. The existing outage stays open during the
  `RESTORE_MS` confirmation period.
- **Inferred** means import or export at a known utility meter. This
  indicates connectivity at the time of exchange. It cannot establish continuity
  of service through a later period of zero exchange.
- **Unknown** means there is insufficient evidence. Intentional isolation, conflicting
  indications, simultaneous meaningful exchange and an asserted grid loss, or a
  stale site feed cancel pending confirmations. If an outage was already open,
  its start and last confirmation remain available through the unknown interval.

Only enable inference after verifying that the configured exchange measurement
represents the utility connection. A generator, another inverter or a meter on
an isolated branch can also show power. Confirm the meter location, scaling
and flow direction against a known reference under ordinary operation.

Omit `exchange` from the private site profile to disable inference. To opt in,
add this top-level setting. An empty object uses the same defaults.

```json
{
  "exchange": { "minimumW": 100, "confirmMs": 3000, "holdMs": 90000 }
}
```

At service startup, the first fresh, valid meter reading immediately shows Online
if the site total is nonzero in either direction, even below `minimumW`. A quick
restart can use the same still-fresh reading without extending its lifetime.
A first reading of zero leaves the grid unknown. This one-time inference can
pick up meter noise, so it expires under the same rules as other inferences.
Opening another tab, reconnecting or changing the range never restarts it.

After that first reading, the site total must reach `minimumW` in absolute watts
and stay in the same direction for `confirmMs`. An update from another measurement never
counts as a new grid reading. A missing sweep pauses confirmation for up to
five seconds. Only time between consecutive real observations within the
2.5-second alignment window counts. A held display value cannot establish
or renew Online. A gap over five seconds, a reversal or a reading below the
threshold restarts confirmation.

The example threshold is ten increments at the calibrated 10 W resolution.
Treat it as a starting noise guard and check your own meter's residuals.

After confirmation, a fresh meter can return to zero or change direction.
Only a sustained run refreshes the hold. Online expires after `holdMs` from
the last qualifying meter timestamp, or when meter data exceeds `STALE_MS`,
whichever comes first. A telemetry gap does not grant another startup inference.

### Utility signal

Register 169 measures exchange. A zero reading or a zero sum over a window can
also occur with balanced loads, opposing flows or an intentionally isolated inverter.
Neither battery discharge nor stopped exports establish a utility failure.

The seven configured registers contain no independent utility or backup status.
The adapter leaves `utility` null and `backup` false. The
[Sol-Ark V1.4 register map mirror](https://github.com/chuyskywalker/solark-esphome/blob/main/doc.md)
identifies register 169 as signed grid power, positive for purchases and negative
for sales. Retain the [calibrated site multiplier](measurements.md) where verified.
The same document lists grid frequency at 79 (0.01 Hz), grid-side voltages at
150 to 152 (0.1 V) and relay state at 194. These are investigation leads.
An open relay alone cannot distinguish utility loss from intentional isolation.

To enable real detection, obtain one timestamped read-only utility-presence or
grid-loss signal upstream of the isolation relay. Confirm its behavior when a
sensor is offline, the inverter is isolated or another source supplies backup.

1. Verify the exact hardware and firmware semantics with the manufacturer. Check
   existing records or a separately recorded utility-side feed against an independent
   log of a naturally occurring outage, restoration and intentional isolation.
2. Replay those observations offline. Require agreement across sources, return
   unknown on missing or conflicting evidence and verify the timestamps against
   the site's polling cadence. Backup operation needs separate positive evidence.
3. Only then add the verified input to normalization and test in dry run. Never
   probe the live bus or append a speculative register to the collector. A failed
   read can discard a device's entire sample in `pkg/monitor/reader.go`.

## Slack handoff

Leave `DELIVERY=dry-run` during validation. The service records transitions in the
local journal and queues no outbound messages.
Run `pnpm test` from `web/` for the local webhook and deterministic incident tests.

1. Inventory existing rules and delivery routes, including no-data, error and
   recovery messages. Leave Grafana rules and contact points intact. Keep the new
   service in dry run while any overlapping route still owns Slack delivery or a
   required signal remains unverified.
2. Have the channel owner confirm the incoming webhook's destination in Slack's
   app configuration. Use a separate secret. Never copy a Grafana contact point
   or post a test to a real channel.
3. Arrange an explicitly approved handoff with one owner per event and no open
   incidents. The service has one delivery switch for both incident types. Verify
   the old route no longer delivers overlapping events before enabling it.
4. With `sudoedit /etc/wattsup-web/environment`, set `SLACK_WEBHOOK_URL` to the
   protected incoming webhook and `DELIVERY=live`. Keep the file root-only. Run
   `sudo systemctl restart wattsup-web` and `systemctl is-active wattsup-web`.
   Verify normal operation and check the next naturally occurring transition.
5. To roll back, set `DELIVERY=dry-run`, remove `SLACK_WEBHOOK_URL`, restart and
   check the service again. Restore the prior notification routing with its owner.
   Dry run discards outstanding posts and preserves incident state. Reconcile any
   open incidents manually during an emergency rollback.

## Delivery guarantees

One process owns `incidents.json` in the private service state directory. It saves
confirmed transitions and their pending messages in one atomic file replacement.
Partial confirmations start over after restart. Keep this directory across upgrades
and never run two samplers against it.

On restart, the server waits up to `STALE_MS` for a new reading before reporting
a previously stalled feed. It sends a pending message only when current evidence
still supports it. For example, an old grid-loss post stays on hold during an
unknown interval and a confirmed restoration replaces it.

Slack delivery runs independently of polling. A request times out after five
seconds. Transport failures, HTTP 408, 429 and server errors receive up to five
retries after 1, 4, 16, 60 and 300 seconds. The worker also honors Slack's
`Retry-After` delay across both incident types and restarts. Other rejections and
exhausted attempts produce a journal warning. A newer transition supersedes a
pending one of the same kind so a prolonged disconnection cannot replay a backlog.

Acknowledged transitions stay retired across restarts. If Slack accepts a post
but its acknowledgment is lost or the process stops before saving it, a retry
can still duplicate the post.

Use an independent monitor on a separate network for immediate alerts when the
server itself or its internet access fails. Local delivery cannot cover that case.
