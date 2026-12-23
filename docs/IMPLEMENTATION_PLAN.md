# Implementation Plan — Cooperative Credit & Supply Society Management System

Status: **Phases 0–11 complete (2026-12-03)** · **Phases 14 (agent app) and 15 (customer app) built, device run and signed builds pending** · **Phase 17 (dashboards and reports) complete (2026-12-04)** · **Phases 12 (inventory), 13 (payroll) and 16 (notifications) on hold** · Rules: see `docs/DEVELOPMENT_RULES.md`

## Progress

| Phase | Status | Evidence |
|---|---|---|
| 0 Foundation | Done | npm workspaces monorepo, shared configs, ESLint, i18n checker, embedded PostgreSQL tooling, `.env.example` |
| 1 Financial engine | Done | 130 tests, 99.9 % line coverage; conventions for the accountant to confirm are listed in `packages/financial-engine/README.md` |
| 2 Schema + accounting kernel | Done | 24 DB tests: balance, duplicate posting (incl. concurrency), immutability, reversal, period/FY lock, mapping resolution, number series concurrency, maker≠checker, RLS, `cssl_` prefix |
| 3 Backend platform | Done | Auth (lockout, forced change, refresh rotation + reuse detection + grace), RBAC (branch / amount / level / read-only), maker-checker engine, idempotency, audit, files (S3/local), PDF (Chromium + Noto Gujarati), job queue |
| 4 Society config, users, admin shell | Done | Setup wizard, society profile, languages, branches, FY & period locking, policies (versioned), number series, holidays, users, roles matrix, login history, activity log, approvals inbox, CoA, mappings, bank accounts, vouchers + reversal requests, dashboard |
| 5 Members | Done | Registration with configurable duplicate checks, Aadhaar consent + masking, nominees, KYC (verifier ≠ uploader), admission via approval with balanced voucher, share additional/refund, suspend/reactivate/transfer/close/deceased, member ledger, ID card / certificate / statement PDFs (en, gu, en+gu) |
| 6 Savings | Done | Scheme master (terms snapshot per account), opening / large withdrawal / freeze-unfreeze / closure through maker-checker, deposits and limits, row-locked withdrawals + DB `balance >= 0` check, interest job (BullMQ) idempotent per period, accrued-interest report, statement and passbook PDFs (en, gu, en+gu), member closure blocked while savings are open. See `docs/modules/SAVINGS.md` |
| 7 Recurring deposits | Done | Daily / weekly / monthly scheme masters; engine-generated schedules on the branch calendar (weekly offs, society and branch holidays, working-day overrides) stored and locked; opening via maker-checker with live schedule preview; collections with advance / partial rules and late fees as separate income; missed / default tracking and maturity marking (status job, BullMQ); maturity and premature closure (lock-in, reduced / fixed rate, penalty) via maker-checker with renewal; agent assignment; passbook and certificate PDFs (en, gu, en+gu). Golden schedules for each type incl. holidays and month end; all postings balance. See `docs/modules/RD.md` |
| 8 Fixed deposits | Done | Scheme master with tenure rate slabs and senior-citizen extra (terms snapshot per account); opening via maker-checker with live plan preview; cumulative and non-cumulative deposits with an engine payout schedule stored and locked; processing job (BullMQ) posts due payouts and marks maturity, idempotent per payout; interest payment from interest payable; TDS from an effective-dated `tds.policy` setting (financial-year aggregate, threshold, no-PAN rate, Form 15G/15H per member and year) credited to TDS payable 2201; maturity and premature closure (lock-in, completed-tenure slab rate, penalty, excess-interest recovery) via maker-checker; renewal in the same approval linked by `renewed_from_id`; maturity register, interest payable report, FD receipt PDF (en, gu, en+gu); dashboard KPI. Golden values match the engine; all postings balance and reconcile to the ledger. See `docs/modules/FD.md` |
| 9 Loans | Done | Product master (personal, secured, gold; collateral and gold behind the `loan.features` flags, off by default) with terms snapshot per loan; application with live preview, configurable eligibility checks, guarantors, securities, documents (verifier ≠ uploader), credit assessment; recommendation → multi-level sanction via maker-checker; sanction letter and agreement PDFs; disbursement via maker-checker with fee + tax and an engine schedule stored and locked; repayment with the product allocation order and advance, part payment (new schedule revision), charges, foreclosure quote and foreclosure via maker-checker; overdue job (BullMQ) with DPD, penal interest, advance adjustment, configurable asset classification and daily snapshot, idempotent; overdue/classification, guarantor and security registers; closure certificate; member closure blocked by open loans and active guarantees. Full lifecycle E2E with the expected voucher at each step. See `docs/modules/LOANS.md` |
| 10 Agents and collections | Done | Agent master (one per field-agent user), areas, RD/loan/savings allocation with history (RD agent assignments imported and kept in sync), monthly targets, attendance with check-in/out; collections with idempotent client IDs (unique in the DB, replay returns the original); cash posts at once to agent clearing 1301 per agent, digital (behind the `agent.features` flag, off by default) waits for verification by someone other than the maker or agent; append-only collection rows; receipt PDF with a QR code and a throttled public verification endpoint with masked data; end-of-day settlement via maker-checker clearing 1301 with shortage 1302 / excess 2301 per agent; commission plans (fixed, percent, flat/incremental slabs, per account type, caps) computed monthly by the engine, accrued on approval (5201 / 2302) and paid with optional shortage recovery; clearing and commission reconciliation views, cash position, collection summary and target reports. See `docs/modules/AGENTS.md` |
| 11 Accounting books and closing | Done | Manual vouchers (journal, receipt, payment, contra) via maker-checker with type rules (cash/bank sides, bank of the branch, manual-posting flag), opening balances on the first FY day; day book, cash book, bank book, general ledger with running balance (branch ledger = branch filter, member ledger from Phase 5); trial balance, P&L, balance sheet and direct cash flow, each with a balanced / reconciles check; bank statement CSV import (row hash de-duplication), auto and manual matching, reconciliation statement; branch day close (counted cash = book cash) enforced by a DB trigger with advisory locks, society-wide reopen with reason; year-end closing preview (real routine, rolled back) and close via maker-checker: per-branch closing vouchers to 3201, immutable opening balances for the next year cross-checked by a view, periods locked and every later posting refused. See `docs/modules/ACCOUNTING.md` |
| 14 Agent mobile app | Built; device run + signed build pending | Expo SDK 58 app: PIN/fingerprint, en/gu, dashboard, customers due today, multi-account collection with signature, encrypted SQLite queue with client UUIDs, backoff, waiting/sent/refused views, correct-and-resend, receipts shared or printed only after the server posts, history, daily report, settlement, commission. Offline-then-sync E2E with the real engine against the API: no duplicates, digital stays pending. Thermal-roll (58/80 mm) receipts. Run on an Android emulator (2026-12-04): airplane-mode collection, app restart with the server down, then sync with no duplicates. Not yet run on a physical phone; no signed APK/AAB yet (local signed build scripts ready). See `docs/modules/AGENT_MOBILE.md` |
| 15 Customer mobile app | Built; device run + signed build pending | Expo SDK 58 app: onboarding, OTP sign-in, PIN/fingerprint, en/gu, home totals and warnings, savings/RD/FD/loan details with schedules, transactions and PDFs, share capital, agent receipts, maturities, member statement PDF, profile and masked KYC, self-service nominees and photo (society setting), service requests (support, complaint, closure, statement copy) with a staff inbox in the admin web, help and contact. Loans view-only; no online payment; no notifications (Phase 16 on hold). Read-only views reuse the staff services and are asserted equal to the staff views in 25 API tests. Not yet run on a phone; no signed APK/AAB yet; production sign-in needs an SMS OTP provider. See `docs/modules/CUSTOMER_MOBILE.md` |
| 17 Dashboards and reports | Done | KPI dashboard with branch comparison charts and table; reports hub with 17 registers, books and statements (member, share, savings, RD, FD, deposit summary, maturity, loan register/portfolio/overdue, agent collections, day book, cash book, general ledger, trial balance, I&E, balance sheet) filtered by period/date, branch, agent, member, account, product and status; print, PDF, Excel and CSV in en, gu and bilingual; versioned report templates (balance or movement, by account group/account, with totals), configurable and subject to review by the society's auditor and legal advisor. 19 API tests reconcile register and template totals with the trial balance (total, per branch, mid-period) and round-trip Gujarati through Excel, CSV and PDF. See `docs/modules/REPORTS.md` |

