# Implementation Plan — Cooperative Credit & Supply Society Management System

Status: **Phases 0–5 complete (2026-11-30)** · Rules: see `docs/DEVELOPMENT_RULES.md`

## Progress

| Phase | Status | Evidence |
|---|---|---|
| 0 Foundation | Done | npm workspaces monorepo, shared configs, ESLint, i18n checker, embedded PostgreSQL tooling, `.env.example` |
| 1 Financial engine | Done | 130 tests, 99.9 % line coverage; conventions for the accountant to confirm are listed in `packages/financial-engine/README.md` |
| 2 Schema + accounting kernel | Done | 24 DB tests: balance, duplicate posting (incl. concurrency), immutability, reversal, period/FY lock, mapping resolution, number series concurrency, maker≠checker, RLS, `cssl_` prefix |
| 3 Backend platform | Done | Auth (lockout, forced change, refresh rotation + reuse detection + grace), RBAC (branch / amount / level / read-only), maker-checker engine, idempotency, audit, files (S3/local), PDF (Chromium + Noto Gujarati), job queue |
| 4 Society config, users, admin shell | Done | Setup wizard, society profile, languages, branches, FY & period locking, policies (versioned), number series, holidays, users, roles matrix, login history, activity log, approvals inbox, CoA, mappings, bank accounts, vouchers + reversal requests, dashboard |
| 5 Members | Done | Registration with configurable duplicate checks, Aadhaar consent + masking, nominees, KYC (verifier ≠ uploader), admission via approval with balanced voucher, share additional/refund, suspend/reactivate/transfer/close/deceased, member ledger, ID card / certificate / statement PDFs (en, gu, en+gu) |

Test totals at hand-off: financial engine 130, i18n 11, shared-validation 9, database 24, API 44 (incl. 9 PDF), admin unit 3, UI E2E admission flow (Playwright, en + gu).

### Decisions taken during Phases 0–5
- **Package manager:** npm workspaces (no pnpm/Turborepo needed yet).
- **Test DB:** embedded PostgreSQL 17 (no Docker, never Supabase).
- **Redis:** optional; jobs run in-process when `REDIS_URL` is unset (development only).
- **File storage:** a `local` driver for development, `s3` in production (enforced by env validation).
- **Guarantors** are modelled with loans (Phase 9): a guarantor stands for a specific loan, not for a membership.
- **Admission money** is collected and posted when the application is approved, never before.

### Known gaps / follow-ups
- Voucher narrations are stored in English (they are ledger records, not UI labels); bilingual narration templates are planned for Phase 11.
- Native browser date pickers follow the browser locale; displayed dates follow the society's date format.
- Member closure checks only share capital today; Phases 6–9 add savings/RD/FD/loan balance checks through `assertNoOpenBalances`.
- `.npmrc` (Git Bash script shell) is Windows-specific; renaming the folder to remove `&` is still recommended.

---

## 1. Approach

- **Engine and ledger first.** The financial calculation engine and the double-entry kernel are built and tested before any product module.
  Every later module reuses them.
- **Vertical slices.** Each business module is delivered end to end (schema → SPs → API → admin screens → tests → docs)
  before the next one starts. No module is left half-wired.
- **Bilingual from day one.** The i18n package and its missing-key check exist before the first screen,
  so no module has to be translated retroactively.
- **Mobile after core.** The agent and customer apps come after the products they operate on exist and are tested on the server.

## 2. Workspace findings (2026-11-30)

| Item | Finding | Impact |
|---|---|---|
| Repo | Empty except `.cursor/rules/supabase-data.mdc` | Greenfield. The Cursor rule is updated to the `cssl_` prefix. |
| Node | v22.14.0, npm 10.9.2 | OK. pnpm is enabled through `corepack`. |
| Git | Not initialised | `git init` happens in Phase 0. |
| Docker / psql | Not installed | Supabase is the database. Redis and the test DB need a decision (see §6). |
| Path | `D:\Jatin\Projects\Credit&SupplySoc` contains `&` | `&` breaks some npm/cmd scripts on Windows. Every script is tested on Windows. Renaming the folder (e.g. `CreditSupplySoc`) is recommended. |

## 3. Monorepo layout

