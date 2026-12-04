# Accounting books and closing (Phase 11, rules Phase 11)

Phase 11 adds the following on top of the accounting kernel from Phase 2:
- manual vouchers and opening balances, posted through maker-checker;
- the books (day book, cash book, bank book, general ledger) and the financial statements;
- bank reconciliation from imported statements;
- branch day close and year-end closing with carry-forward.

Every posting still goes through `cssl_sp_post_voucher`, so the kernel's balance, immutability and period-lock triggers apply unchanged.

The statement layouts, the cash-flow categories and the closing method are a configurable template, subject to review by the society's auditor and legal advisor.

## Manual vouchers

`POST /accounting/manual-vouchers` creates a request.
- Permission: `accounting.vouchers.create`, with an amount ceiling.
- The endpoint is `@Idempotent`.
- The request goes into `cssl_manual_vouchers` (number series `MANUAL_VOUCHER`, `{BRANCH}/{FY}/MV{SEQ:6}`) and is submitted as approval action `MANUAL_VOUCHER`.
- The checker needs `accounting.vouchers.approve`.

On approval, the request is locked (`FOR UPDATE`), validated again and posted:
- event code `MANUAL_VOUCHER`;
- source `MANUAL / <id> / POST`;
- `manual = true`.

A rejected request becomes `REJECTED / FAILED`. A posted request is never edited. To correct one, reverse its voucher through the existing `VOUCHER_REVERSAL` request; this marks the manual voucher `REVERSED`.

"Cash-like" means an account flagged `is_cash` or `is_bank`.

| Rule | Error |
|---|---|
| Debits = credits, at least one line on each side, at least 2 lines (Zod and DB) | `validation:voucherUnbalanced`, `voucherBothSides`, `voucherMinLines` |
| Not dated in the future | `VOUCHER_FUTURE_DATE` |
| Accounts are postable, active and allow manual posting | `ACCOUNT_MANUAL_POSTING_BLOCKED` |
| RECEIPT: debits are all cash-like and no credit is | `VOUCHER_RULE_RECEIPT` |
| PAYMENT: credits are all cash-like and no debit is | `VOUCHER_RULE_PAYMENT` |
| CONTRA: every line is cash-like | `VOUCHER_RULE_CONTRA` |
| JOURNAL: no line is cash-like | `VOUCHER_RULE_JOURNAL` |
| A bank GL line must be a bank account of the voucher's branch | `VOUCHER_BANK_BRANCH` |
| Period open, branch day not closed | `PERIOD_CLOSED`, `BRANCH_DAY_CLOSED` |

### Opening balances

`POST /accounting/opening-balances` (`accounting.openingBalances.manage`) creates an `OPENING` manual voucher.
- It must be dated on the first day of the first financial year (`OPENING_DATE_INVALID`).
- It may not use income or expense accounts (`VOUCHER_RULE_OPENING`).
- It may use system-only accounts (for example member deposits), because it brings balances in from the earlier books.
- It goes through the same maker-checker as other manual vouchers.

## Books and statements

All reports read `cssl_ledger_entries` and are scoped to the user's branches (`accounting.books.view`). A branch filter gives the branch ledger. The member ledger is the Phase 5 member statement.

| Report | Endpoint | Notes |
|---|---|---|
| Day book | `GET /accounting/books/day-book` | Vouchers with their lines, paged, with the period total |
| Ledger | `GET /accounting/books/ledger?book=ACCOUNT\|CASH\|BANK` | Opening, period debit/credit, closing, running balance, counter accounts. CASH = all `is_cash` accounts; BANK = one bank account's GL (its own branch) |
| Trial balance | `GET /accounting/statements/trial-balance` | Opening, period and closing columns per account; `balanced` flag |
| Profit and loss | `GET /accounting/statements/profit-and-loss` | Income and expenditure by group; excludes FY closing vouchers |
| Balance sheet | `GET /accounting/statements/balance-sheet` | Assets, liabilities, owned funds, with the current year's unclosed surplus shown separately; `balanced` flag |
| Cash flow | `GET /accounting/statements/cash-flow` | Direct method (details below); `reconciles` flag |

Cash-flow detail: the method groups the non-cash side of every cash/bank voucher by `cssl_account_groups.cash_flow_category`. The seed sets the categories: EQUITY → FINANCING, fixed assets and investments → INVESTING, everything else → OPERATING. The `reconciles` flag checks the result against the change in the cash and bank balances.

The admin screens (Books, Statements) print with the browser. PDF and Excel export is planned for Phase 17.

## Bank reconciliation

Importing a statement:
- `POST /accounting/bank-statements` takes lines that the browser parsed from a bank CSV (`lib/csv.ts`). The header names are matched (date, description, reference, debit/credit or amount, balance). The upload is capped at 5,000 lines.
- Each line gets a SHA-256 row hash, so re-importing the same file skips lines that already exist (`BANK_STATEMENT_EMPTY` when nothing is new).

