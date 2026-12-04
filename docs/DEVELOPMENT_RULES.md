# Development Rules — Cooperative Credit & Supply Society Management System

These rules are binding for every contributor (human or AI) on every app and package in this repo.
If a rule must be broken, record the reason in the PR description and get the owner's approval first.

---

## 1. Database naming — prefix `cssl_`

Every database object that we create starts with `cssl_` (lowercase).
We use lowercase because PostgreSQL folds unquoted identifiers to lowercase. A mixed-case `CSSL_` name
would have to be double-quoted in every raw SQL statement, stored procedure and report query.

| Object | Pattern | Example |
|---|---|---|
| Table | `cssl_<plural_snake_case>` | `cssl_members`, `cssl_rd_accounts`, `cssl_accounting_voucher_lines` |
| View | `cssl_vw_<name>` | `cssl_vw_trial_balance` |
| Materialized view | `cssl_mv_<name>` | `cssl_mv_daily_collection_summary` |
| State-changing routine ("SP") | `cssl_sp_<verb>_<noun>` | `cssl_sp_post_voucher`, `cssl_sp_reverse_voucher` |
| Read-only / pure function | `cssl_fn_<name>` | `cssl_fn_account_balance`, `cssl_fn_next_number` |
| Trigger | `cssl_trg_<table>_<purpose>` | `cssl_trg_ledger_entries_immutable` |
| Trigger function | `cssl_tf_<purpose>` | `cssl_tf_block_update_delete` |
| Sequence | `cssl_seq_<name>` | `cssl_seq_audit_log` |
| Enum type | `cssl_enum_<name>` | `cssl_enum_member_status` |
| Primary key | `cssl_pk_<table>` | `cssl_pk_members` |
| Foreign key | `cssl_fk_<table>_<column>` | `cssl_fk_rd_accounts_member_id` |
| Unique constraint | `cssl_uq_<table>_<columns>` | `cssl_uq_members_member_no` |
| Check constraint | `cssl_ck_<table>_<rule>` | `cssl_ck_voucher_lines_one_side` |
| Index | `cssl_idx_<table>_<columns>` | `cssl_idx_ledger_entries_account_id_value_date` |

- Do not create unprefixed objects (`members`, `users`, `post_voucher()`).
- Columns use `snake_case` and carry no prefix: `member_no`, `created_at`.
- Business dates end in `_date` (or are `effective_from`) and use `DATE`. Timestamps end in `_at` and use `TIMESTAMPTZ`. The API
  serialiser relies on this naming to render dates as `YYYY-MM-DD` without timezone shifts.
- Indexes and unique constraints are declared in `schema.prisma` (never only in SQL), otherwise Prisma would drop them as drift.
  CHECK constraints, triggers, functions and views live in `database/sql`.
- Prisma models use readable PascalCase names mapped to prefixed tables:
  `model Member { ... @@map("cssl_members") }`, and the same for enums (`@@map("cssl_enum_member_status")`).
- Primary keys: `id UUID DEFAULT gen_random_uuid()`. Foreign keys: `<entity>_id`.
- "SP" means a PostgreSQL routine. Routines that must return a value (such as a new voucher id) are written as
  `FUNCTION`s but still named `cssl_sp_*` when they change state.
- Stored procedures, triggers and views live in hand-written SQL migrations under `database/sql/`
  and are applied through Prisma migrations, so the deployed schema always comes from version control.

## 2. Database platform — Supabase

- The database is the Supabase Postgres project **shyamsparsh** (`qvpkxvaowqwtvfsxofaz`).
  Do not point the app at another project.
- The NestJS API is the **only** client of the database. Apps never call Supabase REST (PostgREST) directly.
- Every `cssl_` table has **Row Level Security enabled with no policies**, and access is revoked from the `anon` and
  `authenticated` roles. Otherwise the public Supabase REST endpoint would expose financial data.
- Do **not** use Supabase Storage. Files go to the S3-compatible store. Tables only hold `storage_key` plus metadata.
- `DATABASE_URL` uses the pooled connection (port 6543, `pgbouncer=true`) for runtime.
  `DIRECT_URL` uses the direct connection (port 5432) for migrations.
- Automated tests never run against the production database. They use a separate test database (see Open Decisions in the plan).
- Secrets (`service_role` key, DB passwords) live only in `.env` files that are never committed.

## 3. Money and numbers

- **Never use JavaScript `number` for money, rates or quantities in financial logic.** Use `Decimal` from `decimal.js`
  through the `@cssl/financial-engine` money helpers.
- DB types: amounts `NUMERIC(18,2)`, rates `NUMERIC(9,4)` (percent per annum), quantities `NUMERIC(18,3)`,
  intermediate stored values (for example accrued interest) `NUMERIC(20,6)` where needed.
