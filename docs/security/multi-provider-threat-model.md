# Multi-provider threat model

Scope: the change that lets the app talk to several Xtream providers
(`XTREAM_PROVIDERS`), lets each user pick one, and enforces per-provider
connection limits.

## Assets

| Asset | Where it lives | Impact if exposed |
|---|---|---|
| Provider credentials (server/user/password) | Secret Manager -> `XTREAM_PROVIDERS` env, process memory | Account takeover/resale of IPTV subscriptions |
| Stream tokens (HMAC-signed, 6h) | Issued to the browser | Free playback on a provider until expiry |
| User sessions (signed cookie) | Browser, Firestore user doc | Account takeover |
| Per-user data (provider choice, watch history), admin mappings | Firestore | Privacy / integrity |

## Threats and mitigations

1. **Credential leakage to client/logs/GCS**
   - Config parse errors name only the field and provider index, never values
     (JSON syntax errors are replaced with a generic message because
     `JSON.parse` messages can echo input). Covered by tests.
   - `/api/providers` and `/api/session` expose only id/name/capacity.
     Provider objects are never logged; upstream URLs (which embed creds)
     are never logged or returned; upstream errors return only a status code.
   - GCS snapshots (`catalog-cache-<id>.json`) hold catalog data only.
2. **Token forgery / provider confusion**
   - Provider id `p` is inside the HMAC-signed payload; clients cannot
     change it. The proxy resolves creds only from configured ids and returns
     401 for unknown ids. Legacy tokens without `p` map to `primary` only if
     it exists (they expire within 6h of deploy).
   - Stream/series ids are validated as positive integers; `ext` is
     restricted to `[a-z0-9]{1,8}`; upstream URL parts are `encodeURIComponent`ed.
3. **IDOR on provider / history**
   - `PUT /api/me/provider` only writes the caller's own user doc (id from
     the verified session, never from the body); the body value must be a
     configured id.
   - Watch history is read/written under the session user's id and scoped to
     their effective provider. Mapping and admin catalog routes sit behind
     `requireAdmin` and use the admin's effective provider; mapping delete
     verifies the mapping belongs to that provider.
4. **Connection-exhaustion DoS by one user**
   - Account-wide per-provider `ConnectionTracker`; one active stream per
     session (a switch replaces the old lease). New connections over
     `maxConnections` are refused with 429 at token issue and again at the
     proxy (race safety). Leases are released on response close/abort,
     upstream error, and non-OK status; a max-age backstop expires leaks.
   - Residual: a user with several valid accounts/sessions can still occupy
     capacity (each session holds one). Admins control account creation.
     Tracking is per process: homelab + Cloud Run each count separately.
5. **SSRF via provider config**
   - Provider servers come only from Secret Manager (operator-controlled),
     never from request data. Validation requires http/https and rejects
     embedded userinfo, query and fragment. No endpoint accepts a URL.
   - Residual: an operator who controls the secret can point at internal
     hosts; treat write access to `xtream-providers` as privileged.
6. **ReDoS / bad regex in override patterns**: patterns are operator
   supplied, compiled and validated at startup (fail closed with a
   value-free error). Not user-reachable.
7. **Cross-provider data mix-up**: stream ids are provider-specific, so
   mappings/history carry `providerId`; records without it are `primary`.

## Out of scope
Frontend, Cloudflare/Cloud Run edge, Firestore IAM.

## Review follow-ups (security review, 2026-12-06)

- **Fixed:** the connection cap could be bypassed. A same-session re-request of the same stream used to overwrite its lease without aborting it, leaving an untracked live upstream connection. Now any new acquire aborts the session's previous connection (regression test in connectionTracker.test.ts).
- **Fixed:** `release()` now aborts the upstream request, so a client that disconnects while the upstream fetch is pending can't leave a connection open after its slot is freed.
- **Fixed:** Fastify's request logs strip query strings, so stream tokens (bearer credentials) are no longer logged by the app (api + homelab standalone).
- **Accepted / residual:**
  - Cloud Run's own request logs still record full URLs, tokens included. Log access is limited to project IAM.
  - Tokens last 6h and are not rechecked against a user's disabled flag after they are issued.
  - The tracker's "session" is the user id: one user gets one stream across all their devices.
  - One user can occupy a provider whose cap is 1. Accepted for a private family app.