Test totals at hand-off (Phase 17): API 268 (incl. 19 reports), admin unit 12; others as below.
Test totals at hand-off (Phase 15): financial engine 130, i18n 11, shared-validation 21, database 24, agent-sync 17, agent app 5, customer app 10, API 242 (incl. 25 customer app, 10 agent mobile sync, 20 accounting books and closing, 20 agents, 16 loans, 35 FD, 38 RD, 34 savings, 12 PDF), admin unit 10 (incl. 3 bank CSV parser), UI E2E admission flow (Playwright, en + gu). FD, loan, agent and Phase 11 accounting screens were not checked in a browser (see the phase notes below).

### Decisions taken during Phases 0–7
- **Package manager:** npm workspaces (no pnpm/Turborepo needed yet).
- **Test DB:** embedded PostgreSQL 17 (no Docker, never Supabase).
- **Redis:** optional; jobs run in-process when `REDIS_URL` is unset (development only).
- **File storage:** a `local` driver for development, `s3` in production (enforced by env validation).
- **Guarantors** are modelled with loans (Phase 9): a guarantor stands for a specific loan, not for a membership.
- **Admission money** is collected and posted when the application is approved, never before.
- **Savings terms** are stored as validated JSON on the scheme and copied to the account at opening; scheme edits only affect new accounts.
- **Savings balance** is a summary column updated in the same transaction as the voucher; `cssl_vw_savings_balance_mismatches` reconciles it with the ledger.
- **Interest accrual** is computed live (account page, accrued report). Period-end provisioning vouchers are part of Phase 11 closing.
- **Closure interest** is paid even when below the posting threshold (it cannot be carried forward).
- **Approval policies**: an action with no configured policy needs one checker (fail safe for databases seeded before a release).
- **RD schedules** are generated once from the branch calendar when the opening is requested and never move afterwards (DB trigger); holidays declared later do not shift existing schedules.
- **RD late fees** become payable when the late installment is paid; fees building up on unpaid installments are shown, not charged. Uncollected payable fees are deducted at closure unless waived in the request.
- **RD maturity** interest runs on the collections actually received, each from its own date to the maturity date; no interest after maturity. The ACTIVE → MATURED move is made by the status job only, so late entry of collections dated before maturity still works.
- **RD agents** are staff users with the FIELD_AGENT role until the agent master of Phase 10 exists.
- **Base seed is additive**: new permissions are granted to system roles that have them by default; new default mappings (and their template accounts) are added when not yet mapped.

