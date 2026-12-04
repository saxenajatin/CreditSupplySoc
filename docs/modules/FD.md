# Fixed deposits (Phase 8, rules Phase 6)

Cumulative and non-cumulative (interest payout) fixed deposits. The financial engine (`computeFd`,
`computeFdPrematureClosure`, `computeTds`, `computeFdRenewal`) computes the contracted rate, maturity, payout
schedule, early-closure interest, TDS and renewal split. This module stores the results, posts balanced vouchers
and runs the maker-checker steps. Rates, closure rules and the TDS policy are configuration. They are a
configurable template, subject to review by the society's auditor and legal advisor.

## Scheme master (`cssl_fd_schemes`)

Terms are JSON validated by `fdTermsSchema` (`@cssl/shared-validation`). Each account keeps a snapshot of its scheme's
terms in `cssl_fd_accounts.terms`, so scheme edits only affect deposits opened afterwards. The code cannot change
once deposits use the scheme (`IMMUTABLE_RECORD`, reason `SCHEME_IN_USE`).

| Group | Terms |
|---|---|
| Interest types | `interestTypes` (`CUMULATIVE`, `NON_CUMULATIVE`); `payoutFrequencies` (`MONTHLY`, `QUARTERLY`, `HALF_YEARLY`, `YEARLY`, `AT_MATURITY`), required when non-cumulative is offered |
| Calculation | `payoutInterestMethod`: `DAY_COUNT` (principal × rate × days / basis) or `PERIODIC` (rate / periods a year, last payout absorbs rounding); `cumulativeMethod` `SIMPLE` / `COMPOUND`; `compoundingFrequency`; `brokenPeriod`; `dayCountBasis`; `roundingMode`, `roundingUnit` |
| Amount and tenure | `minAmount`, `maxAmount` (blank = none), `amountMultiple` (blank = any); `minTenureDays`, `maxTenureDays`. Tenure is months + days from the deposit date. |
| Rates | `rateSlabs` (`minDays` → `ratePercent`; the slab with the highest qualifying `minDays` applies; duplicates refused); `seniorCitizenExtraRate` for a depositor at least `seniorCitizenAge` on the opening date |
| TDS | `tdsApplicable`: interest under this scheme is assessed under the society's TDS policy |
| Early closure | `prematureAllowed`, `lockInDays`, `prematureRateBasis` (`COMPLETED_TENURE_SLAB` = card rate for the tenure actually completed, or `CONTRACTED`), `capAtContractedRate`, `prematurePenaltyRate` (points deducted), `minimumDaysForInterest` |
| Renewal | `renewalAllowed` |

## Workflow

| Operation | Permission | Maker-checker | Notes |
|---|---|---|---|
| Preview | `fd.open` | No | `POST /fd/preview`: contracted rate, maturity date and amount, payout schedule; nothing stored. |
| Open | `fd.open` | `FD_ACCOUNT_OPENING` (checker needs `fd.approve`) | Member active; date not in the future and not before admission; amount, multiple, tenure, interest type and payout within the scheme (`FD_TERMS_VIOLATION` with `params.field`); a slab must cover the tenure (`FD_NO_RATE_FOR_TENURE`). The plan and payout schedule are stored with the request. On approval the number (`FD_ACCOUNT` series, `{BRANCH}/FD/{SEQ:6}`) is allotted and the receipt is posted. Rejection marks the deposit `REJECTED`. |
| Pay interest | `fd.interest.pay` (amount ceiling per role) | No | Pays out of interest payable only (`FD_PAYMENT_EXCEEDS_PAYABLE`). |
| Close (maturity or premature), optional renewal | `fd.close` | `FD_CLOSURE` (checker needs `fd.close`) | Quote: `GET /fd/accounts/:id/closure-quote`. |
| Processing run | `fd.run` | No | Queues the `fd.run` job (BullMQ, or in-process without Redis). |
| Form 15G / 15H | `fd.tds.manage` | No | One active declaration per member and financial year (`FD_TDS_DECLARATION_EXISTS`); can be revoked with a reason. |

A member with a pending, active or matured FD cannot be closed (`MEMBER_HAS_BALANCES`, `params.fdAccounts`).

### Interest accrual and payouts

- **Cumulative**: interest is credited to the deposit once, at maturity or closure. The account detail shows the
  interest accrued to date (`position.accruedInterest`), which is not posted.
- **Non-cumulative**: the engine's payout schedule is stored in `cssl_fd_payouts` and cannot be edited (trigger
  `cssl_trg_fd_payouts_fixed_schedule`). The processing job posts every payout due on or before the run date, each on
  its own date (so each falls in the right financial year for TDS): Dr interest expense, Cr interest payable (net),
  Cr TDS payable. Members are then paid from interest payable through *Pay interest*.
