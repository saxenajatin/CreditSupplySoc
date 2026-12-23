# Hosted test deployment (society PC + Cloudflare tunnel + Vercel)

A **staging** setup for testing with real devices over the internet. Not for real member data.

```
phone apps / browser ──HTTPS──> https://creditsupply.vercel.app        (Vercel: admin web)
                                  └─ /api/* forwarded ──HTTPS──> Cloudflare quick tunnel
                                                                   └─> API on this PC, 127.0.0.1:3200
                                                                        └─> PostgreSQL on this PC, 127.0.0.1:54329
```

- Only the API is reachable through the tunnel. The database listens on localhost only.
- The admin web and the API share one address (the Vercel site), so the `SameSite=Strict` refresh cookie works.
  The mobile apps are built with `EXPO_PUBLIC_API_URL=https://creditsupply.vercel.app/api/v1` and never need a
  rebuild when the tunnel changes.
- The API runs as a production build with `DEPLOY_STAGE=staging`: customer OTP is the fixed test code (1234) and
  uploaded files stay in `./storage` on this PC.
- **This PC must stay on** with the script running; otherwise the site and the apps show "no connection".

## Start (every time the PC restarts)

In Git Bash at the repository root:

```bash
bash scripts/hosted.sh            # build, migrate, start API + tunnel, redeploy the Vercel site
bash scripts/hosted.sh --no-build # faster restart when the code has not changed
```

Keep the window open; Ctrl+C stops the API and the tunnel. The quick-tunnel address changes on every start, so
the script redeploys the Vercel site with the new address (about a minute). Logs: `logs/hosted/`.

## One-time setup

1. `cloudflared` installed and on PATH (no Cloudflare account needed for quick tunnels).
2. `npx vercel login`, then `npx vercel link --yes --project creditsupply` at the repository root.
3. `.env` at the repository root with the local database and the secrets (`JWT_ACCESS_SECRET`,
   `FIELD_ENCRYPTION_KEY`), as for development. `.vercelignore` keeps `.env`, `storage/` and keys off Vercel.

## Moving to real production

Use a managed database (Supabase), S3-compatible storage, a real OTP provider and drop `DEPLOY_STAGE=staging`.
`deploy/vercel-serverless/` holds the configuration that runs the API itself on Vercel.
