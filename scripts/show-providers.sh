#!/usr/bin/env bash
# Lists the providers in the `xtream-providers` secret with credentials
# REDACTED (id, name, max connections, server host, masked username).
#
# Usage: PROJECT_ID=... ./scripts/show-providers.sh
set -euo pipefail

PROJECT_ID="${PROJECT_ID:-stream-iptv-prd}"
SECRET="xtream-providers"

command -v node >/dev/null || { echo "node is required" >&2; exit 1; }

gcloud secrets versions access latest --secret="$SECRET" --project="$PROJECT_ID" | node -e '
let raw = "";
process.stdin.on("data", (d) => (raw += d)).on("end", () => {
  let list;
  try { list = JSON.parse(raw); } catch { console.error("Secret is not valid JSON."); process.exit(1); }
  if (!Array.isArray(list)) { console.error("Secret is not an array."); process.exit(1); }
  for (const p of list) {
    let host = "?";
    try { host = new URL(p.server).host; } catch {}
    const user = typeof p.username === "string" ? p.username.slice(0, 2) + "***" : "?";
    console.log(`${p.id}\t${p.name}\tmax=${p.maxConnections}\t${host}\tuser=${user}\tpassword=***`);
  }
});
'
