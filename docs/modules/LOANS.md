# Loans (Phase 9, rules Phase 8)

Member loans from application to closure. The financial engine (`generateLoanSchedule`, `computeLoanOverdue`,
`applyPartPayment`, `computeForeclosureQuote`, `classifyAsset`) computes schedules, allocation, days past due, penal
interest, part-payment revisions and foreclosure amounts. This module stores the results, posts one balanced voucher
per money event and runs the maker-checker steps. Rates, fees, penal interest, eligibility limits, classification
buckets and the document wording are a configurable template, subject to review by the society's auditor and legal
advisor.

## Products and feature flags

`cssl_loan_products` holds a `category` (`PERSONAL` guarantor-backed, `SECURED` collateral, `GOLD`) and terms validated
by `loanTermsSchema` (`@cssl/shared-validation`). An application copies the product terms into
`cssl_loan_accounts.terms`; later product edits never change existing loans. Code and category cannot change once
loans use the product (`IMMUTABLE_RECORD`, reason `PRODUCT_IN_USE`).

| Group | Terms |
|---|---|
| Limits | `minAmount`, `maxAmount` (blank = none), `minRatePercent`, `maxRatePercent`, `minInstallments`, `maxInstallments` |
| Schedule | `repaymentFrequency` (`DAILY`, `WEEKLY`, `FORTNIGHTLY`, `MONTHLY`), `method` (`FLAT`, `REDUCING_BALANCE_EMI`, `REDUCING_BALANCE_EQUAL_PRINCIPAL`), `interestComputation` (`PERIODIC_RATE` or `ACTUAL_DAYS` with `dayCountBasis`), interest and installment rounding, `monthEndRule`, `holidayRule` (`NONE`, `NEXT`, `PREVIOUS`; `SKIP` for daily/weekly only). Due dates use the branch calendar (weekly offs, holidays, working-day overrides). |
| Processing fee | `processingFeePercent` + `processingFeeFlat`, within `processingFeeMin` / `processingFeeMax`; `feeTaxPercent` (e.g. GST) on the fee and on the foreclosure charge. Deducted from the disbursement. |
| Repayment | `allocationOrder` (permutation of `PENAL`, `CHARGES`, `INTEREST`, `PRINCIPAL`; interest and principal required, penal required when a penal type is set), `graceDays`, `penalType` (`NONE`, `RATE_ON_OVERDUE_PRINCIPAL`, `RATE_ON_OVERDUE_INSTALLMENT`, `FLAT_PER_INSTALLMENT`), `penalRatePercent` / `penalFlatAmount`, `penalAccrueFrom` (`DUE_DATE` or `GRACE_END`), `allowAdvance` |
| Prepayment | `partPaymentAllowed` (not for `FLAT`), `partPaymentMinAmount`, `partPaymentModes` (`REDUCE_TENURE`, `REDUCE_EMI`); `foreclosureAllowed`, `foreclosureMinDays`, `foreclosureChargePercent` (of outstanding principal), `foreclosureChargeFlat` |
| Eligibility | `minAgeYears`, `maxAgeYears`, `minMembershipDays`, `maxActiveLoans`, `shareMultipleLimit` (× share capital), `maxRepaymentToIncomePercent` |
| Guarantors and security | `minGuarantors`, `maxGuarantors`, `maxGuaranteesPerMember`, `maxLoanToValuePercent` (required for secured and gold), `requiredDocuments` |

**Feature flags** (setting `loan.features`, Admin → Policies → Loan features): `collateralLoansEnabled` and
`goldLoansEnabled`, both `false` in the base seed. A product of a switched-off category cannot take applications
(`LOAN_PRODUCT_DISABLED`), and the `PRODUCT_ENABLED` eligibility check fails until the society enables it.

## Lifecycle