- Prisma `Decimal` fields are converted to `decimal.js` at the boundary. Decimals cross the API as **strings**, never JSON numbers.
- Rounding mode and rounding unit (paise or rupee) come from scheme or society configuration. They are never hardcoded,
  and every rounding difference is booked to a configured rounding account.
- Amounts are stored as numbers and **never as formatted strings**. Formatting happens only at display time.

## 4. Dates and time

- Business dates (`value_date`, `due_date`, `maturity_date`) are `DATE`. Event times are `TIMESTAMPTZ` stored in UTC.
- The business timezone is a society setting (default `Asia/Kolkata`). "Today" for business purposes is always computed in that timezone.
- Every financial transaction carries both a `value_date` (business effect) and a `posted_at` (system time).
- Holidays, non-working days and collection weekdays come from calendar tables, never from code.

## 5. Accounting — non-negotiable

1. Every financial event produces exactly one balanced voucher: sum of debits = sum of credits, enforced in the DB
   (deferred constraint trigger) **and** in the service layer.
2. All postings go through `cssl_sp_post_voucher` inside one DB transaction together with the business-table update.
   Either both commit or neither does.
3. Posted vouchers, voucher lines and ledger entries are **immutable**. Triggers block `UPDATE` and `DELETE`.
4. Corrections use `cssl_sp_reverse_voucher` (a mirror voucher that links to the original) plus a fresh replacement voucher.
5. Ledger accounts come from **configurable accounting mappings** (product × transaction type × payment mode → debit/credit accounts).
   No GL account code appears in application code. If a mapping is missing, the posting fails (it does not default).
6. Postings into a closed or locked period or financial year are rejected by the DB unless a recorded, approved override exists.
7. Every business transaction row stores its `voucher_id`, and every voucher stores its `source_type` + `source_id`.
8. Opening balances are entered only through an opening-balance voucher, never by editing balances.
9. Balances shown anywhere are derived from the ledger (or from summary tables updated in the same transaction and
   reconciled nightly). Nobody can set them directly.

## 6. Transactions, concurrency and idempotency

- Every money-moving API endpoint requires an `Idempotency-Key` header (for mobile, the client transaction UUID).
  Keys are stored in `cssl_idempotency_keys` with a unique constraint. A replay returns the original response.
- Account-level operations lock the account row (`SELECT ... FOR UPDATE`) before computing balances.
- Number series (member no., account no., receipt no., voucher no.) are generated by `cssl_fn_next_number` under a row
  lock in the same transaction. The DB enforces uniqueness on all of them.
- Use `READ COMMITTED` plus explicit row locks by default, and `SERIALIZABLE` with retry for period/year closing.
- **No hard deletes** of financial records. Non-financial master data may be soft-deleted (`deleted_at`).
- Each record keeps `transaction_status` (pending/posted/reversed/failed) separate from `approval_status`
  (draft/submitted/approved/rejected).

## 7. Configuration over code

- Interest rates, penalties, grace periods, approval limits, commission slabs, TDS thresholds, late fees, minimum balances,
  rounding, numbering formats and asset-classification buckets are **data** (scheme or settings tables) with effective-dated history.
- Accounts snapshot the scheme terms they were opened under. A later scheme change never silently alters existing accounts.
- Demo seed data lives only in `database/seeds/demo/` and runs only with `SEED_PROFILE=demo`. Production seeds
  (`database/seeds/base/`) contain structure only (roles, permissions, base chart-of-accounts template, languages), never fake members or balances.

## 8. Authorization and maker-checker

- Every endpoint declares its permission: `@RequirePermission('loans.sanction')`. Branch scope is applied automatically to queries.
- Permissions can be limited by module, action, branch, amount ceiling and approval level.
- Restricted operations create a `cssl_approvals` request. The checker must be a different user from the maker, and the DB
  enforces `checker_id <> maker_id`.
- The Auditor role is read-only. Any write attempt is rejected and logged.
- Customers can only read their own data and submit requests. They can never change balances.

## 9. Security

- Passwords and PINs are hashed with Argon2id. Access JWTs last 15 minutes. Refresh tokens rotate, are stored hashed,
  and reuse detection revokes the whole session. A just-rotated token is accepted again only within
  `REFRESH_REUSE_GRACE_SECONDS` and only while its direct successor is unused (an aborted page reload); any other reuse is theft.
- The admin web keeps the access token in memory only; the refresh token is an httpOnly SameSite=Strict cookie and the refresh
  endpoint also requires the `X-Requested-With: cssl-admin` header (CSRF defence). Mobile apps receive the refresh token in the body.
- All input is validated with the **same shared Zod schemas** on the API (via `nestjs-zod` DTOs, which also feed Swagger) and on
  the clients. Database access goes through Prisma or
  parameterized `$queryRaw` only. String-concatenated SQL is forbidden.