### Known gaps / follow-ups
- Voucher narrations are stored in English (they are ledger records, not UI labels); bilingual narration templates were not done in Phase 11 and remain open.
- Period-end interest provisioning vouchers (savings, RD, FD, loan accruals) were not built in Phase 11; interest is still recognised as described for each module.
- Accounting: the cash-flow category per account group is seeded but has no screen; approval execution is not SERIALIZABLE (the FY close relies on row locks and one closing row per year); books export to PDF, Excel and CSV from the reports hub (Phase 17); the cash flow statement and bank reconciliation remain print-only.
- Native browser date pickers follow the browser locale; displayed dates follow the society's date format.
- Member closure checks share capital, savings, RD, FD, open loans and active loan guarantees through `assertNoOpenBalances` (done in Phases 8–9).
- Loans: interest, penal interest and charges are recognised on a cash basis; accrued-interest provisioning on loans belongs to Phase 11 closing. Posted loan transactions are corrected only by a reversal flow still to be built (same as savings). The overdue job is started manually until a scheduler exists.
- RD: renewal opens the new RD without moving money; transferring maturity proceeds into the new RD or a savings account needs an internal-transfer posting (later). No post-maturity interest and no RD loan/lien yet.
- RD: collections are counter collections; agent field collection, receipts and settlement come in Phase 10. Posted RD collections are corrected only by a reversal flow still to be built (same as savings).
- RD/savings jobs are started manually; a scheduler (nightly status refresh) is still to be added.
- Savings: a scheme rate change does not re-price existing accounts (terms snapshot). An approved bulk re-pricing action is still to be designed with the accountant.
- Savings: no service charges (e.g. minimum-balance penalty) and no dormancy marking yet; both need fee mappings and society rules first.
- Savings: posted savings transactions are corrected only by a new transaction; a reversal flow tied to the source module is still to be built (manual voucher reversal refuses business vouchers by design).
- Accrued-interest report computes per account on request; fine for a society's size, but it should move to a nightly snapshot before very large volumes.
- The `@cssl/database` package `build` script fails (rootDir vs workspace path mapping) and emits stray files into `packages/*/src`; it is not part of `npm run ci`. Pre-existing, not fixed in Phase 6.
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
- **Status (2026-12-02): done.**
  - **Golden values:** the preview and opened plans match the engine golden values: cumulative 107,185.90; quarterly payouts 1,745.21, 1,764.38, 1,764.38 and 1,726.03; periodic monthly 583.33 with a final 583.37; premature closure 2,479.45; recovery 890.42.
  - **TDS:** 4,500 on 45,000 of interest is credited to 2201, and a Form 15G stops it.
  - **Renewal:** creates a new account linked by a unique `renewed_from_id`, and the old account stays closed with its history.
  - **Open item:** the base seed has no `tds.policy`. A society must set it, as a configurable template subject to review by its auditor and legal advisor, before it posts interest on TDS-applicable schemes.
  - **Not done:** FD screens have not been checked in a browser.
  - **Environment:** the API tests need the VC++ 2015–2022 x64 runtime (`vcruntime140_1.dll`) for `@node-rs/argon2`.

