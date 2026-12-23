#!/usr/bin/env bash
# FALLBACK ONLY. Since 2026-12-23 the live site runs the API on Vercel with the database on Supabase
# (see docs/DEPLOYMENT_HOSTED.md). This script points the live site back at the API + database on THIS PC, whose
# data is an old copy: run it only on purpose (`--fallback`), e.g. while Vercel or Supabase is down.
#
# Runs the society system from this PC for the hosted TEST deployment (staging):
#   local PostgreSQL  ->  API (production build, DEPLOY_STAGE=staging) on 127.0.0.1:$HOSTED_API_PORT
#   -> Cloudflare quick tunnel (HTTPS, only the API is exposed, never the database)
#   -> Vercel site (admin web) forwards /api/* to the tunnel; the mobile apps call the Vercel site.
# The quick-tunnel address changes on every start, so the script redeploys the Vercel site each time (~1 min).
# Keep the window open: Ctrl+C stops the API and the tunnel (the database keeps running).
#
# Usage (Git Bash, repo root):  bash scripts/hosted.sh --fallback [--no-build] [--no-deploy]
# Needs: cloudflared on PATH, `npx vercel login` done once, the project linked (`.vercel/project.json`).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
SITE="${HOSTED_SITE_URL:-https://creditsupply.vercel.app}"
PORT="${HOSTED_API_PORT:-3200}"
LOGS="$ROOT/logs/hosted"
mkdir -p "$LOGS"
BUILD=1 DEPLOY=1 FALLBACK=0
for a in "$@"; do
  case "$a" in
    --fallback) FALLBACK=1 ;;
    --no-build) BUILD=0 ;;
    --no-deploy) DEPLOY=0 ;;
    *) echo "unknown option $a" >&2; exit 2 ;;
  esac
done

if [ "$FALLBACK" != 1 ]; then
  echo "The live site runs on Vercel + Supabase. This script switches it to this PC's OLD local data." >&2
  echo "Run with --fallback only if you really mean that (see docs/DEPLOYMENT_HOSTED.md)." >&2
  exit 2
fi

log() { printf '[hosted %s] %s\n' "$(date +%H:%M:%S)" "$*"; }
port_open() { (echo >"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }
PIDS=()
cleanup() {
  log "stopping API and tunnel"
  for p in "${PIDS[@]}"; do kill "$p" 2>/dev/null || true; done
}
trap cleanup EXIT INT TERM

# 1. Database (embedded PostgreSQL on 54329). Left running when this script stops.
if ! port_open 54329; then
  log "starting the local database"
  nohup npm run db:start >"$LOGS/db.log" 2>&1 &
  for _ in $(seq 1 90); do port_open 54329 && break; sleep 1; done
  port_open 54329 || { log "database did not start; see $LOGS/db.log"; exit 1; }
fi

# 2. Build and apply pending migrations.
if [ "$BUILD" = 1 ]; then
  log "building packages and API"
  npm run build:packages >"$LOGS/build.log" 2>&1
  npm run build -w @cssl/database -w @cssl/api >>"$LOGS/build.log" 2>&1
fi
log "applying pending migrations"
npm run db:migrate >"$LOGS/migrate.log" 2>&1

# 3. API in staging mode (production build; fixed test OTP; files stay in ./storage on this PC).
port_open "$PORT" && { log "port $PORT is already in use; stop the other process or set HOSTED_API_PORT"; exit 1; }
log "starting the API on 127.0.0.1:$PORT"
(
  cd apps/api
  NODE_ENV=production DEPLOY_STAGE=staging PORT="$PORT" TRUST_PROXY=true \
    API_PUBLIC_URL="$SITE" CORS_ORIGINS="$SITE" RECEIPT_VERIFY_URL="$SITE/verify/receipt" \
    STORAGE_DRIVER=local STORAGE_LOCAL_DIR="$ROOT/storage" OTP_PROVIDER=fixed OTP_FIXED_CODE="${HOSTED_OTP_CODE:-1234}" \
    exec node dist/main.js
) >"$LOGS/api.log" 2>&1 &
PIDS+=($!)
for _ in $(seq 1 60); do curl -fs "http://127.0.0.1:$PORT/api/v1/health" >/dev/null 2>&1 && break; sleep 1; done
curl -fs "http://127.0.0.1:$PORT/api/v1/health" >/dev/null || { log "API did not start; see $LOGS/api.log"; exit 1; }

# 4. Cloudflare quick tunnel to the API only.
log "opening the Cloudflare tunnel"
cloudflared tunnel --no-autoupdate --url "http://127.0.0.1:$PORT" >"$LOGS/tunnel.log" 2>&1 &
PIDS+=($!)
TUNNEL=""
for _ in $(seq 1 60); do
  TUNNEL=$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' "$LOGS/tunnel.log" | head -1 || true)
  [ -n "$TUNNEL" ] && break
  sleep 1
done
[ -n "$TUNNEL" ] || { log "no tunnel address; see $LOGS/tunnel.log"; exit 1; }
for _ in $(seq 1 60); do curl -fs "$TUNNEL/api/v1/health" >/dev/null 2>&1 && break; sleep 2; done
log "tunnel: $TUNNEL"
echo "$TUNNEL" >"$LOGS/tunnel-url.txt"

# 5. Point the Vercel site at this tunnel.
if [ "$DEPLOY" = 1 ]; then
  mkdir -p .vercel
  sed "s#https://API_TUNNEL_HOST#$TUNNEL#" deploy/vercel-tunnel/vercel.json >.vercel/vercel.tunnel.json
  log "deploying the Vercel site (admin web, /api -> tunnel)"
  npx --yes vercel@latest deploy --prod --yes --local-config .vercel/vercel.tunnel.json >"$LOGS/deploy.log" 2>&1 \
    || { log "Vercel deploy failed; see $LOGS/deploy.log (API and tunnel keep running)"; }
fi

log "ready: $SITE  (API health: $SITE/api/v1/health). Keep this window open; Ctrl+C to stop."
wait