## HLS / AirPlay (server-side live remux)

Scope: `GET /stream/hls/live.m3u8` and `GET /stream/hls/seg` (packages/stream-proxy `hlsSessions.ts`). The proxy fetches the provider's continuous TS, pipes it to `ffmpeg -c copy -f hls` over **stdin**, and serves the rolling playlist and segments to the phone / Apple TV. `/api/providers` reports `hlsAvailable`; `/api/stream-token` accepts `format: 'hls'` (live only).

### New assets
| Asset | Where | Impact if exposed |
|---|---|---|
| Segment files and playlist (about 6 x 4s window) | per-session dir `os.tmpdir()/syvstrm-hls-*` (Cloud Run: RAM-backed) | Live video content only, no credentials |
| ffmpeg child processes | one per HLS session | CPU/RAM exhaustion |

### Token choice: reuse `t:'live'`
HLS routes accept the existing `t:'live'` token rather than a new `t:'hls'`. It authorizes the same thing (this provider's live stream `sid` for this session, 6h), only the delivery differs, so a separate type would add no least-privilege and would force two tokens per play. A `series` token is rejected on the HLS routes (tested). Trade-off: a live token can be used on either route; both end up behind the same tracker lease, so capacity cannot be bypassed. Tokens must be in the query string (Cloud Run path-length gotcha) and the Apple TV sends no cookies, so the token is the only auth on its requests. Playlist rewrite appends it to every segment URL.

### Threats and mitigations
1. **Path traversal via `n`**: `n` must match `^seg\d{1,9}\.ts$` (ffmpeg's own pattern) and is joined only onto the session dir chosen by the verified token (never from the request). Tests cover `../`, encoded slashes, `live.m3u8`, newlines, arrays. Playlist rewriting drops any non-matching URI line.
2. **Cross-session read**: segments are looked up by (token `sess`, provider, `sid`); a different session's token gets 404. Segment requests never start a session.
3. **Resource exhaustion**: global ffmpeg cap = sum of provider `maxConnections`, hard max 8 (429 beyond); one HLS session per app session; ConnectionTracker lease per HLS session so provider caps still apply; playlist wait capped at 15s (504); idle sessions (no playlist/segment request for 45s) are killed. Window is small (`hls_list_size 6`, `delete_segments`) and the dir is removed on teardown. Residual: Cloud Run /tmp counts against instance memory (4Gi limit; roughly tens of MB per session).
4. **Token replay from the TV**: the Apple TV legitimately holds the token (URL in the playlist). Anyone who captures a token can watch until expiry, same as `/stream/live` today; HTTPS is required end to end. Tokens are bearer and never logged (query strings are stripped by the request serializers). Residual: Cloud Run request logs still include full URLs (accepted above).
5. **Credentials reaching ffmpeg args, env or logs**: ffmpeg only receives `-i pipe:0` plus the temp dir paths. Node performs the upstream fetch, so ffmpeg never sees a provider URL or credentials, in argv or on the wire. It is spawned with an env containing only `PATH` (no HMAC key, no provider secrets). Because its input is stdin, its `-loglevel error` stderr cannot contain upstream URLs or credentials; only the last 300 chars are logged on a non-zero exit. A unit test asserts the args hold no URL.
6. **Zombie processes / leaked leases**: teardown (idle, ffmpeg exit/error, upstream end, superseded lease, shutdown) is one idempotent path that destroys the pipes, SIGKILLs ffmpeg, releases the lease (aborting the upstream fetch) and removes the dir. Another stream by the same session aborts the HLS lease through ConnectionTracker, which tears the session down. The Fastify `onClose` hook, a process `exit` handler and SIGTERM/SIGINT handlers kill all children. Residual: SIGKILL of the Node process itself cannot run handlers; ffmpeg then exits on stdin EOF.
7. **Supply chain**: ffmpeg is installed in the runtime image from Debian's signed apt repo only (no curl|sh, no third-party static binaries). It parses untrusted provider bytes (remux only, no filters), so keep the base image updated for ffmpeg CVEs. The process runs as the container user with no credentials in its environment.
8. **Availability fallback**: without ffmpeg (or if it fails) the routes return 503 `hls_unavailable` and the client falls back to mpegts.js (no AirPlay for live).