### Phase 9 — Loans (rules Phase 8)
- Loan products (feature flag for collateral and gold products), application, eligibility, document verification, credit assessment,
  recommendation, multi-level approval, sanction letter, agreement, disbursement, schedule generation,
  repayment with allocation order, part payment, foreclosure, overdue and penal jobs, asset classification, guarantor and security
  registers, closure certificate.
- **Exit:** a full lifecycle E2E test passes with the expected vouchers at each step. The overdue job is idempotent.
- **Status (2026-12-02): done.**
  - **Lifecycle E2E** (`apps/api/test/loans.e2e.test.ts`, 100,000 at 12 % over 12 months, two-level sanction): EMI 8,884.88; disbursement Dr 1201 100,000 / Cr cash 98,820 / Cr 4105 1,000 / Cr 2202 180; repayment 1 interest 1,000 and principal 7,884.88; late repayment 2 penal 100, interest 921.15, principal 7,963.73; 1,000 advance applied on the next due date as interest 761.08 and principal 238.92; part payment 36,869.76 (reduce EMI) leaves principal 39,779.18 in revision 2; foreclosure charge 795.58 + tax 143.20. A second loan closes automatically as `REPAID`.
  - **Idempotency:** running the overdue job twice on the same day changes nothing (adjustments unique per installment, snapshots upserted per date).
  - **Feature flags:** collateral and gold products are disabled in the base seed; a society enables them under Policies → Loan features.
  - **Open item:** rates, fees, penal rules, eligibility limits, classification buckets and document wording are a configurable template, subject to review by the society's auditor and legal advisor.
  - **Not done:** loan screens have not been checked in a browser.

