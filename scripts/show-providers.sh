#!/usr/bin/env bash
# Prints the providers stored in the `xtream-providers` secret so you can
# verify them. Passwords are masked unless you pass --reveal. Run this in
# your own terminal; don't paste its output anywhere.
#
# Usage: PROJECT_ID=... ./scripts/show-providers.sh [--reveal]
set -euo pipefail

PROJECT_ID="${PROJECT_ID:-stream-iptv-prd}"
REVEAL=0
[ "${1:-}" = "--reveal" ] && REVEAL=1
export REVEAL

gcloud secrets versions access latest --secret=xtream-providers --project="$PROJECT_ID" | python3 -I -c '
import json, os, sys
reveal = os.environ.get("REVEAL") == "1"
for p in json.load(sys.stdin):
    pw = p.get("password", "")
    shown = pw if reveal else (pw[:2] + "*" * max(len(pw) - 2, 0))
    print("[%s] %s" % (p.get("id"), p.get("name")))
    print("  server:          %s" % p.get("server"))
    print("  username:        %s" % p.get("username"))
    print("  password:        %s" % shown)
    print("  maxConnections:  %s" % p.get("maxConnections"))
'
