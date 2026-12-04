# Recurring deposits (Phase 7, rules Phase 5)

Daily, weekly and monthly recurring deposits. The financial engine generates the installment schedule from the
branch's business calendar, applies collections, computes late fees, missed installments and the default flag,
and values maturity and premature closure. This module stores the results, posts balanced vouchers and runs the
maker-checker steps. Rates, late-fee rules and closure rules are configuration, to be reviewed by the society's
accountant and auditor.

## Scheme master (`cssl_rd_schemes`)

Daily, weekly and monthly schemes are separate masters (`frequency` column) with their own terms, stored as JSON
validated by `rdTermsSchema` (`@cssl/shared-validation`). The frequency and code cannot change once accounts use
the scheme; other edits affect only accounts opened afterwards (each account keeps a snapshot in `cssl_rd_accounts.terms`).

| Group | Terms |
|---|---|
| Schedule | `frequency`; weekly `collectionWeekdays` (0 = Sunday; one installment per listed day); monthly `dueDayOfMonth` (blank = day of the opening date) and `monthEndRule` (`CLAMP` = last day of a shorter month, `NEXT_MONTH_FIRST`); `holidayRule` — daily/weekly: `SKIP` (not a collection day), `NEXT`, `PREVIOUS`, `NONE`; monthly: `NONE`, `NEXT`, `PREVIOUS`, `MODIFIED_FOLLOWING` |
| Installments | `minInstallments`, `maxInstallments`, `minInstallmentAmount`, `maxInstallmentAmount` (blank = none), `installmentMultiple` (blank = any) |
| Interest and maturity | `interestRate`; `interestMethod` `SIMPLE_RUNNING_BALANCE` or `COMPOUND_RUNNING_BALANCE` (each installment earns from its own date to maturity); `compoundingFrequency`, `brokenPeriod` (`SIMPLE` or `FRACTIONAL_COMPOUND` = the published bank RD formula); `dayCountBasis`; `roundingMode`, `roundingUnit`; `maturityRule` `LAST_DUE_DATE` or `ONE_PERIOD_AFTER_LAST_DUE`; `maturityHolidayRule` |
| Payments and late fees | `allowAdvance`, `maxAdvanceInstallments`, `allowPartial`, `graceDays`; `lateFeeType` `NONE`, `FLAT_PER_INSTALLMENT`, `PERCENT_OF_INSTALLMENT`, `PER_DAY`, `PER_HUNDRED_PER_MONTH` with `lateFeeValue`, `lateFeeCountFrom`, `lateFeeMonthCounting`, `lateFeeMax` |
| Default | `missedThreshold`, `defaultMode` (`TOTAL` / `CONSECUTIVE`), `countLatePaidAsMissed` |
| Closing early | `prematureAllowed`, `lockInMonths`, `prematureRateMode` (`CONTRACTED`, `REDUCTION` by `prematureRateValue` points, `FIXED` at `prematureRateValue`), `noInterestBeforeMonths`, `prematurePenaltyPercent` on `penaltyBase` (`DEPOSITS` / `DEPOSITS_PLUS_INTEREST`) |

## Business calendar

The schedule uses the branch's `weekly_off_days` and the holiday register (`cssl_holidays`). A branch-specific
entry overrides a society-wide (`*`) entry for the same date, and an entry marked *working* turns a holiday or
weekly off into a working day. The schedule is generated once, when the opening is requested, and stored in
`cssl_rd_installments`; due dates and amounts never change afterwards (trigger
`cssl_trg_rd_installments_fixed_schedule`). Holidays declared later do not move existing schedules.

## Workflow

