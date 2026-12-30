# Editing the overnight target

The dashboard at `/` and `/wattsup` is read-only by default. Authorized users can select the small target percentage beside the blue icon. Enter or the checkmark submits a whole percentage from 20 to 100. Escape or a tap outside cancels. The icon still shows the schedule. The widget and telemetry endpoints are read-only.

## Grant access through Tailscale

Add an app grant for the dashboard machine in the tailnet policy. Replace the example destination with its existing selector and retain the network grant for HTTPS.

```json
{
  "src": ["autogroup:member"],
  "dst": ["tag:dashboard"],
  "app": { "timdorr.com/cap/wattsup": [{ "write": true }] }
}
```

`autogroup:member` covers member-owned user devices. For tagged clients include their existing tag in the same `src` array, for example `["autogroup:member", "tag:desktop"]`. The editor checks for a grant object with boolean `write: true`. It does not require a user login header. Every device with that tag receives the grant.

Use the [Serve HTTP reverse proxy](https://tailscale.com/docs/features/tailscale-serve#app-capabilities-header). It strips client-supplied capability headers and forwards the selected capabilities in `Tailscale-App-Capabilities` for tailnet requests. Funnel requests must stay read-only.

### Shared Serve/Funnel URL on 1.106.4

The [CLI](https://github.com/tailscale/tailscale/blob/v1.106.4/cmd/tailscale/cli/serve_v2.go) exposes `--accept-app-caps` only on Serve. Running Serve on an existing Funnel port removes Funnel. Do not switch modes. The [proxy implementation](https://github.com/tailscale/tailscale/blob/v1.106.4/ipn/ipnlocal/serve.go) supports per-handler capabilities, but same-URL forwarding has not been verified on a live deployment.

Back up the node's current ServeConfig. Using the matching version's [local client](https://github.com/tailscale/tailscale/blob/v1.106.4/client/local/serve.go), read it with `GetServeConfig`, add `"AcceptAppCaps": ["timdorr.com/cap/wattsup"]` to the existing HTTP proxy handler under `Web[host:443].Handlers["/"]` and preserve `AllowFunnel[host:443] = true`, other capabilities, mounts and the ETag when calling `SetServeConfig`. Verify both public reads and tailnet forwarding before enabling the publisher. If this combination is unavailable, keep the existing public mapping and leave editing disabled.

## Trust only the local proxy

The app and the nginx upstream for Serve must both bind to loopback. Remove any wildcard IPv4 **and** IPv6 listeners for this proxy, including direct tailnet access to port 8080. A client reaching nginx directly can supply its own Tailscale headers. Use this arrangement only if local processes and all apps sharing the HTTPS origin are trusted. Use a private random key (at least 32 random bytes encoded as hex) shared only by nginx and the web process.

```nginx
# Inside the existing server, with Serve proxying to http://127.0.0.1:8080/
listen 127.0.0.1:8080;

location ~ ^/wattsup(?:/|$) {
    allow 127.0.0.1;
    deny all;
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host $host;
    proxy_set_header Connection "";
    proxy_set_header Cookie "";
    proxy_set_header Authorization "";
    proxy_set_header X-WattsUp-Proxy-Key "<private key>";
}
```

Replace the example upstream port as needed. Overwrite the proxy key only on this trusted path. Preserve `Origin`, `Tailscale-Funnel-Request` and `Tailscale-App-Capabilities`. Do not cache dashboard responses or expose the key in logs or client code. Apply the same restrictions if proxying the root route.

## Activate the editor

1. Set `HOST=127.0.0.1`, `WATTSUP_PROXY_KEY` and `WATTSUP_ORIGIN` on the web process. Use the exact external HTTPS origin without a path or trailing slash. The action checks the origin and capability again on every POST.
2. Keep the normal database connection read-only. Use a separate trusted publisher login on the same database, with schema usage and the following column privileges.
   ```sql
   GRANT INSERT (slot, setting, value), SELECT (id, status)
     ON public.tou_commands TO dashboard_publisher;
   ```
3. Set `WATTSUP_COMMAND_DATABASE_URL` to that login's connection URL and restart the web process. Keep credentials out of the repository. Verify that only authorized clients see the editor and public requests still show the schedule without controls.

The action inserts only slot 6 `soc`. It checks fresh telemetry against the displayed target, waits for the collector's master confirmation and refreshes the schedule and prediction. If confirmation is missing, check the next reading before deciding whether to try again. A timeout does not cancel a submitted command.