- The job also moves deposits whose maturity date has passed from `ACTIVE` to `MATURED`. Each deposit runs in its own
  transaction; a failure is counted and never blocks the others. Payouts are keyed by payout id
  (`FD_PAYOUT / <payoutId> / INTEREST`), so repeat runs post nothing twice.

### TDS

Setting `tds.policy` (effective-dated, Admin → Policies → TDS): `enabled`, `thresholdAmount`,
`seniorCitizenThresholdAmount` and `seniorCitizenAge`, `ratePercent`, `noPanRatePercent`, `roundingMode`,
`roundingUnit`. The base seed holds no TDS policy. With a TDS-applicable scheme and no policy, interest posting
stops with `SETTING_NOT_CONFIGURED`. Set `enabled: false` to post without TDS.

On every interest credit the module locks the member row, adds the credit to the member's FD interest already posted
in that financial year, and calls `computeTds`. When the year's total exceeds the threshold, TDS is due on the
whole year's interest, less TDS already deducted. The no-PAN rate applies when the member has no PAN. An active
Form 15G / 15H for the year exempts the member. The deduction is capped at the credit; any shortfall is
picked up on the next credit. The threshold, rates and rounding are a configurable template, subject to review by
the society's auditor and legal advisor.

### Maturity, premature closure and renewal

- **Maturity** (closure date on or after maturity): cumulative deposits receive the remaining contracted interest;
  non-cumulative deposits post their remaining payouts. No interest accrues after the maturity date. The payout is
  the deposit balance plus interest payable.
- **Premature**: refused when the scheme forbids it (`FD_PREMATURE_NOT_ALLOWED`) or inside the lock-in
  (`FD_LOCK_IN_NOT_COMPLETED`). Otherwise interest to the closure date at the completed-tenure slab (or contracted)
  rate, capped if configured, less the penalty points, and nothing inside `minimumDaysForInterest`. This entitlement is
  netted against interest already posted. Any shortfall is posted as interest. Any excess is **recovered** from the payout and
  credited back to interest expense. Scheduled payouts are cancelled.
- The quote and the executed closure use the same calculation. The approved request stores the rules (date, reason,
  payment, renewal), and the amounts are recomputed under the row lock when it executes.
- **Renewal** (maturity only, scheme must allow it; else `FD_RENEWAL_NOT_ALLOWED`): `PRINCIPAL_ONLY` or
  `PRINCIPAL_PLUS_INTEREST`. The same approval closes the old deposit and opens the new one. The new deposit uses
  the chosen scheme's current terms and is validated like an opening. It gets a new `FD_ACCOUNT` number. The transfer
  is a line of the closure voucher, credited to the new scheme's mapped deposit account under sub-ledger `FD` / new
  account id. The rest is paid out. **History is preserved**: the old account stays `CLOSED` with its transactions.
  The new account links back through `renewed_from_id` (unique) and records `renewal_mode`. Both detail screens link to each other.

## Concurrency and integrity

- Every money operation locks the account row (`SELECT … FOR UPDATE`), and TDS assessment also locks the member
  row. The engine re-runs, the voucher posts, the transaction is inserted and the summary updated in one database
  transaction. Concurrent interest payments can never pay more than is payable.
- Checks (`database/sql/006_fd.sql`): non-negative balance, interest payable, posted, TDS and paid amounts, with TDS
  ≤ interest posted. A payout frequency is set exactly when non-cumulative. A closed deposit has zero balances, a
  closure type and a date. Renewal columns are set together. Transaction shapes are consistent per type.
- `cssl_fd_transactions` is append-only. `cssl_vw_fd_balance_mismatches` (sub-ledger `FD`) and
  `cssl_vw_fd_payable_mismatches` (sub-ledger `FD_INT`) must be empty.
- Closure vouchers are keyed by account (`FD_INTEREST / <id> / CLOSURE`, `FD_CLOSURE / <id> / PAYOUT`), so the
  database refuses a second closure interest credit or payout for the same deposit.

## Accounting mappings (base seed, editable per scheme)

| Event | Components | Default accounts | Voucher |
|---|---|---|---|
| `FD_DEPOSIT` | `FD_DEPOSIT` | 2103 Fixed Deposits | Receipt on approval: Dr cash/bank, Cr 2103 |
| `FD_INTEREST` | `INTEREST_EXPENSE`, `FD_DEPOSIT`, `FD_INTEREST_PAYABLE`, `TDS_PAYABLE` | 5103 Interest on Fixed Deposits, 2103, 2104 FD Interest Payable, 2201 TDS Payable | Journal: Dr 5103 (gross), Cr 2103 (cumulative) or 2104 (payout) with the net, Cr 2201 with TDS |
| `FD_INTEREST_PAYMENT` | `FD_INTEREST_PAYABLE` | 2104 | Payment: Dr 2104, Cr cash/bank |
| `FD_CLOSURE` | `FD_DEPOSIT`, `FD_INTEREST_PAYABLE`, `INTEREST_RECOVERY` | 2103, 2104, 5103 | Payment (journal when fully renewed): Dr 2103, Dr 2104, Cr 5103 (recovery), Cr cash/bank, Cr new deposit (renewal) |

