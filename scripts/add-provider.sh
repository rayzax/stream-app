#!/usr/bin/env bash
# Adds (or replaces) one provider in the `xtream-providers` Secret Manager
# secret (a JSON array). Credentials are read with no echo and move through
# env vars / stdin only — never command-line args, files, or the terminal.
# Writes a NEW secret version; older versions stay in history for rollback.
#
# Per-provider catalog heuristics (category naming, etc.) are NOT stored here —
# see apps/api/src/services/providerProfiles.ts. Cloud Run reads the secret at
# container start, so redeploy/restart the service to pick up the change.
#
# Usage: PROJECT_ID=... ./scripts/add-provider.sh
set -euo pipefail

PROJECT_ID="${PROJECT_ID:-stream-iptv-prd}"
SECRET="xtream-providers"

command -v node >/dev/null || { echo "node is required" >&2; exit 1; }

if [ ! -t 0 ]; then
  echo "This script prompts for input and needs a real terminal (stdin isn't one here)." >&2
  echo "Run it in a normal shell window, not via a non-interactive runner." >&2
  exit 1
fi

read -r -p "Provider id (a-z, 0-9, '-', max 32; e.g. elite): " P_ID
read -r -p "Display name: " P_NAME
read -r -p "Max concurrent connections (1-50): " P_MAX
read -r -s -p "Server URL (http/https, no credentials in it): " P_SERVER; echo
read -r -s -p "Username: " P_USER; echo
read -r -s -p "Password: " P_PASS; echo
export P_ID P_NAME P_MAX P_SERVER P_USER P_PASS

if gcloud secrets describe "$SECRET" --project="$PROJECT_ID" >/dev/null 2>&1; then
  CURRENT="$(gcloud secrets versions access latest --secret="$SECRET" --project="$PROJECT_ID" 2>/dev/null || echo '[]')"
else
  gcloud secrets create "$SECRET" --project="$PROJECT_ID" --replication-policy=automatic >/dev/null
  CURRENT='[]'
fi
export CURRENT

# Merge + validate. Error text never includes values.
NEW="$(node -e '
const e = process.env;
let list;
try { list = JSON.parse(e.CURRENT || "[]"); } catch { console.error("Existing secret is not valid JSON; aborting."); process.exit(1); }
if (!Array.isArray(list)) { console.error("Existing secret is not an array; aborting."); process.exit(1); }
const max = Number(e.P_MAX);
const fail = (m) => { console.error("Invalid input: " + m); process.exit(1); };
if (!/^[a-z0-9-]{1,32}$/.test(e.P_ID)) fail("id");
if (!e.P_NAME.trim()) fail("name");
if (!Number.isInteger(max) || max < 1 || max > 50) fail("maxConnections");
let u; try { u = new URL(e.P_SERVER.trim()); } catch { fail("server URL"); }
if (!/^https?:$/.test(u.protocol) || u.username || u.password || u.search || u.hash) fail("server URL");
if (!e.P_USER || !e.P_PASS) fail("username/password");
const entry = { id: e.P_ID, name: e.P_NAME.trim(), maxConnections: max,
  server: u.toString().replace(/\/+$/, ""), username: e.P_USER, password: e.P_PASS };
const i = list.findIndex((p) => p && p.id === entry.id);
if (i >= 0) list[i] = { ...list[i], ...entry }; else list.push(entry);
process.stdout.write(JSON.stringify(list));
')"

printf '%s' "$NEW" | gcloud secrets versions add "$SECRET" --project="$PROJECT_ID" --data-file=- >/dev/null
unset P_ID P_NAME P_MAX P_SERVER P_USER P_PASS CURRENT NEW
echo "Provider saved to secret $SECRET. Redeploy/restart the Cloud Run service to apply, and update the homelab proxy .env if you use it."
