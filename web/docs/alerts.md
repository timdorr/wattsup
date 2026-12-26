# Alerts

The server evaluates two independent incidents on every poll, even with no viewers.
Browser disconnects only affect the display. Grid outages use the signed site
grid power. Data availability uses the age of the last usable site reading.

## Evidence and timing

All settings are positive integer milliseconds in the service environment.

| Setting          | Default | Effect                                            |
| ---------------- | ------: | ------------------------------------------------- |
| `STALE_MS`       |    8000 | Expire API values and break pending confirmations |
| `LOSS_MS`        |   10000 | Confirm exactly 0 W for at least 10 seconds       |
| `RESTORE_MS`     |   10000 | Confirm sustained nonzero power after loss        |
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

Missing individual inputs have no dedicated incident. Monitoring recovery alone
cannot resolve a grid outage. A stale grid meter makes grid status unknown while
preserving the open incident and the last confirmed loss time. Recovery messages
qualify outage durations if coverage was interrupted.

### When the dashboard says Online

WattsUp uses the [calibrated grid total](measurements.md#sampling-and-history)
before rounding for display. This rule assumes the system always imports or
exports a little power when connected, except during brief changes of direction.
It does not read a second utility signal or assume backup operation.

- **Online** starts with a fresh nonzero total. Any import or export counts,
  including a flow that displays as 0.0 kW. A brief transition through zero
  leaves the grid online.
- **Grid outage** starts when fresh readings remain exactly 0 W for ten elapsed
  seconds. At 1 Hz, zero readings from second 0 through second 10 qualify.
  A nonzero reading at second 10 cancels the pending outage. A longer
  `LOSS_MS` is allowed, but values below 10000 use the ten-second minimum.
- **Restoration** requires nonzero power for `RESTORE_MS` (ten seconds by
  default). Import and export both count. Another zero restarts recovery.
  Opening and recovery times refer to the first reading in the confirmed run.
- **Unknown** applies at startup before the first nonzero value or confirmed
  outage, and when the meter is stale. Monitoring data can remain live while
  grid readings are missing.

Only distinct meter timestamps advance a run. Missing or invalid grid totals
and gaps over the 2.5-second alignment tolerance reset a pending transition.
Normal polls between samples do not add time. Retained dashboard numbers,
chart interpolation, historical repairs and updates to other channels never
supply grid evidence. A restart also discards partial confirmation.

**Installation limitation.** Sustained net zero can also mean intentional
isolation, balanced loads, cancelling meter contributions or a meter stuck at
zero. Those conditions can trigger the same alert. Gaps can delay detection.
Check recorded grid readings against this assumption before enabling live
delivery at another installation.

## Slack handoff

Leave `DELIVERY=dry-run` during validation. The service records transitions in the
local journal and queues no outbound messages.
Run `pnpm test` from `web/` for the local webhook and deterministic incident tests.

1. Inventory existing rules and delivery routes, including no-data, error and
   recovery messages. Leave Grafana rules and contact points intact. Keep the new
   service in dry run while another route still owns the same notification
   or the zero-power assumption is untested.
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