```
/apps
  /api               NestJS backend (REST + Swagger, BullMQ workers, PDF service)
  /admin-web         React + Vite + Tailwind
  /agent-mobile      Expo React Native (offline collection)
  /customer-mobile   Expo React Native
/packages
  /shared-types      DTO/response types shared by all apps
  /shared-validation Zod schemas (client and server), digit normalization
  /financial-engine  Pure decimal-based calculation engine (no I/O)
  /api-client        Typed API client + TanStack Query hooks
  /ui-components     Web component library (Tailwind)
  /i18n              locales/{en,gu}/*.json, terminology.json, formatters, key-parity checker
/database
  /prisma            schema.prisma, migrations
  /sql               cssl_sp_*, cssl_fn_*, triggers, views (applied through migrations)
  /seeds/base        production-safe structure seeds
  /seeds/demo        clearly marked demo data (SEED_PROFILE=demo only)
/docs  /scripts
```
Tooling: pnpm workspaces + Turborepo, TypeScript strict, ESLint, Prettier, Jest, Playwright, fast-check.

---

## 4. Phases

Each phase lists **deliverables** and **exit criteria**. A phase starts only after the previous one meets its exit criteria.

### Phase 0 — Foundation
- Git repo, pnpm + Turborepo monorepo, shared tsconfig, ESLint and Prettier, `.env.example` for each app.
- Prisma connected to Supabase (`DATABASE_URL` pooled, `DIRECT_URL` direct). Baseline migration: `pgcrypto` extension,
  the RLS lock-down helper that enables RLS and revokes `anon`/`authenticated` on every `cssl_` table.
- `packages/i18n` skeleton (en/gu namespaces, terminology dictionary, `i18n:check` script with a Jest test).
- `packages/financial-engine` skeleton with the Decimal money type.
- CI script (`lint`, `typecheck`, `test`, `i18n:check`).
- **Exit:** `pnpm install && pnpm ci` passes on Windows. The baseline migration applies to the test DB and to Supabase.

### Phase 1 — Financial calculation engine (`packages/financial-engine`)
- Money and rounding (configurable mode and unit), day-count conventions (Actual/365, Actual/Actual, 30/360).
- Calendar: holidays, non-working days, weekly collection days, month-end clamping, next/previous working day rules.
- **RD:** due-date generation (daily/weekly/monthly), installment status, advance and partial policy, late fee rules,
  interest (simple / quarterly compounding / product-based, per scheme), maturity amount, premature closure.
- **FD:** simple and compound interest at any frequency, cumulative and non-cumulative, payout schedule, premature penalty rules, TDS calculation hook.
- **Savings:** daily-product and minimum-balance interest methods.
- **Loans:** flat, reducing balance, fixed EMI; daily/weekly/monthly schedules; principal/interest split; part payment
  (reduce tenure or EMI); foreclosure; overdue and penal interest; configurable asset-classification buckets; payment allocation order.
- **Commission:** fixed, percentage, product-wise, collection-based, slabs.
- **Exit:** ≥95% line coverage, golden test vectors verified by hand or spreadsheet, property tests (schedule principal sum =
  loan amount; no negative balances; rounding residue ≤ one unit).

### Phase 2 — Core schema and accounting kernel (rules Phase 11, Phase 18)
- Tables: `cssl_societies`, `cssl_branches`, `cssl_financial_years`, `cssl_accounting_periods`, `cssl_system_settings`,
  `cssl_number_series`, `cssl_account_groups`, `cssl_chart_of_accounts`, `cssl_accounting_mappings`,
  `cssl_accounting_vouchers`, `cssl_accounting_voucher_lines`, `cssl_ledger_entries`, `cssl_idempotency_keys`,
  `cssl_audit_logs`, `cssl_approvals`.
- SPs/functions: `cssl_sp_post_voucher`, `cssl_sp_reverse_voucher`, `cssl_fn_next_number`, `cssl_fn_account_balance`,
  `cssl_fn_resolve_mapping`.
- Triggers: balanced-voucher check (deferred), immutability on posted rows, period-lock check, audit capture.
- **Exit:** DB-level tests prove: an unbalanced voucher is rejected; double posting of the same source is rejected; a reversal links to the original and nets to zero;
  a closed period rejects posting; an update or delete of a posted line is rejected.

### Phase 3 — Backend platform
- NestJS modules: config, Prisma, auth (staff login, customer OTP, PIN; JWT plus rotating refresh with reuse detection),
  sessions and devices, RBAC guard (module, action, branch, amount, approval level), maker-checker service,
  idempotency interceptor, audit interceptor, rate limiting, Helmet/CORS, error codes with i18n params, Swagger.
- Infrastructure services: S3 file storage (signed URLs), BullMQ queues, PDF service (HTML → Chromium, Noto Gujarati fonts),
  Excel export (exceljs), notification dispatcher interface.