| Step | Permission | Maker-checker | Notes |
|---|---|---|---|
| Preview | `loans.apply` | No | `POST /loans/preview`: schedule, fee, tax and net disbursement; nothing stored. |
| Apply | `loans.apply` | No | Member active; date not in the future and not before admission; amount and installments within the product (`LOAN_TERMS_VIOLATION`, `params.field`). Number from `LOAN_APPLICATION` (`LA/{FY}/{SEQ:6}`). Status `APPLIED`. |
| Guarantors | `loans.apply` | No | `APPLIED` only. Not the borrower, member active, within `maxGuarantors` and `maxGuaranteesPerMember` (`LOAN_GUARANTOR_INVALID` with `reason`). |
| Securities | `loans.apply` | No | `APPLIED` only; not for personal loans; gold loans take gold only (net weight and purity required). Optional valuation file. |
| Documents | `loans.apply` upload, `loans.documents.verify` verify | Verifier ≠ uploader (`MAKER_CANNOT_CHECK`, plus a DB check) | Files use purpose `loan-document` in local storage. |
| Credit assessment | `loans.assess` | No | `APPLIED` only: income, other obligations, risk grade, remarks and the recommended amount, rate and installments (within the product). |
| Recommend | `loans.assess` | `LOAN_SANCTION` (checker needs `loans.sanction`) | Every eligibility check must pass (`LOAN_NOT_ELIGIBLE` lists the failed ones). Status `RECOMMENDED`. Multi-level: approval policy tiers per amount; each checker's role level must reach the level. Rejection → `REJECTED`. |
| Sanction (on approval) | — | — | Eligibility is checked again on the day; `sanction_date` is set and the terms are fixed. Status `SANCTIONED`. Sanction letter PDF available. |
| Agreement | `loans.apply` | No | `SANCTIONED`: agreement date and number. Agreement PDF (with the schedule) available. Required before disbursement (`LOAN_AGREEMENT_REQUIRED`). |
| Disburse | `loans.disburse` (amount ceiling) | `LOAN_DISBURSEMENT` (checker needs `loans.disburse`) | Date ≥ sanction date and not in the future; optional first due date. On approval: number from `LOAN_ACCOUNT` (`{BRANCH}/LN/{SEQ:6}`), schedule revision 1 stored (schedule columns fixed by trigger), voucher posted. Status `ACTIVE`. |
| Repay | `loans.repay` (amount ceiling) | No | See allocation below. |
| Part payment | `loans.repay` | No | Dues on the date first, the rest reduces principal; new schedule revision. |
| Levy charge | `loans.charges.manage` | No | Cheque bounce, notice, legal, other. No voucher (income when recovered). The charge date must be after the last payment (`LOAN_VALUE_DATE_INVALID`, reason `NOT_AFTER_LAST_PAYMENT`) so earlier allocations never change. |
| Foreclose | `loans.foreclose` | `LOAN_FORECLOSURE` (checker needs `loans.foreclose`) | Quote: `GET /loans/accounts/:id/foreclosure-quote?date`. Amounts are recomputed under the row lock on approval. Status `CLOSED` / `FORECLOSED`. |
| Cancel | `loans.apply` | No | `APPLIED` or `SANCTIONED`, with a reason. |

A loan closes automatically as `REPAID` when everything is settled (a repayment covering the rest is held as advance
and applied on the remaining due dates, then the loan closes). On closure guarantors and securities are released and
the closure certificate PDF becomes available. A member with an open loan (applied to active) or an active guarantee
on an open loan cannot be closed (`MEMBER_HAS_BALANCES`, `params.loanAccounts` / `params.loanGuarantees`).

## Servicing model

- **Replay.** The engine replays the schedule with every payment (`replay_amount`, by value date) and the charges.
  Each posting is the difference between the replay after and before the payment, so the stored position always
  equals a fresh replay; any disagreement stops the operation with `LOAN_STATE_MISMATCH`.
- **Value dates** must be ≤ today, ≥ the disbursement date and ≥ the last transaction date.
- **Allocation.** A repayment settles what is due on its value date in the product order (for example penal →
  charges → interest → principal), oldest installment first. Any excess is held as **advance** (account 2105) when
  the product allows it; otherwise `LOAN_PAYMENT_EXCEEDS_OUTSTANDING`. Advance is applied to each installment on its
  due date by a `LOAN_ADVANCE_ADJUSTMENT` voucher keyed `LOAN_INSTALLMENT / <installmentId> / ADVANCE` (unique, so it
  can never post twice).
- **Income recognition** is on a cash basis: interest, penal interest and charges are income when received. The
  scheduled interest is stored as a projection only.
- **Days past due** count from the oldest unpaid due date. Penal interest starts after `graceDays` (or from the due
  date, per `penalAccrueFrom`).