- Aadhaar: store only the masked number (last 4 digits), plus a consent record, plus an encrypted reference if bylaws require the full number.
  Never log it. PAN and phone numbers are masked in lists and logs.
- KYC documents go to a private bucket with server-side encryption and are served only through short-lived signed URLs.
- Rate limits apply on auth, OTP and money endpoints. Helmet, strict CORS allow-list, HTTPS only.
- Every write is audit-logged (who, when, branch, IP/device, before/after) to `cssl_audit_logs`, which is append-only.

## 10. Bilingual (English + Gujarati)

- **No hardcoded user-facing text** in components, API error messages, PDFs or notifications. Always use translation keys.
- Translations live in `packages/i18n/locales/{en,gu}/<namespace>.json` with identical key trees.
  Financial terms come from `packages/i18n/terminology.json` so that every app uses the same words.
- The API returns error **codes plus params** (`{ code: 'LOAN.EXCEEDS_LIMIT', params: {...} }`), and clients translate them.
- CI fails if any key is missing in either language, if any value is empty, or if interpolation placeholders differ.
  Production builds do not silently fall back to English.
- Fonts: Noto Sans Gujarati (UI) and Noto Serif Gujarati (certificates), bundled in web, mobile and the PDF service.
- PDFs are rendered as HTML through headless Chromium, which shapes Gujarati conjuncts correctly. Each document supports
  `en`, `gu` and `en+gu` modes.
- Gujarati numerals (૦–૯) are a display setting only. Inputs accept both digit sets and are normalized to ASCII before validation.
- Changing language never changes stored values, calculations or report totals.

## 11. API conventions

- REST under `/api/v1`, with Swagger at `/api/docs`. Use plural resource nouns, and model actions as sub-resources
  (`POST /loan-accounts/:id/disbursements`).
- Standard envelope for lists: `{ data, page, pageSize, total }`. Errors use `{ code, message, params, traceId }`.
- Every endpoint has a DTO, a permission, an audit tag and Swagger docs before it is considered done.

## 12. Frontend and mobile

- Admin web: React + Vite + Tailwind, TanStack Query for server state, Zustand only for UI and session state.
- Mobile: Expo (React Native). Secrets go in `expo-secure-store`, and the offline queue goes in encrypted SQLite.
- **No placeholder UI.** Every button, form, table and menu item shipped must work end to end, or it is not shipped.
- Forms validate with shared Zod schemas, show translated errors, and disable double-submit.
- Offline collections (agent app): client UUID per transaction, an encrypted queue, retry with backoff, and server acknowledgment
  before showing "Posted". Digital payments are never shown as successful without server-side verification.

## 13. Testing and definition of done

A module is done only when **all** of these are true:
1. Migrations apply cleanly on an empty test DB, and `prisma migrate diff` shows no drift.
2. Financial-engine functions have unit tests with hand-verified golden values, and invariants have property tests.
3. API integration tests cover the happy path, validation, authorization (including branch scope and maker ≠ checker),
   idempotent replay, and the accounting effect (balanced voucher, correct accounts).
4. Admin and mobile screens are connected to real APIs, fully translated (en and gu), and checked at mobile width.
5. `lint`, `typecheck`, `test` and `i18n:check` all pass in CI.
6. Docs for the module are updated (workflow, accounting mapping, API).

Global accounting test suite (runs on every change):
total debit = total credit for every voucher; no source posts twice; reversal preserves the original;
closed periods reject postings; every product × transaction type has a mapping.

## 14. Compliance language

- Never describe the system or a report as "compliant", "statutory" or "RBI/Registrar approved" in UI, docs or code comments.
  Use "configurable template, subject to review by the society's auditor and legal advisor".
- Products that need specific legal authorization (gold loans, other collateral products, payment collection) stay disabled
  by a feature flag until the society enables them.

## 15. Windows / tooling notes

- The repo path contains `&`. `.npmrc` sets `script-shell` to Git Bash. Never call tools that spawn through `cmd.exe`
  (e.g. `dotenv-cli`, `cross-env` install scripts); prefer packages with prebuilt binaries (`@node-rs/argon2`) and spawn Node CLIs
  directly with `process.execPath` (see `database/scripts/embedded.ts`). Remove `.npmrc` in Linux/Docker builds.
- Tests never use Supabase: Jest global setup starts an embedded PostgreSQL and each test file gets its own database cloned
  from a migrated template.

## 16. Workflow

- Work phase by phase as set out in `docs/IMPLEMENTATION_PLAN.md`. A phase must meet its exit criteria before the next starts.
- Small, reviewable commits. Do not commit `.env`, keys, or real member data.
- Each phase ends with a short status note: what was built, test results, known gaps.