Matching:
- A statement deposit (credit) matches a debit to the bank's GL. A withdrawal matches a credit.
- The amount must be the same, and each side can be matched only once. The DB enforces this with a unique `ledger_entry_id` and a CHECK that ties `MATCHED` to that id.
- Auto-match pairs lines with entries greedily, on the nearest date within the tolerance (3 days by default).
- Manual match, unmatch, ignore and restore are done per line (`accounting.bankReconciliation.manage`).

`GET /accounting/bank-reconciliation/statement?asOf=` returns the reconciliation statement:
- `book balance − deposits not credited + payments not debited + bank credits not in books − bank debits not in books`;
- compared with the last imported statement balance on or before the date.

## Branch day close

`POST /accounting/day-closes` (`accounting.dayClose.manage`) closes a branch's business day:
- The day must not be in the future.
- The cash counted must equal the book cash, which is opening + receipts − payments of the `is_cash` accounts (`DAY_CLOSE_CASH_MISMATCH`).
- The row stores all the figures; a DB CHECK keeps book cash = opening + receipts − payments.

Once the day is closed, the trigger `cssl_trg_accounting_vouchers_day_open` rejects any voucher of that branch dated on it (`BRANCH_DAY_CLOSED`, HTTP 409).

Concurrency: the trigger takes a shared advisory lock per branch and day, and the close takes the exclusive lock (`cssl_sp_lock_branch_day`). A posting that is in flight therefore either finishes before the close counts the cash, or it waits for the close and is then rejected.

The summary screen warns about the following; they do not block the close:
- pending approvals;
- manual vouchers for the day still awaiting approval;
- unsettled agent cash.

Reopening (`/day-closes/:id/reopen`) needs society-wide scope for `accounting.dayClose.manage` and a reason. It is audited.

## Period lock and year-end closing

Period close and lock are the Phase 4 controls. The year-end close works as follows:

1. `GET /financial-years/:id/closing` returns the readiness checks:
   - the year has ended (society business date);
   - no open periods;
   - earlier years are closed;
   - a surplus account is mapped (`FY_CLOSING / SURPLUS → 3201`);
   - ledger debits = credits;
   - (warning only) manual vouchers still pending;
   - (warning only) whether the next year exists.
2. `POST …/closing/preview` runs the real routine inside a transaction that is rolled back. It returns the closing vouchers, the net surplus and the number of balances carried forward.
3. `POST …/closing` (`financialYears.close`, `@Idempotent`) submits approval action `FY_CLOSING` with the preview figures. The checker also needs `financialYears.close`. Accountants do not have it by default.
4. On approval, `cssl_sp_close_financial_year` runs. In one transaction it:
   - creates the next year if it is missing;
   - posts one JOURNAL voucher per branch on the last day of the year, which zeroes every income and expense account against 3201 (source `FY_CLOSING`, event `FY_CLOSING`);
   - writes `cssl_fy_opening_balances` for the next year (cumulative balance per account and branch, non-zero only; immutable);
   - locks every period and marks the year CLOSED;
   - completes the `cssl_fy_closings` row.

How the routine posts into a year whose periods are locked:
- `cssl_fn_open_period` and the day-close trigger allow a non-open period only while an `IN_PROGRESS` closing row exists for the current transaction id (`cssl_fn_closing_in_progress`).
- That bypass is never visible to any other transaction.
- After the routine, every posting into the year fails with `FINANCIAL_YEAR_CLOSED` / `PERIOD_CLOSED`.

The view `cssl_vw_fy_opening_balance_mismatches` compares the carried-forward balances with the ledger and must be empty. The Financial Years screen shows that check under "Opening balances".

"Repeatable on a copy" means the routine is deterministic for the same ledger. The e2e test closes a year and checks the vouchers and opening balances. The preview runs the same routine and rolls it back, and gives the same lines as the real close.

## Mappings and seed

| Event / component | Account |
|---|---|
| `MANUAL_VOUCHER` | — (lines carry their own accounts) |
| `FY_CLOSING / SURPLUS` | 3201 Surplus / Deficit (Profit and Loss Account) |

Approval policies `MANUAL_VOUCHER` and `FY_CLOSING` are seeded with one level.

New permissions:
- `accounting.vouchers.create`
- `accounting.vouchers.approve`
- `accounting.openingBalances.manage`
- `accounting.books.view`
- `accounting.bankReconciliation.manage`
- `accounting.dayClose.manage`
- `financialYears.close`

## Not yet done

- Period-end interest provisioning vouchers (savings, RD, FD and loan accruals) are not generated. Interest is still recognised as in Phases 6–9.
- Voucher narrations stay in English; bilingual narration templates are still to come.
- The cash-flow category is set per account group in the seed; there is no screen to change it.
- Approval execution does not run at SERIALIZABLE isolation. The FY close relies on its row locks and on the single `cssl_fy_closings` row per year.