- **Exit:** auth, RBAC, idempotency and maker ≠ checker integration tests pass. A sample bilingual PDF renders Gujarati correctly.

### Phase 4 — Society configuration, users and roles, admin shell (rules Phases 2, 3, 14 shell)
- APIs and screens: society profile, branches, financial years, numbering, membership/deposit/loan policy settings, holiday calendars,
  language settings (default language, enabled languages, numerals, document and notification language), roles and permissions matrix,
  users, login history, activity log, approval inbox.
- Admin web shell: login with language switch, sidebar, top bar, branch and FY selectors, global search, notifications bell, profile.
- Base seeds: roles, permissions, default CoA template, languages.
- **Exit:** a Society Admin can configure the society and create users with scoped permissions. The UI works fully in en and gu.

### Phase 5 — Member management (rules Phase 4)
- Registration (configurable duplicate checks), member numbers, photo and KYC upload, Aadhaar consent and masking, nominees,
  guarantors, share capital and membership fee (posted to the ledger), admission approval, status changes (transfer,
  suspension, closure), document expiry tracking, member ledger and passbook, ID card and certificate PDFs.
- **Exit:** a member is admitted through maker-checker. Share capital posts a balanced voucher. The PDFs render in en, gu and bilingual.

### Phase 6 — Savings accounts (rules Phase 7)
- Scheme master, opening, deposit, withdrawal, minimum balance, limits, freeze/unfreeze, closure, interest accrual and posting (BullMQ job),
  statement and passbook PDFs, maker-checker for restricted transactions.
- **Exit:** concurrent withdrawals cannot overdraw (lock test). Interest posting balances and is idempotent per period.

### Phase 7 — Recurring deposits (rules Phase 5)
- Daily, weekly and monthly scheme masters with independent rules; account opening; installment schedule; collection posting;
  late fees; advance and partial installments; missed and default tracking; maturity, premature closure and renewal; agent assignment;
  passbook and certificate PDFs.
- **Exit:** engine-driven schedules match golden tests for each RD type, including holidays and month-end. All postings balance.

### Phase 8 — Fixed deposits (rules Phase 6)
- Scheme master, opening, cumulative and non-cumulative, interest accrual and payout schedule, TDS (configurable, Form 15G/H flag),
  premature closure with penalty, renewal, maturity reminders, FD receipt PDF, interest payable report.
- **Exit:** interest and maturity match engine golden values. TDS posts to the TDS payable account. Renewals preserve history.

### Phase 9 — Loans (rules Phase 8)
- Loan products (feature flag for collateral and gold products), application, eligibility, document verification, credit assessment,
  recommendation, multi-level approval, sanction letter, agreement, disbursement, schedule generation,
  repayment with allocation order, part payment, foreclosure, overdue and penal jobs, asset classification, guarantor and security
  registers, closure certificate.
- **Exit:** a full lifecycle E2E test passes with the expected vouchers at each step. The overdue job is idempotent.

### Phase 10 — Agents, collections, settlement and commission (rules Phases 9 admin, 13 commission)
- Agent master, areas, customer/account allocation, targets, attendance; collection API (cash and verified digital) with idempotent
  client IDs; receipts with QR verification endpoint; agent clearing account; end-of-day settlement with shortage/excess;
  commission rules, accrual, approval, payment voucher.
- **Exit:** collections post to agent clearing. Settlement clears it with zero residue or a recorded shortage/excess. Duplicate client IDs never double post.

### Phase 11 — Accounting books and closing (rules Phase 11)
- Manual vouchers (journal, receipt, payment, contra) with maker-checker, opening balances, day book, cash book, bank book, GL,
  member and branch ledgers, trial balance, P&L, balance sheet, cash flow, bank accounts and reconciliation (statement import),
  branch day-close, period lock, financial year closing with carry-forward.
- **Exit:** the trial balance always balances. FY close is repeatable on a copy and blocks further postings.

### Phase 12 — Credit and supply / inventory (rules Phase 12)
- Product, category, UoM, tax config, suppliers, purchase order → GRN → purchase invoice/return, sales (cash, credit, member),
  sales return, stock transfer, damaged goods, branch inventory, valuation method (configurable: weighted average or FIFO),
  reorder alerts, vendor and customer ledgers. All movements post to the ledger.
- **Exit:** the stock value in the inventory sub-ledger equals the GL inventory balance (reconciliation test).

