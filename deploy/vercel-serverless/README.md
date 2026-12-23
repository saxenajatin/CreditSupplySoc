# Vercel serverless mode (API on Vercel, database on Supabase)

Not in use yet. Today the API and database run on the society PC behind a Cloudflare tunnel
(see `scripts/hosted.sh` and `docs/DEPLOYMENT_HOSTED.md`).

To move the API onto Vercel once the database is on Supabase:

1. Copy `api/index.js` and `vercel.json` from this folder to the repository root (replacing the tunnel `vercel.json`).
   `api/index.js` loads `apps/api/dist/serverless.js`; the paths in it are relative to the repository root.
2. In the Vercel project set the API environment variables (`DATABASE_URL` pooled on port 6543, `JWT_ACCESS_SECRET`,
   `FIELD_ENCRYPTION_KEY`, `NODE_ENV=production`, `TRUST_PROXY=true`, S3 storage …; see `.env.example`).
3. Deploy. PDFs use the Chromium build from `@sparticuz/chromium` automatically on Vercel.