Mappings resolve with the scheme id as `scheme_key`. Lines carry `member_id`, and deposit and payable lines carry
sub-ledger `FD` / `FD_INT` with the account id. The dashboard shows FD deposits (ledger, overall and per branch) and the
count maturing in the next 30 days.

## Reports and documents

- **Maturity register / reminders** (`GET /fd/maturities`, default today to +30 days): live deposits maturing in the window.
- **Interest payable** (`GET /fd/reports/interest-payable?asOf`): per deposit, interest posted and unpaid plus interest
  accrued but not yet posted, as of the date.
- **FD receipt PDF** (`/fd/accounts/:id/pdf/receipt?lang=en|gu|en+gu`): deposit details, maturity, payout schedule and a
  TDS note.

## Golden values (tests in `apps/api/test/fd.e2e.test.ts`)

| Case | Expected |
|---|---|
| 100,000 cumulative, 7%, quarterly compounding, 1 Apr 2025, 12 months | maturity 1 Apr 2026, interest 7,185.90, maturity 107,185.90 |
| Same, quarterly payouts, `DAY_COUNT`, ACT/365F | 1,745.21 (1 Jul), 1,764.38, 1,764.38, 1,726.03; total 7,000.00 |
| Same, monthly payouts, `PERIODIC` | 583.33 × 11, last 583.37 |
| Slabs 7→3.5, 46→4.5, 180→6, 365→7.5; senior +0.5 | 6 months 6%; 30 days 3.5%; senior 12 months 8% |
| 100,000 quarterly payout at 7.5% from 1 Jan 2025, 1,849.32 posted; closed 1 Jul (181 days), 1 point penalty | 6% − 1% = 5% → 2,479.45; posted at closure 630.13; payout 102,479.45 |
| Same, closed 11 Apr (100 days) | 4.5% − 1% = 3.5% → 958.90; recovery 890.42; payout 100,958.90 |
| 500,000 at 9%, yearly payout 45,000 on 1 Apr 2026, PAN on record, threshold 40,000, 10% | TDS 4,500 → Cr 2201; 40,500 → Cr 2104; Dr 5103 45,000. With Form 15G: no TDS |
| Cumulative maturity with `PRINCIPAL_ONLY` renewal | new deposit 100,000.00, payout 7,185.90, one balanced voucher; history linked both ways |

## API (`/api/v1/fd`)

| Method | Path | Permission |
|---|---|---|
| GET | `/schemes` | `fd.view` |
| POST, PUT | `/schemes`, `/schemes/:id` | `fd.schemes.manage` |
| POST | `/preview` | `fd.open` |
| GET | `/accounts?q&status&interestType&schemeId&memberId&branchId&page&pageSize` | `fd.view` |
| POST | `/accounts` (Idempotency-Key) | `fd.open` |
| GET | `/accounts/:id` (with position), `/accounts/:id/transactions` | `fd.view` |
| POST | `/accounts/:id/interest-payments` (Idempotency-Key) | `fd.interest.pay` |
| GET | `/accounts/:id/closure-quote?closureDate&renewalMode` | `fd.view` |
| POST | `/accounts/:id/closure` (Idempotency-Key) | `fd.close` |
| GET | `/accounts/:id/pdf/receipt?lang=en|gu|en+gu` | `fd.view` |
| POST | `/runs` (Idempotency-Key) | `fd.run` |
| GET | `/runs`, `/runs/:id` | `fd.view` |
| GET | `/maturities?from&to&branchId`, `/reports/interest-payable?asOf&branchId&schemeId` | `fd.view` |
| GET | `/tds-declarations/financial-years`, `/tds-declarations?memberId&financialYearId` | `fd.view` |
| POST | `/tds-declarations` | `fd.tds.manage` |
| PUT | `/tds-declarations/:id/revoke` | `fd.tds.manage` |

Amounts are strings, and dates are `YYYY-MM-DD`. Errors use the `FD_*` codes in `@cssl/shared-types`.

## Test environment note

The API tests load `@node-rs/argon2`, whose Windows binding needs `vcruntime140_1.dll` (Microsoft Visual C++
2015–2022 x64 redistributable). If the tests fail with a native-binding load error, install the redistributable.
