#!/usr/bin/env bash
# Adds (or updates) an Xtream provider in the `xtream-providers` secret — a
# JSON array the app reads to offer users a choice of provider. Nothing you
# type is echoed, written to disk, or passed as a command-line argument;
# values move through env vars and stdin pipes only (same rules as
# setup-secrets.sh).
#
# First run: if `xtream-providers` doesn't exist yet, the provider currently
# in the legacy xtream-server/-username/-password secrets is carried over as
# the first entry, so nothing that works today stops working.
#
# Usage: PROJECT_ID=... ./scripts/add-provider.sh
set -euo pipefail

PROJECT_ID="${PROJECT_ID:-stream-iptv-prd}"
SECRET_ID="xtream-providers"

if [ ! -t 0 ]; then
  echo "This script prompts for input and needs a real terminal (stdin isn't one here)." >&2
  echo "Run it in a normal shell window, not via a non-interactive runner." >&2
  exit 1
fi

read_secret() {
  gcloud secrets versions access latest --secret="$1" --project="$PROJECT_ID" 2>/dev/null || true
}

prompt_plain() {
  local prompt_text="$1" var_name="$2" value=""
  read -r -p "$prompt_text: " value
  printf -v "$var_name" '%s' "$value"
}

prompt_secret() {
  local prompt_text="$1" var_name="$2" value=""
  read -r -s -p "$prompt_text: " value
  echo
  printf -v "$var_name" '%s' "$value"
}

echo "SyvStrm — add an Xtream provider (project: $PROJECT_ID)"
echo "Server/username/password are not echoed."
echo

EXISTING="$(read_secret "$SECRET_ID")"
if [ -z "$EXISTING" ]; then
  echo "No '$SECRET_ID' secret yet — carrying over the current provider from the legacy secrets."
  prompt_plain "Display name for the CURRENT provider (e.g. Original)" LEGACY_NAME
  prompt_plain "Max simultaneous connections for the current provider" LEGACY_MAX
  export LEGACY_NAME LEGACY_MAX
  LEGACY_SERVER="$(read_secret xtream-server)"
  LEGACY_USERNAME="$(read_secret xtream-username)"
  LEGACY_PASSWORD="$(read_secret xtream-password)"
  export LEGACY_SERVER LEGACY_USERNAME LEGACY_PASSWORD
  EXISTING="[]"
  echo
fi

echo "New provider:"
prompt_plain "Short id, lowercase, no spaces (e.g. goldenott)" P_ID
prompt_plain "Display name shown to users (e.g. Golden OTT)" P_NAME
prompt_plain "Max simultaneous connections" P_MAX
prompt_secret "Server URL (e.g. http://host:port)" P_SERVER
prompt_secret "Username" P_USERNAME
prompt_secret "Password" P_PASSWORD
export P_ID P_NAME P_MAX P_SERVER P_USERNAME P_PASSWORD

MERGED="$(printf '%s' "$EXISTING" | python3 -I -c '
import json, os, re, sys
providers = json.load(sys.stdin)
def entry(pid, name, mx, server, user, pw):
    if not re.fullmatch(r"[a-z0-9-]{1,32}", pid):
        sys.exit(f"invalid provider id: {pid!r} (use a-z, 0-9, -)")
    for label, v in (("server", server), ("username", user), ("password", pw)):
        if not v:
            sys.exit(f"{pid}: {label} is empty")
    return {"id": pid, "name": name or pid, "maxConnections": int(mx or 1),
            "server": server.rstrip("/"), "username": user, "password": pw}
e = os.environ
if e.get("LEGACY_SERVER"):
    providers.append(entry("primary", e.get("LEGACY_NAME", ""), e.get("LEGACY_MAX", "1"),
                           e["LEGACY_SERVER"], e.get("LEGACY_USERNAME", ""), e.get("LEGACY_PASSWORD", "")))
new = entry(e["P_ID"], e["P_NAME"], e["P_MAX"], e["P_SERVER"], e["P_USERNAME"], e["P_PASSWORD"])
providers = [p for p in providers if p["id"] != new["id"]] + [new]
json.dump(providers, sys.stdout)
')"

if ! gcloud secrets describe "$SECRET_ID" --project="$PROJECT_ID" >/dev/null 2>&1; then
  gcloud secrets create "$SECRET_ID" --project="$PROJECT_ID" --replication-policy=automatic >/dev/null
fi
printf '%s' "$MERGED" | gcloud secrets versions add "$SECRET_ID" --project="$PROJECT_ID" --data-file=- >/dev/null

printf '%s' "$MERGED" | python3 -I -c '
import json, sys
for p in json.load(sys.stdin):
    print("  - %s: %s (max %s connections)" % (p["id"], p["name"], p["maxConnections"]))
'
unset MERGED EXISTING P_SERVER P_USERNAME P_PASSWORD LEGACY_SERVER LEGACY_USERNAME LEGACY_PASSWORD
echo
echo "Saved to Secret Manager '$SECRET_ID'. The app picks it up on its next deploy/restart."