### Phase 10 — Agents, collections, settlement and commission (rules Phases 9 admin, 13 commission)
- Agent master, areas, customer/account allocation, targets, attendance; collection API (cash and verified digital) with idempotent
  client IDs; receipts with QR verification endpoint; agent clearing account; end-of-day settlement with shortage/excess;
  commission rules, accrual, approval, payment voucher.
- **Exit:** collections post to agent clearing. Settlement clears it with zero residue or a recorded shortage/excess. Duplicate client IDs never double post.
- **Status (2026-12-02): done.**
  - **Exit evidence** (`apps/api/test/agents.e2e.test.ts`, 20 tests):
    - Cash collections post Dr 1301 per agent.
    - An exact settlement brings the agent's 1301 balance back to zero. A short settlement records the difference on 1302 and an excess on 2301, and the clearing reconciliation view stays empty.
    - Concurrent, retried and replayed requests with the same client ID post once. The same ID with different facts is refused.
  - **Commission:** 2 % of 3,100 = 62.00 accrued Dr 5201 / Cr 2302. It was paid with 40.00 recovered from the shortage (Cr 1302) and 22.00 paid out.
  - **Feature flag:** digital collections are off in the base seed. A society enables them under Policies → Agents after authorising them.
  - **Open item:** commission plans, cash limits and the receipt wording are a configurable template, subject to review by the society's auditor and legal advisor.
  - **Known gaps:**
    - TDS on commission is not applied (to be confirmed with the tax advisor).
    - There is no scheduled monthly commission run; staff compute it from the Commission screen.
    - The mobile app is Phase 14.
  - **Not done:** agent screens have not been checked in a browser.
  - **Addition (2026-12-15): branch counter collections** (`docs/modules/COUNTER.md`).
    - Agents are optional. Staff take a member's payment in the admin web app over one or more RD, savings and loan accounts, as one transaction with one receipt.
    - Cash debits 1001 and bank modes debit the bank account; there is no agent clearing.
    - The receipt has a QR code, comes as an A5 or 58 / 80 mm PDF in en, gu or en+gu, and shows in the customer app.
    - Evidence: `apps/api/test/counter.e2e.test.ts` (11 tests).

### Phase 11 — Accounting books and closing (rules Phase 11)
- Manual vouchers (journal, receipt, payment, contra) with maker-checker, opening balances, day book, cash book, bank book, GL,
  member and branch ledgers, trial balance, P&L, balance sheet, cash flow, bank accounts and reconciliation (statement import),
  branch day-close, period lock, financial year closing with carry-forward.
- **Exit:** the trial balance always balances. FY close is repeatable on a copy and blocks further postings.
  - **Status: done (2026-12-03).** `apps/api/test/accounting-books.e2e.test.ts` (20 tests) posts receipts, payments, contra, journals and opening balances through maker-checker and checks the trial balance (balanced), P&L, balance sheet (balanced), cash flow (reconciles), bank reconciliation (difference 0), day close (posting into a closed day refused, mismatch refused, reopen) and the FY close (preview equals the real close, closing vouchers per branch, opening balances with an empty mismatch view, later postings refused with `FINANCIAL_YEAR_CLOSED`). The DB keeps the kernel guarantees: the deferred balance trigger and immutability are unchanged.
  - **Not done:** the Phase 11 screens have not been checked in a browser; interest provisioning vouchers and bilingual narrations are open (see Known gaps).

### Phase 12 — Credit and supply / inventory (rules Phase 12) — ON HOLD
- **On hold (2026-12-02), at the owner's request.** Do not start until the hold is lifted. After Phase 11 the plan continues with Phase 14.
- Product, category, UoM, tax config, suppliers, purchase order → GRN → purchase invoice/return, sales (cash, credit, member),
  sales return, stock transfer, damaged goods, branch inventory, valuation method (configurable: weighted average or FIFO),
  reorder alerts, vendor and customer ledgers. All movements post to the ledger.
