# Cooperative Credit & Supply Society Management System

A bilingual (English + ગુજરાતી) system for an Indian credit and supply co-operative society: an admin web app, agent and customer
Android apps (later phases), one NestJS API and one PostgreSQL database with double-entry accounting.

> **Status:** Phases 0–5 are implemented (foundation, financial engine, accounting kernel, backend platform, society configuration
> and users, member management). See [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md) for what comes next.
> Nothing in this repository claims legal, regulatory or accounting compliance. Configuration, the chart-of-accounts template and every
> calculation convention must be validated by the society's auditor and legal advisor before production use.

## Repository layout

| Path | What it is |
|---|---|
| `apps/api` | NestJS REST API (`/api/v1`, Swagger at `/api/docs` outside production) |
| `apps/admin-web` | React + Vite + Tailwind admin application |
| `packages/financial-engine` | Decimal-precise RD/FD/savings/loan/commission calculations (no I/O) |
| `packages/i18n` | English + Gujarati translations, terminology dictionary, formatters, missing-key checker |
| `packages/shared-validation` | Zod schemas shared by the API and the apps |
| `packages/shared-types` | Permission catalogue, error codes, approval actions |
| `database` | Prisma schema, migrations, stored procedures (`cssl_sp_*`), seeds, embedded PostgreSQL tooling |
| `docs` | Plan and binding development rules |

Every database object uses the `cssl_` prefix (`docs/DEVELOPMENT_RULES.md` §1).

## Prerequisites

- Node.js ≥ 22.12 and npm 10.
- Windows: Git for Windows (the repo's `.npmrc` runs npm scripts through Git Bash because the folder name contains `&`).
- For PDFs: Microsoft Edge (Windows default) or Chromium (`PDF_BROWSER_PATH`).
- No Docker is needed for development: a real PostgreSQL 17 runs embedded (`npm run db:start`).

## First run (local development)

```bash
npm install
cp .env.example .env            # then set JWT_ACCESS_SECRET, FIELD_ENCRYPTION_KEY, SEED_SUPERADMIN_PASSWORD (see comments)
npm run db:start                # terminal 1 – local PostgreSQL on 127.0.0.1:54329 (data in database/.pgdata)
npm run db:migrate              # apply migrations (tables, stored procedures, triggers, RLS lockdown)
npm run db:seed                 # roles, permissions, CoA template, number series + first Super Admin
npm run dev:api                 # terminal 2 – API on PORT (default 3000)
npm run dev:admin               # terminal 3 – admin web on http://localhost:5173 (proxies /api)
```

Sign in as `SEED_SUPERADMIN_USERNAME`. You will be asked to change the password and then to set up the society
(registration details, head office, first financial year). Next, configure **Administration → Policies → Membership rules**
(share face value, fees, age limits) — admissions are refused until the society's bylaw values are entered.

If ports are busy, set `PORT=3100` in `.env` and start the web app with `VITE_API_PROXY=http://127.0.0.1:3100`.

Demo data (clearly marked "DEMO", never for production): `SEED_PROFILE=demo DEMO_USER_PASSWORD=… npm run db:seed`.

## Supabase (deployment database)

Set `DATABASE_URL` to the pooled connection (port 6543, `?pgbouncer=true`) and `DIRECT_URL` to the direct connection (port 5432),
then `npm run db:migrate` and `npm run db:seed`. The last statement of every migration (`SELECT cssl_sp_lockdown()`) enables RLS with
no policies and revokes `anon`/`authenticated` access on every `cssl_` table and routine, so the public Supabase REST endpoint cannot
read financial data. Files go to S3-compatible storage (`STORAGE_DRIVER=s3`), never Supabase Storage.

## Quality gates

```bash
npm run ci              # build packages, i18n:check, typecheck, lint, all tests
npm run i18n:check      # every key present in en + gu, matching placeholders, no unknown keys in app code
npm run test -w @cssl/database   # accounting-kernel tests on a throw-away PostgreSQL
npm run test -w @cssl/api        # API integration tests (auth, RBAC, maker-checker, members, PDFs)
npm run migrate:check -w @cssl/database   # migrations == schema.prisma (no drift)
```

UI end-to-end test (needs the API and admin web running on a fresh or existing dev database):

```bash
cd apps/admin-web
BASE_URL=http://127.0.0.1:5173 ADMIN_PASSWORD=<super admin initial password> OUT=./e2e-out node e2e/admission-flow.e2e.mjs
```

## Key design rules (summary)

- Money is never a JavaScript `number`: `NUMERIC` in PostgreSQL, `decimal.js` in the API, strings over JSON, BigInt paise in the UI.
- All postings go through `cssl_sp_post_voucher`; posted vouchers, lines and ledger entries cannot be updated or deleted; corrections
  are reversals; closed periods reject postings; every voucher must balance (checked again at commit).
- Restricted operations use maker-checker with configurable levels by amount; the maker can never approve their own request.
- Every user-facing string, PDF label and error is translated; the API returns error codes, never English sentences.
# CreditSupplySoc
# CreditSupplySoc
# CreditSupplySoc
# CreditSupplySocLtd
# CreditSupplySoc
# CreditSupplySoc
