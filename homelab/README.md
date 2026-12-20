# Homelab stream proxy

Runs the exact same proxy logic (`packages/stream-proxy`) Cloud Run uses, as
its own small container on your Proxmox/Docker homelab, exposed over HTTPS
via a Tailscale Funnel sidecar (default) or Cloudflare Tunnel (selected
with `COMPOSE_PROFILES` in `.env`) — no inbound port forwarding needed.

## Why run this at all

`STREAM_MODE=cloudrun` (the default) works fine on its own — Cloud Run
proxies video itself. This exists for when egress cost from Cloud Run
proxying video gets expensive enough that routing playback through your own
homelab connection instead is worth it (see the billing budget alert).

## Setup (per node)

Run on each Proxmox host, in a small Debian VM (1–2 vCPU, 1–2 GB RAM,
16 GB disk) with Docker installed. Repeat for each node with its own
`NODE_ID` and `TS_HOSTNAME`.

1. **Tailscale Funnel (recommended)**: in the Tailscale admin console,
   enable Funnel for the tailnet (Access controls → add the `funnel` node
   attribute; the console offers a one-click button) and HTTPS certificates
   (DNS → Enable HTTPS). Create an auth key (Settings → Keys).
   (Cloudflare Tunnel instead: set `COMPOSE_PROFILES=cloudflare`, create a
   tunnel whose public hostname points at `http://proxy:8181`, and fill in
   `TUNNEL_TOKEN`.)
2. `git clone https://github.com/rayzax/stream-app.git && cd stream-app/homelab`
3. `cp .env.example .env && chmod 600 .env` and fill in:
   - `XTREAM_PROVIDERS` (single-quoted) and `STREAM_TOKEN_HMAC_KEY`. Read them
     on a machine with gcloud access and paste them in; never commit them:
     ```
     gcloud secrets versions access latest --secret=xtream-providers --project=stream-iptv-prd
     gcloud secrets versions access latest --secret=stream-token-hmac-key --project=stream-iptv-prd
     ```
   - `COORDINATOR_URL=https://stream.slottedgolf.us`, `NODE_ID` (e.g. `lab2`)
   - `TS_AUTHKEY` and `TS_HOSTNAME` (e.g. `syvstrm-lab2`)
4. `docker compose up -d --build`
5. Check it: `curl https://syvstrm-lab2.<your-tailnet>.ts.net/healthz`
   should return `{"status":"ok"}` (the first request can take a few seconds
   while the certificate is issued).

To update later: `git pull && docker compose up -d --build`.

## Switching the app to homelab mode

Set the GitHub Actions variables and re-run the Deploy workflow (or pass the
same values to `terraform apply`):

```
gh variable set HOMELAB_PROXY_URL --body "https://syvstrm-lab2.<tailnet>.ts.net,https://syvstrm-lab.<tailnet>.ts.net"
gh variable set STREAM_MODE --body homelab
gh workflow run Deploy
```

For each stream the API health-checks every node (`GET /healthz`, 2s
timeout) and uses the first healthy one in list order. If none is healthy it
**automatically falls back to Cloud Run**, and the player shows "via Cloud"
instead of "via Homelab". To turn homelab off, set `STREAM_MODE` back to
`cloudrun` and redeploy.

## Provider configuration

The proxy reads `XTREAM_PROVIDERS` (the same JSON array as the `xtream-providers`
secret; tokens carry the provider id, so it must list the same ids) and falls
back to the legacy `XTREAM_SERVER/USERNAME/PASSWORD` as provider `primary`.

## Running more than one node (failover)

Run the same compose stack on each Proxmox host, each with its own public
hostname and its own `NODE_ID` (e.g. `lab2`, `lab`), and the same
`XTREAM_PROVIDERS`, `STREAM_TOKEN_HMAC_KEY` and `COORDINATOR_URL`. Then list
them in priority order in `homelab_proxy_url`:

```
homelab_proxy_url = "https://lab2-proxy.example,https://lab-proxy.example"
```

For every stream the API health-checks all nodes in parallel and uses the
first healthy one, falling back to Cloud Run when none is.

## Connection limits

With `COORDINATOR_URL` set, this proxy doesn't count connections itself: it
claims each slot from the API's tracker over HTTPS, heartbeats it every 5s,
and tears down any stream the API revokes. Cloud Run and every node
therefore share one count per provider. Details and failure behaviour are in
the main README ("Known limitations") and the threat model.

`/healthz` answers 503 while the API is unreachable, so the API stops
sending viewers here until it can coordinate again. (Docker will also mark
the container unhealthy then; it is not restarted.)

Without `COORDINATOR_URL` the proxy falls back to counting on its own and
logs a warning at startup. Don't run it that way alongside other paths.