- **Exit:** the stock value in the inventory sub-ledger equals the GL inventory balance (reconciliation test).

### Phase 13 — Employees and payroll (rules Phase 13) — ON HOLD
- **On hold (2026-12-02), at the owner's request.** Do not start until the hold is lifted. Agent commission (Phase 10) does not depend on it.
- Employees, departments, attendance, leave, salary structure, payroll run with approval, payslip PDF, salary payment voucher.
- **Exit:** a payroll run posts balanced salary expense and payable vouchers. Payslips render in en and gu.

### Phase 14 — Agent mobile app (rules Phase 9 mobile)
- Login, PIN/biometric, language switch, dashboard, assigned customers, today's list, RD/loan/savings collection, multi-account collection,
  receipt (share/print), signature capture, history, pending list, daily report, commission, EOD settlement, search.
- Offline: encrypted SQLite queue, client UUIDs, retry with backoff, pending/synced/failed views, conflict handling, server acknowledgment.
- **Exit:** airplane-mode E2E test: collect offline, then sync, with no duplicates. Unverified digital payments stay "pending".
  Signed release APK and AAB build.
- **Status (2026-12-03): built; two exit items need a phone and a machine with JDK 17 + Android SDK.** See `docs/modules/AGENT_MOBILE.md`.
  - **Done:**
    - The Expo app `apps/agent-mobile` has every screen listed above (en + gu).
    - The sync engine lives in `packages/agent-sync`.
    - Server additions: signature and device time on collections (migration `20261203075529_agent_mobile`), dues on `me/accounts`, and `me/settlement-preview`.
  - **Exit evidence, offline then sync:**
    - `apps/api/test/agent-mobile.e2e.test.ts` (10 tests) drives the real sync engine against the real API and database. With the transport offline it queues 3 collections (RD with signature, savings, UPI), then syncs them.
    - Exactly 2 vouchers are posted; the UPI collection stays `PENDING_VERIFICATION` and shows as awaiting verification.
    - Replays after a lost answer, a crash mid-request and a second device posting the same UUID create no duplicates.
    - A refused item, once corrected, posts once under a new UUID.
  - **Exit evidence, sync engine:** `packages/agent-sync` has 17 unit tests: ordering, backoff, auth expiry, and "digital is never shown as posted".
  - **Exit evidence, app build:**
    - `npm run export:android` bundles the app with Metro to Hermes bytecode (1218 modules, a single React copy).
    - `apps/agent-mobile` has 5 unit tests.
  - **Not done:**
    - **Device run (emulator, 2026-12-04):** debug build on an Android emulator against the dev API. Checked: sign-in, PIN set and unlock (wrong PIN refused), attendance check-in, multi-account collection with signature, collection saved in airplane mode, queue kept across an app restart with the server down, sync once the server was back (2 collections posted, none duplicated), online loan collection with receipt PDF shared, daily report, settlement shown after branch approval (shortage 93.00), Gujarati. Fixed during the run: counts shown with decimals, offline banner stuck after the server came back, a busy refresh (429) signing the agent out, buttons announced as "busy" to screen readers, no message beside Review when an amount was wrong, loan next due ignoring EMIs paid in advance. Still to do on a physical phone: the same run, and a printer test.
    - **Signed builds:** no signed APK or AAB has been produced yet. Local builds are set up (owner's choice): `npm run keystore:create` once, then `npm run build:apk` / `build:aab` (`apps/agent-mobile/scripts`). The signing plugin and both build variants were checked with `expo prebuild`; Gradle could not run here (no JDK, no Android SDK).
  - **Known gaps:**
    - The settlement is recorded by branch staff when the agent hands in the cash; the app shows what to hand in and the result.
    - Counts inside sentences are shown in Latin digits even when Gujarati numerals are on (amounts and dates follow the setting).
    - Agent sessions follow the staff idle limit of the security policy (30 minutes by default), so after a longer gap the agent signs in with the password again; the PIN alone does not resume the session. Open decision for the owner: keep it, or give the agent app its own limit (as the customer app has).
  - **Decisions (2026-12-03, owner: "as per recommendation", development stage):**
    - **Builds:** local, signed with an upload key kept outside the repository (`~/.gradle/gradle.properties`); a release build without the key fails. The EAS profiles stay as an alternative.
    - **Printer:** a 58 mm Bluetooth thermal (ESC/POS) printer that has an Android print-service app, printed through the Android print service. The receipt endpoint renders `paper=58mm|80mm` as one roll-width page (Gujarati prints as graphics, so the printer needs no Gujarati font); the agent chooses the paper in Settings (default 58 mm); shared receipts stay A5. No direct ESC/POS driver.
    - **Package id and API:** development builds are `org.cssl.agent.dev` ("CSSL Agent (Dev)", plain HTTP allowed, installs next to production) against the emulator/LAN API; production builds are `org.cssl.agent` and refuse to build without an HTTPS `EXPO_PUBLIC_API_URL` (`https://api.<society-domain>/api/v1`).
  - **Before the first Play Store upload:** confirm the society's own package id (`APP_ANDROID_PACKAGE`, permanent once uploaded), the production API domain, and test one printer model on a device.

### Phase 15 — Customer mobile app (rules Phase 10)
- Splash, onboarding, OTP login, PIN/biometric, dashboard, profile and KYC, RD/FD/savings/loan accounts, schedules, statements,
  receipts, maturity, notifications, service requests, loan application, support, change PIN, language.
- Online payment is behind a feature flag and requires gateway integration with server-side verification.
- **Exit:** read-only financial views verified against the API. Release APK and AAB build.
- **Status (2026-12-04): built; the release build needs a machine with JDK 17 + Android SDK.** See `docs/modules/CUSTOMER_MOBILE.md`.
  - **Decisions (owner, 2026-12-04):**
    - **Loans:** the member sees loan details, schedule, transactions and the closure certificate only. Loans are applied for and created by staff in the admin web; no loan application in the app.
    - **Session:** configurable per society (`customer.app` setting: idle days, default 30; maximum days, default 90).
    - **Service requests:** support, complaint, account closure, statement copy. Nominee details and the photo are changed by the member without staff approval (each can be switched off in the `customer.app` setting); every other detail is changed only by staff in the admin web.
    - **Not built:** online payment (no gateway chosen), notifications (Phase 16 on hold).
  - **Done:**
    - The Expo app `apps/customer-mobile` with every screen above except notifications and loan application (en + gu).
    - Server: `customers/me/*` endpoints (`apps/api/src/modules/customer`), staff `service-requests` endpoints, migration `20261204033835_customer_app` (service requests and messages with DB CHECKs and immutability triggers), `SERVICE_REQUEST` number series, `customer.app` setting, permissions `serviceRequests.view` / `serviceRequests.manage`, customer session limits in auth.
    - Admin web: Policies → Customer app tab; Members → Service requests inbox (filters, conversation, reply, in progress / resolve / reject) with an open-count badge.
    - **Account statements (2026-12-18):** every savings, RD, FD and loan account has a period statement in the app (transactions) and as a PDF (opening position, period lines, closing position, en / gu / en+gu); the Statements screen lists every account with its PDF next to the member statement; a "last financial year" period. Evidence: one more test in `customer-app.e2e.test.ts` (opening / closing equal the stored rows).
  - **Exit evidence, read-only views:** `apps/api/test/customer-app.e2e.test.ts` (25 tests):
    - OTP sign-in and session limits (customer vs staff), Gujarati digits in the mobile number, user-type separation.
    - Profile with masked PAN / Aadhaar; overview totals; savings / RD / FD / loan details, schedules, statements and transactions **equal to the staff views**; shares, receipts and PDFs.
    - Another member's account and pending accounts answer 404; nominee and photo self-service, refused when switched off.
    - Service request lifecycle with DB immutability; staff permissions; no customer call changes a balance.
  - **Exit evidence, app build:** `npm run export:android` bundles the app with Metro to Hermes bytecode (1185 modules); `apps/customer-mobile` has 10 unit tests (statement periods, maturities, nominee shares in decimals, date and digit input).
  - **Not done:**
    - **Device run** and **signed APK / AAB**, as for Phase 14 (no Android SDK / JDK here). The build scripts and signing plugin are in place; one society upload key signs both apps.
    - **SMS OTP provider:** the API supports only `OTP_PROVIDER=none|log`, so members cannot sign in on a production server until an SMS provider is connected (part of Phase 16, on hold).
  - **Before the first Play Store upload:** confirm the package id (`APP_ANDROID_PACKAGE`, default `org.cssl.member`), the production API domain and the SMS provider.

### Phase 16 — Notifications (rules Phase 16) — ON HOLD
- **On hold (2026-12-03), at the owner's request.** Do not start until the hold is lifted. The customer app (Phase 15) shows notifications only once this phase is done, and needs this phase's SMS provider for OTP sign-in in production; the agent app (Phase 14) does not depend on it.
- Template store (en/gu per channel), event triggers, BullMQ scheduling, provider adapters (FCM, SMS, email, WhatsApp via an authorized BSP),
  delivery log, user/society language preference.
- **Exit:** every listed event renders in en and gu for every channel. Provider failures retry and are logged.

### Phase 17 — Dashboards and reports (rules Phases 14, 15)
- KPI dashboard with branch comparison charts; all registers and reports from the requirement list with date, branch, agent,
  member and account filters; PDF, Excel and print layouts in en, gu and bilingual; configurable statutory report templates.
- **Exit:** report totals reconcile with the trial balance in automated tests. Gujarati survives Excel and PDF round trips.
- While Phases 12 and 13 are on hold, inventory and payroll reports are out of scope here.
- **Status (2026-12-04): done.** See `docs/modules/REPORTS.md`.
  - Exit, reconciliation: `apps/api/test/reports.e2e.test.ts` checks every register total against its control account in the trial balance (today, mid-period and per branch), and checks the day book, cash book, trial balance and two templates against the balance sheet and P&L.
  - Exit, Gujarati: the same suite exports Gujarati and bilingual Excel, CSV and PDF, reads them back (exceljs, a BOM-aware CSV read, and an ActualText-aware PDF text extractor) and finds the exact Gujarati strings, conjuncts included.
  - Checked in a browser: dashboard, reports hub (en and gu, mobile width), PDF preview, print layout, template editor (validation, duplicate code, save, run).
  - Open: the cash flow statement and agent commission are not in the catalogue; exports run in the request (no scheduled email, which needs Phase 16); template lines take comma-separated codes, with no account picker.

### Phase 18 — Hardening, E2E, documentation and deployment (rules Phases 17, 19, 20)
- Security review, Playwright E2E for the major workflows, load test on posting endpoints, bilingual acceptance suite.
- Docs: README, SYSTEM_ARCHITECTURE, DATABASE_SCHEMA, API_DOCUMENTATION, BUSINESS_WORKFLOWS, ACCOUNTING_RULES,
  SECURITY_GUIDELINES, DEPLOYMENT_GUIDE, TESTING_GUIDE.
- Dockerfiles, environment examples, migrate and seed commands, backup and restore runbook (Supabase PITR plus logical dumps), EAS build configuration.
- **Exit:** a clean deploy from the docs on a fresh environment, and every acceptance criterion in the requirement (including bilingual) is ticked, except the inventory and payroll criteria while Phases 12 and 13 are on hold.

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
