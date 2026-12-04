# Savings accounts (Phase 6, rules Phase 7)

Configurable savings products with maker-checker for restricted operations, ledger-backed balances and an
idempotent interest-posting job. Scheme rates, methods and limits are configuration, to be reviewed by the
society's accountant and auditor.

## Scheme master (`cssl_savings_schemes`)

Each scheme stores its terms as JSON validated by `savingsTermsSchema` (`@cssl/shared-validation`):

| Term | Meaning |
|---|---|
| `interestRate` | Percent per year |
| `interestMethod` | `DAILY_PRODUCT` (closing balance of every day) or `MIN_BALANCE_MONTHLY` (lowest balance from `minBalanceFromDay` to month end) |
| `dayCountBasis` | `ACT_365F`, `ACT_360`, `ACT_ACT`, `30_360` (daily product only) |
| `postingFrequency` | `MONTHLY`, `QUARTERLY`, `HALF_YEARLY`, `YEARLY`, counted from the financial-year start month |
| `minInterestPosting` | Interest below this is not credited; the period stays open and accumulates into the next credit |
| `roundingMode`, `roundingUnit` | Rounding of the credited interest |
| `minOpeningBalance`, `minBalance`, `maxBalance` | Opening deposit and balance limits |
| `maxDepositPerTxn`, `maxWithdrawalPerTxn`, `maxWithdrawalsPerMonth` | Per-transaction and monthly limits (blank = none) |
| `withdrawalApprovalAbove` | Withdrawals strictly above this amount need a checker (blank = never) |
| `interestOnClosure` | Credit interest up to the closure date when the account is closed |

An account copies the scheme terms when it is opened (`cssl_savings_accounts.terms`). Editing a scheme only
affects accounts opened afterwards.

## Workflow

| Operation | Permission | Maker-checker | Notes |
|---|---|---|---|
| Open account | `savings.open` | `SAVINGS_ACCOUNT_OPENING` (checker needs `savings.approve`) | Member must be active; opening date on or after admission. The account number (`SAVINGS_ACCOUNT` series, `{BRANCH}/SB/{SEQ:6}`) and the opening deposit are posted on approval. |
| Deposit | `savings.deposit` (amount ceiling per role) | No | Allowed while active or under a debit freeze. |
| Withdrawal | `savings.withdraw` (amount ceiling per role) | `SAVINGS_WITHDRAWAL` above `withdrawalApprovalAbove` | Minimum balance, per-transaction and monthly limits are re-checked under the row lock when posting. |
| Freeze / unfreeze | `savings.freeze` | `SAVINGS_STATUS_CHANGE` | `DEBIT` freeze blocks withdrawals and closure; `TOTAL` blocks every transaction. Interest is still credited. |
| Close | `savings.close` | `SAVINGS_CLOSURE` | Credits interest to the closure date (if configured, regardless of the posting threshold), pays out the balance, sets status `CLOSED`. |
| Credit interest | `savings.interest.run` | No | Queues the `savings.interest` job (BullMQ, or in-process without Redis). |

Approval levels per action come from the `approval.policies` setting. An action with no policy needs one
checker (fail safe), so databases seeded before this release still require approval.

Value dates: never in the future, never before the opening date, never inside a period whose interest is
already credited, and withdrawals/closure never before the last transaction (so no past day can go negative).

A member with a pending, active or frozen savings account cannot be closed (`MEMBER_HAS_BALANCES`).

## Concurrency and integrity

- Every money operation locks the account row (`SELECT … FOR UPDATE`), re-validates, posts the voucher,
  inserts the transaction and updates the balance summary in one database transaction.
- `cssl_ck_savings_accounts_balance` (`balance >= 0`) is the database-level backstop against overdraft.
- `cssl_savings_transactions` is append-only (trigger `cssl_trg_savings_transactions_immutable`).
- `cssl_vw_savings_balance_mismatches` lists accounts whose balance summary differs from the ledger
  (sub-ledger `SAVINGS` = account id). It must be empty.

## Interest posting

`POST /savings/interest-runs { periodEnd, schemeId?, branchId? }` with a month-end `periodEnd` that is not in
the future. For each active or frozen account due on that date, the job computes interest from the day after
`interest_credited_to_date` (or the opening date) to `periodEnd` with `computeSavingsInterest` and posts it.

Idempotency per period is enforced three times: the account's `interest_credited_to_date`, the unique
`(account_id, interest_to_date)` on transactions, and the voucher source key
`SAVINGS_INTEREST / <account id> / PERIOD:<periodEnd>`. Re-running a period credits nothing.

Interest earned but not yet credited is computed live (account page and `GET /savings/interest/accrued`).
Period-end provisioning vouchers for accrued interest belong to the closing process (Phase 11).

## Accounting mappings (base seed, editable per scheme)

| Event | Component | Default account | Voucher |
|---|---|---|---|
| `SAVINGS_DEPOSIT` | `SAVINGS_DEPOSIT` | 2101 Savings Deposits | Receipt: Dr cash/bank, Cr 2101 |
| `SAVINGS_WITHDRAWAL` | `SAVINGS_DEPOSIT` | 2101 | Payment: Dr 2101, Cr cash/bank |
| `SAVINGS_INTEREST` | `INTEREST_EXPENSE`, `SAVINGS_DEPOSIT` | 5101 Interest on Savings Deposits, 2101 | Journal: Dr 5101, Cr 2101 |
| `SAVINGS_CLOSURE` | `SAVINGS_DEPOSIT` | 2101 | Payment: Dr 2101, Cr cash/bank |

Mappings resolve with the scheme id as `scheme_key`, so a scheme can have its own ledger accounts.
Savings lines carry `member_id` and sub-ledger `SAVINGS` / account id.

## API (`/api/v1/savings`)

| Method | Path | Permission |
|---|---|---|
| GET | `/schemes` | `savings.view` |
| POST, PUT | `/schemes`, `/schemes/:id` | `savings.schemes.manage` |
| GET | `/accounts?q&status&schemeId&memberId&branchId&page&pageSize` | `savings.view` |
| POST | `/accounts` (Idempotency-Key) | `savings.open` |
| GET | `/accounts/:id`, `/accounts/:id/transactions?from&to` | `savings.view` |
| POST | `/accounts/:id/deposits`, `/accounts/:id/withdrawals` (Idempotency-Key) | `savings.deposit`, `savings.withdraw` |
| POST | `/accounts/:id/status-change`, `/accounts/:id/closure` (Idempotency-Key) | `savings.freeze`, `savings.close` |
| GET | `/accounts/:id/pdf/statement|passbook?lang=en|gu|en+gu&from&to` | `savings.view` |
| POST | `/interest-runs` (Idempotency-Key) | `savings.interest.run` |
| GET | `/interest-runs`, `/interest-runs/:id`, `/interest/accrued?asOf&branchId&schemeId` | `savings.view` |

Amounts are strings; dates are `YYYY-MM-DD`. Errors use the `SAVINGS_*` codes in `@cssl/shared-types`.
