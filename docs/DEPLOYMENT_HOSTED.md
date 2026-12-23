# Hosted test deployment (Vercel + Supabase)

A **staging** deployment for testing with real devices over the internet. Not for real member data yet.

```
phone apps / browser ──HTTPS──> https://creditsupply.vercel.app        (Vercel project "creditsupply", region bom1)
                                  ├─ /            admin web (static, apps/admin-web/dist)
                                  └─ /api/*       NestJS API as one serverless function (api/index.js)
                                                    └─> Supabase Postgres, project "shyamsparsh" (ap-south-1)
```

- One address for the admin web and the API, so the `SameSite=Strict` refresh cookie works. The mobile apps are built
  with `EXPO_PUBLIC_API_URL=https://creditsupply.vercel.app/api/v1`.
- The Supabase database is shared with other applications (`Samaj_`, `AMVS_`, `ecom_` … tables). Every object of
  this system starts with `cssl_`; `cssl_sp_lockdown()` revokes them from `anon` / `authenticated` and enables RLS,
  so the Supabase Data API cannot read them. Only the API (table owner) can.
- Staging mode (`DEPLOY_STAGE=staging`): customer OTP is the fixed test code (1234) and uploaded files go to the
  function's `/tmp`, which is **lost** when the function restarts. Real use needs S3-compatible storage and an OTP
  provider (see below).
- PDFs are rendered with the Chromium build from `@sparticuz/chromium` (first PDF after a cold start ~6 s).
- No PC needs to be on.

## Deploy a new version

From the repository root (Git Bash), after `npm run ci` passes:

```bash
vercel deploy --prod                   # builds on Vercel and goes live (about 3 minutes)
```

Git pushes do **not** deploy (`git.deploymentEnabled: false` in `vercel.json`). To check a build before it goes live:
`vercel deploy --prod --skip-domain`, test it with `vercel curl /api/v1/health --deployment <url>`, then
`vercel promote <url>`. To undo a bad release: `vercel rollback`.

## Database changes

Migrations run from this PC against Supabase (session pooler, port 5432):

```bash
U=$(grep '^SUPABASE_DIRECT_URL=' .env | cut -d= -f2-)
DATABASE_URL="$U" DIRECT_URL="$U" npm run db:migrate
```

Supabase needed a one-time `_prisma_migrations` table created by hand, because Prisma refuses to start migrating a
schema that already holds other applications' tables (P3005).

## Configuration

- `.env` (git-ignored): `SUPABASE_DATABASE_URL` (transaction pooler, 6543, `pgbouncer=true&connection_limit=1`) and
  `SUPABASE_DIRECT_URL` (session pooler, 5432). The `@` in the password is written `%40`.
- Vercel → Project → Settings → Environment Variables (Production): `DATABASE_URL`, `DIRECT_URL`,
  `JWT_ACCESS_SECRET`, `FIELD_ENCRYPTION_KEY` (must stay the same: data is encrypted with it), `DEPLOY_STAGE`,
  `STORAGE_DRIVER`, `STORAGE_LOCAL_DIR`, `OTP_PROVIDER`, `OTP_FIXED_CODE`, `TRUST_PROXY`, `API_PUBLIC_URL`,
  `CORS_ORIGINS`, `RECEIPT_VERIFY_URL`. Do **not** set `NODE_ENV` there (the build would skip its dev tools); the
  function defaults it to `production`.
- `.vercelignore` keeps `.env`, `storage/`, keys and the Windows-only `.npmrc` off Vercel.

## Moving to real production

1. S3-compatible storage (e.g. Cloudflare R2): `STORAGE_DRIVER=s3` and the `S3_*` variables.
2. An SMS OTP provider (Phase 16), then remove `OTP_PROVIDER=fixed`.
3. Remove `DEPLOY_STAGE=staging`.
4. Long background jobs: `REDIS_URL` with a worker outside Vercel, since a function stops when its request ends.

## Fallback: run from this PC (`scripts/hosted.sh --fallback`)

`deploy/vercel-tunnel/` and `scripts/hosted.sh` run the API and the **local** database on this PC behind a
Cloudflare quick tunnel and point the Vercel site at it. The local database is an old copy (taken 2026-12-23), so
use it only on purpose.