| Operation | Permission | Maker-checker | Notes |
|---|---|---|---|
| Schedule preview | `rd.open` | No | `POST /rd/preview`: due dates, maturity date and projected maturity; nothing stored. |
| Open account | `rd.open` | `RD_ACCOUNT_OPENING` (checker needs `rd.approve`) | Member active; opening date not in the future and not before admission; installment count and amount within the scheme; optional field agent. The schedule is stored with the request. On approval the number (`RD_ACCOUNT` series, `{BRANCH}/RD/{SEQ:6}`) is allotted and any `initialDeposit` is posted as the first collection. |
| Collect | `rd.collect` (amount ceiling per role, on installment + late fee) | No | Applied oldest unpaid installment first. Refused with `RD_PAYMENT_REJECTED` when the scheme forbids advance or part payment, the advance limit is reached or the schedule is complete. Value date not in the future, not before the last collection, not after maturity. |
| Change agent | `rd.agents.assign` | No | Agent must be an active staff user with the `FIELD_AGENT` role in the branch (or all branches). Audited. |
| Close / pay maturity | `rd.close` | `RD_CLOSURE` (checker needs `rd.close`) | On or after the maturity date: maturity. Before it: premature (scheme rules). Optional renewal at maturity. |
| Status refresh | `rd.status.run` | No | Queues the `rd.status` job (BullMQ, or in-process without Redis). |

A member with a pending, active or matured RD cannot be closed (`MEMBER_HAS_BALANCES`).

### Late fees

The engine computes a late fee for every installment paid (or still unpaid) after its due date plus grace. A
fee becomes **payable when the late installment is paid**; fees still building up on unpaid installments are
shown but never charged. The collection form offers the payable fee; collecting more is refused
(`RD_LATE_FEE_EXCEEDS_DUE`). The fee is income (`RD_LATE_FEE`) and never part of the deposit. At closure any
payable fee not yet collected is deducted from the payout unless the request waives it.

### Missed installments, default and maturity

`assessRdDefault` counts missed installments (past due + grace, unpaid; optionally also late-paid) and flags a
defaulter at the threshold. The counters (`paid_installments`, `overdue_installments`, `missed_count`,
`is_default`) and each installment's status are refreshed on every collection and by the status job. The
status job also moves accounts whose maturity date has passed from `ACTIVE` to `MATURED`. A matured account still
accepts a collection dated on or before its maturity date (late data entry).

### Maturity, premature closure and renewal

- **Maturity**: interest with `computeRdInterest` on the collections actually received, each from its own date to
  the maturity date, at the contracted rate. Missed installments simply earn nothing. No interest accrues after the
  maturity date.
- **Premature**: `computeRdPrematureClosure` — refused inside the lock-in (`RD_LOCK_IN_NOT_COMPLETED`) or when the
  scheme forbids it (`RD_PREMATURE_NOT_ALLOWED`); otherwise interest to the closure date at the contracted, reduced or
  fixed rate (none inside the no-interest window), less the penalty.
- The quote (`GET /rd/accounts/:id/closure-quote`) and the executed closure use the same calculation; the approved
  request stores the rules (date, waiver), and the amounts are recomputed under the row lock when it executes.
- **Renewal** (maturity only): the same approval opens a new RD for the member on the closure date with the chosen
  scheme, installment amount and count (current scheme terms, same agent, linked by `renewed_from_id`). The maturity
  amount is paid out as usual; the new RD's first installment is collected separately.

## Concurrency and integrity

- Every money operation locks the account row (`SELECT … FOR UPDATE`), re-runs the engine, posts the voucher, inserts
  the transaction and updates the installments and summary in one database transaction. Concurrent collections
  therefore can never pay more than the schedule.
- Checks: `balance >= 0`; a closed account has balance 0, a closure type and date; installment `paid_amount` between 0
  and the amount, `paid_date` set exactly when fully paid; transaction cash amounts consistent with their type.
- `cssl_rd_transactions` is append-only. `cssl_vw_rd_balance_mismatches` (sub-ledger `RD` = account id) must be empty.
- Interest and payout vouchers are keyed by account (`RD_INTEREST / <id> / CLOSURE`, `RD_CLOSURE / <id> / PAYOUT`),
  so the database refuses a second interest credit or payout for the same account.

## Accounting mappings (base seed, editable per scheme)