### Phase 13 — Employees and payroll (rules Phase 13)
- Employees, departments, attendance, leave, salary structure, payroll run with approval, payslip PDF, salary payment voucher.
- **Exit:** a payroll run posts balanced salary expense and payable vouchers. Payslips render in en and gu.

### Phase 14 — Agent mobile app (rules Phase 9 mobile)
- Login, PIN/biometric, language switch, dashboard, assigned customers, today's list, RD/loan/savings collection, multi-account collection,
  receipt (share/print), signature capture, history, pending list, daily report, commission, EOD settlement, search.
- Offline: encrypted SQLite queue, client UUIDs, retry with backoff, pending/synced/failed views, conflict handling, server acknowledgment.
- **Exit:** airplane-mode E2E test: collect offline, then sync, with no duplicates. Unverified digital payments stay "pending".
  Signed release APK and AAB build.

### Phase 15 — Customer mobile app (rules Phase 10)
- Splash, onboarding, OTP login, PIN/biometric, dashboard, profile and KYC, RD/FD/savings/loan accounts, schedules, statements,
  receipts, maturity, notifications, service requests, loan application, support, change PIN, language.
- Online payment is behind a feature flag and requires gateway integration with server-side verification.
- **Exit:** read-only financial views verified against the API. Release APK and AAB build.

### Phase 16 — Notifications (rules Phase 16)
- Template store (en/gu per channel), event triggers, BullMQ scheduling, provider adapters (FCM, SMS, email, WhatsApp via an authorized BSP),
  delivery log, user/society language preference.
- **Exit:** every listed event renders in en and gu for every channel. Provider failures retry and are logged.

### Phase 17 — Dashboards and reports (rules Phases 14, 15)
- KPI dashboard with branch comparison charts; all registers and reports from the requirement list with date, branch, agent,
  member and account filters; PDF, Excel and print layouts in en, gu and bilingual; configurable statutory report templates.
- **Exit:** report totals reconcile with the trial balance in automated tests. Gujarati survives Excel and PDF round trips.

### Phase 18 — Hardening, E2E, documentation and deployment (rules Phases 17, 19, 20)
- Security review, Playwright E2E for the major workflows, load test on posting endpoints, bilingual acceptance suite.
- Docs: README, SYSTEM_ARCHITECTURE, DATABASE_SCHEMA, API_DOCUMENTATION, BUSINESS_WORKFLOWS, ACCOUNTING_RULES,
  SECURITY_GUIDELINES, DEPLOYMENT_GUIDE, TESTING_GUIDE.
- Dockerfiles, environment examples, migrate and seed commands, backup and restore runbook (Supabase PITR plus logical dumps), EAS build configuration.
- **Exit:** a clean deploy from the docs on a fresh environment, and every acceptance criterion in the requirement (including bilingual) is ticked.

---

## 5. Data-flow for every money movement (applies to Phases 5–13)

```
Client → API (DTO validation, permission, branch scope, Idempotency-Key)
       → Service: lock account row → financial-engine calculation → approval check (maker-checker if restricted)
       → DB transaction: business row insert/update + cssl_sp_post_voucher(mapping-resolved lines)
       → commit → audit log → enqueue notification/receipt PDF
```

## 6. Open decisions (needed before or during Phase 0)

| # | Decision | Recommendation |
|---|---|---|
| 1 | **Test database:** automated tests must not touch production Supabase. | A second Supabase project (e.g. `shyamsparsh-test`) or local PostgreSQL 16. |
| 2 | **Redis** for BullMQ. It is not installed locally. | Memurai or Redis in WSL for development, and managed Redis (e.g. Upstash) for production. |
| 3 | **S3-compatible storage** provider. | Cloudflare R2, AWS S3 (ap-south-1) or MinIO. Keep the data in India if the society requires it. |
| 4 | SMS, WhatsApp, email and payment gateway providers. | Choose DLT-registered SMS and an authorized WhatsApp BSP later. Adapters are built in Phase 16. |
| 5 | Folder name contains `&`. | Rename to `CreditSupplySoc` before Phase 0 to avoid Windows script issues. |
| 6 | Chart-of-accounts template, interest methods and bylaws. | The society's accountant supplies or validates them. The system ships a configurable template only. |

## 7. Not claimed

This system will provide configurable rules and report templates. It does not, by itself, guarantee compliance with the
Gujarat Co-operative Societies Act, the Income Tax Act (TDS), GST or any other regulation. Configuration must be validated by the
society's auditor and legal advisor before production use.