- **Part payment** writes a complete new schedule revision (`cssl_loan_installments.revision`) and a
  `cssl_loan_schedule_revisions` record; earlier revisions stay as history. Refused when the product does not allow
  it, the mode is not offered, an advance is held, the dues are not covered, the amount is below the minimum or not
  less than the outstanding principal (`LOAN_PART_PAYMENT_NOT_ALLOWED`, `params.reason`).
- **Foreclosure** = outstanding principal + interest due + interest accrued since the last due date + penal + charges
  + foreclosure charge + tax on the charge − advance held.

## Overdue job and asset classification

`POST /loans/runs` queues the `loans.run` job (BullMQ, or in-process without Redis). For every active loan, each in
its own transaction: post advance adjustments that have fallen due, refresh DPD, overdue principal and interest,
penal and charges due, apply the classification, write the daily snapshot (`cssl_loan_overdue_snapshots`, unique per
loan and date) and close fully repaid loans. A failure on one loan is counted and never blocks the others. **Re-running
on the same day changes nothing** (adjustments unique per installment, snapshot upserted by date, a classification
change recorded only when the bucket moves).

Asset classification uses setting `loan.classification` (Admin → Policies → Asset classification): buckets with
`code`, `label`, `labelGu`, `minDpd` and `npa`. A bucket from 0 days is required. The base seed has
`STANDARD` (0), `OVERDUE` (1) and `NPA` (91, non-performing), as a configurable template. Changes are kept in
`cssl_loan_classification_changes`. The position is also refreshed after every posting.

## Accounting mappings (base seed, editable per product)

| Event | Components | Default accounts | Voucher |
|---|---|---|---|
| `LOAN_DISBURSEMENT` | `LOAN_PRINCIPAL`, `PROCESSING_FEE`, `FEE_TAX` | 1201 Loans to Members, 4105 Loan Processing Fees, 2202 GST Payable | Payment: Dr 1201 (loan amount), Cr cash/bank (net), Cr 4105 (fee), Cr 2202 (tax) |
| `LOAN_REPAYMENT` | `LOAN_PRINCIPAL`, `LOAN_INTEREST`, `LOAN_PENAL`, `LOAN_CHARGES`, `LOAN_ADVANCE` | 1201, 4201 Interest on Loans, 4202 Penal Interest on Loans, 4106 Loan Charges Recovered, 2105 Loan Repayment Advance | Receipt: Dr cash/bank, Cr each allocated component |
| `LOAN_ADVANCE_ADJUSTMENT` | `LOAN_ADVANCE`, `LOAN_PRINCIPAL`, `LOAN_INTEREST` | 2105, 1201, 4201 | Journal on the due date: Dr 2105, Cr 4201, Cr 1201 |
| `LOAN_FORECLOSURE` | above + `FORECLOSURE_CHARGE`, `FEE_TAX` | … 4107 Loan Foreclosure Charges, 2202 | Receipt: Dr cash/bank, Dr 2105 (advance used), Cr 1201, 4201, 4202, 4106, 4107, 2202 |

Principal lines carry sub-ledger `LOAN` / account id and advance lines `LOAN_ADV`. `cssl_vw_loan_balance_mismatches`
(principal outstanding vs ledger) and `cssl_vw_loan_advance_mismatches` (advance vs ledger) must be empty. The
dashboard shows loans outstanding (ledger, overall and per branch) and the overdue count and amount.

## Integrity

- Every money operation locks the loan row, re-runs the engine, posts the voucher, inserts the transaction and updates
  the summary in one database transaction.
- Checks (`database/sql/007_loans.sql`): non-negative amounts, terms and disbursed/closed column sets per status,
  installment paid amounts within the schedule and `settled_date` consistent, transaction shape per type, document
  verifier ≠ uploader, released dates with released links. Schedule columns of installments are fixed and rows cannot be
  deleted; `cssl_loan_transactions` and `cssl_loan_charges` are append-only.

## Reports and documents

- **Overdue and classification** (`GET /loans/reports/overdue?asOf&branchId&productId`): live position of every active
  loan as of the date with totals per bucket, NPA amount and percentage.
- **Guarantor register** (`/loans/reports/guarantors?memberId&status&branchId`) and **security register**
  (`/loans/reports/securities?status&securityType&branchId`, with total value).
