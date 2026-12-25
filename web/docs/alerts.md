# Alerts

The server evaluates two independent incidents on every poll, even with no viewers.
Browser disconnects only affect the display. Without a separately validated utility
signal, only monitoring failures can open an incident on a real feed.

## Evidence and timing

All settings are positive integer milliseconds in the service environment.

| Setting          | Default | Effect                                            |
| ---------------- | ------: | ------------------------------------------------- |
| `STALE_MS`       |    8000 | Hide old readings and break pending confirmations |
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

Missing individual inputs have no dedicated incident. Monitoring recovery does not
resolve a grid outage. A stale or conflicting utility signal makes grid status
unknown while preserving the open incident and the last confirmed loss time.
Recovery messages qualify outage durations if coverage was interrupted.

### Utility signal

Register 169 measures exchange. A zero reading or a zero sum over a window can
also occur with balanced loads, opposing flows or an intentionally isolated inverter.
Neither battery discharge nor stopped exports establish a utility failure.

The sample profile has no verified utility input. It leaves `utility` unknown and
`backup` false. The demo and tests exercise both signals. To enable real detection,
first obtain one timestamped, read-only utility-presence or grid-loss indication
that distinguishes loss upstream of the isolation relay from intentional isolation.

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
local journal and queues no outbound messages. Demo mode never sends alerts.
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
