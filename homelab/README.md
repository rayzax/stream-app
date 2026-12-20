# Homelab stream proxy

Runs the exact same proxy logic (`packages/stream-proxy`) Cloud Run uses, as
its own small container on your Proxmox/Docker homelab, exposed over HTTPS
via a Cloudflare Tunnel sidecar (default) or Tailscale Funnel (swap-in,
commented in `docker-compose.yml`) — no inbound port forwarding needed.

## Why run this at all

`STREAM_MODE=cloudrun` (the default) works fine on its own — Cloud Run
proxies video itself. This exists for when egress cost from Cloud Run
proxying video gets expensive enough that routing playback through your own
homelab connection instead is worth it (see the billing budget alert).

## Setup

1. **Create a Cloudflare Tunnel** (Zero Trust dashboard → Networks →
   Tunnels → Create a tunnel). Add a public hostname for it, e.g.
   `homelab-stream.slottedgolf.us`, pointing at `http://proxy:8181`. Copy the
   tunnel token.
2. `cp .env.example .env` and fill in: the same Xtream credentials as in GCP
   Secret Manager, and the **exact same** `stream-token-hmac-key` value
   (Cloud Run issues tokens, this proxy verifies them — the key must match):
   ```
   gcloud secrets versions access latest --secret=stream-token-hmac-key --project=stream-iptv-prd
   ```
3. `docker compose up -d --build`
4. Confirm it's reachable: `curl https://homelab-stream.slottedgolf.us/healthz`
   should return `{"status":"ok"}`.

## Switching the app to homelab mode

This is meant to be a single variable change, no code changes:

- **Terraform**: set `homelab_proxy_url = "https://homelab-stream.slottedgolf.us"`
  and `stream_mode = "homelab"` in `terraform/terraform.tfvars` (or as a
  GitHub Actions variable if deploying via CI), then `terraform apply`.
- The app will health-check your homelab proxy (`GET /healthz`, ~2s timeout)
  every time it issues a stream token. If it's down, it **automatically
  falls back to Cloud Run** and the player shows "Streaming via Cloud"
  instead of "Streaming via Homelab" — no action needed on your end.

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