- **PDFs** (`/loans/accounts/:id/pdf/sanction-letter|agreement|closure-certificate?lang=en|gu|en+gu`). Each carries the
  configurable-template note.

## Admin screens

Loans → Loan accounts (list, new application with live preview), loan detail (eligibility, assessment,
recommendation, agreement, disbursement, repayment, part payment, charges, foreclosure quote, schedule with
installment status, transactions, documents with verification, guarantors, securities, PDFs), Loan products, Overdue
processing, Loan reports. Member page → Loans tab (loans and guarantees given). Policies → Loan features and Asset
classification. Approvals show loan summaries and link to the loan.

## Golden values (tests in `apps/api/test/loans.e2e.test.ts`)

Product: 12% a year, monthly reducing-balance EMI, fee 1% (minimum 100) + 18% GST, flat penal 100 per late installment
after 5 grace days, advance allowed, foreclosure charge 2% + GST. Loan 100,000 × 12 months; two-level sanction.

| Step | Expected |
|---|---|
| Schedule | EMI 8,884.88; scheduled interest 6,618.53 |
| Disbursement | Dr 1201 100,000.00; Cr cash 98,820.00; Cr 4105 1,000.00; Cr 2202 180.00 |
| Repayment 1 on the due date | Cr 4201 1,000.00; Cr 1201 7,884.88 |
| Late repayment 2 | penal 100.00, interest 921.15, principal 7,963.73 |
| Charge 500, then 10,384.88 | 1,000.00 held as advance; applied on the next due date: Cr 4201 761.08, Cr 1201 238.92 |
| Part payment 36,869.76, reduce EMI | dues 16,869.76 first; Cr 1201 36,089.92; principal 39,779.18; revision 2 |
| Overdue job run twice | identical results, no new vouchers |
| Foreclosure | charge 795.58, tax 143.20; loan `CLOSED` / `FORECLOSED` |
| Second loan 10,000 × 2 | repayment with 5,075.13 advance closes it automatically as `REPAID` |

## API (`/api/v1/loans`)

| Method | Path | Permission |
|---|---|---|
| GET | `/features`, `/products` | `loans.view` |
| POST, PUT | `/products`, `/products/:id` | `loans.products.manage` |
| POST | `/preview` | `loans.apply` |
| GET | `/accounts?q&status&productId&memberId&branchId&assetClass&page&pageSize` | `loans.view` |
| POST | `/accounts` (Idempotency-Key) | `loans.apply` |
| GET | `/accounts/:id` (eligibility, position), `/accounts/:id/schedule?revision`, `/accounts/:id/transactions` | `loans.view` |
| POST, DELETE | `/accounts/:id/guarantors`, `/accounts/:id/guarantors/:guarantorId` | `loans.apply` |
| POST, DELETE | `/accounts/:id/securities`, `/accounts/:id/securities/:securityId` | `loans.apply` |
| POST | `/accounts/:id/documents` | `loans.apply` |
| PUT | `/accounts/:id/documents/:docId/verify` | `loans.documents.verify` |
| PUT | `/accounts/:id/assessment` | `loans.assess` |
| POST | `/accounts/:id/recommend` (Idempotency-Key) | `loans.assess` |
| PUT | `/accounts/:id/agreement` | `loans.apply` |
| POST | `/accounts/:id/cancel` | `loans.apply` |
| POST | `/accounts/:id/disbursement` (Idempotency-Key) | `loans.disburse` |
| POST | `/accounts/:id/repayments`, `/accounts/:id/part-payments` (Idempotency-Key) | `loans.repay` |
| GET | `/accounts/:id/foreclosure-quote?date` | `loans.view` |
| POST | `/accounts/:id/foreclosure` (Idempotency-Key) | `loans.foreclose` |
| POST | `/accounts/:id/charges` (Idempotency-Key) | `loans.charges.manage` |
| GET | `/accounts/:id/pdf/:doc?lang` | `loans.view` |
| POST | `/runs` (Idempotency-Key) | `loans.run` |
| GET | `/runs`, `/runs/:id`, `/reports/overdue`, `/reports/guarantors`, `/reports/securities` | `loans.view` |

Amounts are strings, and dates are `YYYY-MM-DD`. Errors use the `LOAN_*` codes in `@cssl/shared-types`.
