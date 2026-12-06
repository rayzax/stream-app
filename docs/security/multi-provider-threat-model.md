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