| Event | Components | Default accounts | Voucher |
|---|---|---|---|
| `RD_COLLECTION` | `RD_DEPOSIT`, `RD_LATE_FEE` | 2102 Recurring Deposits, 4103 RD Late Fee Income | Receipt: Dr cash/bank (installment + fee), Cr 2102, Cr 4103 |
| `RD_INTEREST` | `INTEREST_EXPENSE`, `RD_DEPOSIT` | 5102 Interest on Recurring Deposits, 2102 | Journal at closure: Dr 5102, Cr 2102 |
| `RD_CLOSURE` | `RD_DEPOSIT`, `RD_PENALTY`, `RD_LATE_FEE` | 2102, 4104 RD Premature Closure Penalty, 4103 | Payment: Dr 2102 (whole balance), Cr cash/bank (payout), Cr 4104, Cr 4103 |

Mappings resolve with the scheme id as `scheme_key`. RD lines carry `member_id` and sub-ledger `RD` / account id.

## Golden values (tests in `apps/api/test/rd.e2e.test.ts`)

| Case | Expected |
|---|---|
| Daily, Sunday off, 15 Aug holiday, `SKIP`, 8 installments from Mon 11 Aug 2025 | 11, 12, 13, 14, 16, 18, 19, 20 Aug |
| Same with `NEXT` | 11, 12, 13, 14, 16, 16, 18, 18 Aug; maturity one period after = 19 Aug |
| Weekly Mon + Thu, `NEXT`, branch holiday Thu 21 Aug, society holiday Mon 25 Aug worked at the branch | 11, 14, 18, 22, 25, 28 Aug |
| Monthly on the 31st, `CLAMP`, `NEXT`, from 31 Jan 2024 | 31 Jan, 29 Feb, 1 Apr (31 Mar is a Sunday), 30 Apr; maturity 31 May |
| Monthly on the 31st, `NEXT_MONTH_FIRST`, from 31 Jan 2025 | 31 Jan, 1 Mar, 31 Mar |
| 12 × 1,000 monthly, 7.5% quarterly, fractional compounding | interest 495.69, maturity 12,495.69 |
| 6 × 1,000 closed after 6 months, 7.5% simple 30/360, 1 point less, 1% penalty on deposits | interest 113.75, penalty 60.00, payout 6,053.75 |
| Installment 10 days late, ₹1.50 per ₹100 per started month, grace 5 | late fee 15.00 |

## API (`/api/v1/rd`)

| Method | Path | Permission |
|---|---|---|
| GET | `/schemes` | `rd.view` |
| POST, PUT | `/schemes`, `/schemes/:id` | `rd.schemes.manage` |
| POST | `/preview` | `rd.open` |
| GET | `/agents?branchId` | `rd.view` |
| GET | `/accounts?q&status&schemeId&memberId&agentUserId&defaulted&branchId&page&pageSize` | `rd.view` |
| POST | `/accounts` (Idempotency-Key) | `rd.open` |
| GET | `/accounts/:id` (with live schedule and position), `/accounts/:id/transactions` | `rd.view` |
| POST | `/accounts/:id/collections` (Idempotency-Key) | `rd.collect` |
| GET | `/accounts/:id/closure-quote?closureDate&waiveLateFee` | `rd.view` |
| POST | `/accounts/:id/closure` (Idempotency-Key) | `rd.close` |
| PUT | `/accounts/:id/agent` | `rd.agents.assign` |
| GET | `/accounts/:id/pdf/passbook|certificate?lang=en|gu|en+gu` | `rd.view` |
| POST | `/status-runs` (Idempotency-Key) | `rd.status.run` |
| GET | `/status-runs`, `/status-runs/:id` | `rd.view` |

Amounts are strings; dates are `YYYY-MM-DD`. Errors use the `RD_*` codes in `@cssl/shared-types`; a configuration
the engine cannot compute returns `CALCULATION_FAILED` with the engine's code in `params.engineCode`.
