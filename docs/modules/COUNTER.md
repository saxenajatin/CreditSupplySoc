# Branch counter collections and receipts

A member can pay at the branch without an agent. Agents stay optional: an RD account needs no agent (`agent_user_id`
is optional), and any savings, RD or loan account can be paid at the counter whether or not an agent is allocated to it.

Staff in the admin web app (**Branch counter → Collect payment**, or **Collect payment** on the member page) pick a
member, see each account that can take money today, enter an amount per account and post everything as **one
transaction with one receipt**. The receipt wording and layout are a configurable template, subject to review by the
society's auditor and legal advisor.

## Which accounts appear

`GET /counter/members/:memberId/accounts` (needs `members.view` in the member's branch, plus any one of the collect
permissions below).

| Account | Shown when | Due shown |
|---|---|---|
| Savings | `ACTIVE`, or `FROZEN` with a freeze other than `TOTAL` (a debit freeze still takes deposits) | — |
| RD | `ACTIVE` | Installments due up to today and their amount; else the next installment |
| Loan | `ACTIVE` | Installment amount overdue up to today; else the next installment |

Each account carries `canCollect`, which is whether the signed-in user holds that account type's permission in the account's branch.
The screen shows the account but disables the amount when `canCollect` is false.

## Posting

`POST /counter/collections` (`@Idempotent`; `@Audit('counter.collect')`; validated by `counterCollectionSchema` in
`@cssl/shared-validation`).

| Rule | Error |
|---|---|
| 1 to 20 lines, each account at most once | `validation:counterNoLines`, `validation:counterTooManyLines`, `validation:counterDuplicateAccount` |
| Late fee only on RD lines | `validation:lateFeeRdOnly` |
| Every account belongs to the member | `validation:counterAccountNotMember` (field `lines.N.accountId`) |
| All accounts in one branch | `COUNTER_MIXED_BRANCHES` |
| Permission per line: RD `rd.collect`, savings `savings.deposit`, loan `loans.repay`; the amount ceiling for that permission applies to the sum of lines of that type | `FORBIDDEN`, `FORBIDDEN_BRANCH`, `FORBIDDEN_AMOUNT` |
| Value date not in the future | `validation:futureDate` |
| Non-cash payment needs a bank account and reference | `validation:*` from `paymentSchema` |

The receipt number comes from number series `RECEIPT`. Each line then posts through the same service method as a
single counter posting on that account (`RdService.collectInTx`, `SavingsService.depositInTx`,
`LoansService.repayInTx`). Each line gets its own balanced voucher, account transaction and the module's checks
(installment order, late fee, loan allocation, deposit limits). The debit side is:

- **Cash:** branch cash (1001). The receipt number is the payment reference on every line.
- **Bank transfer, cheque or UPI:** the chosen bank account's ledger. The bank reference is kept.

No agent clearing (1301) or settlement is involved. All lines and the receipt are written in one database
transaction. If any line fails, nothing posts and no receipt number is consumed.

### Tables

| Table | Notes |
|---|---|
| `cssl_counter_receipts` | Receipt no. (unique), verification token (unique), branch, member, value date, payment mode / reference / bank account, total, line count, remarks, posted by. |
| `cssl_counter_receipt_lines` | Account type and id, amount, late fee, source account transaction and voucher. Unique per (receipt, line no.) and (receipt, account). |

Both tables are append-only: `cssl_tf_block_update_delete` blocks update, delete and truncate.
CHECK constraints cover the following:

- Positive totals and amounts.
- Cash has no bank account, and non-cash has a reference.
- A late fee only on RD lines.

A deferred constraint trigger (`cssl_tf_counter_receipt_totals`) checks at commit that the receipt total and line count equal its lines. Otherwise it raises `CSSL_COUNTER_RECEIPT_UNBALANCED`. SQL is in `database/sql/013_counter.sql`.

## Receipts

| Endpoint | Permission | Purpose |
|---|---|---|
| `GET /counter/receipts?q&from&to&branchId&memberId&page&pageSize` | `members.view` (branch-scoped) | List with total collected |
| `GET /counter/receipts/:id` | `members.view` | Lines with account no., product and voucher no.; branch; bank account; who took the money |
| `GET /counter/receipts/:id/pdf?lang=en\|gu\|en+gu&paper=a5\|58mm\|80mm` | `members.view` | PDF: A5 sheet or 58 / 80 mm thermal roll, with QR code |
| `GET /public/receipts/:token` | public, throttled | QR verification; `kind: 'COUNTER'`, masked member name and account numbers, one row per account |
| `GET /customers/me/receipts`, `GET /customers/me/receipts/:id/pdf` | member (customer app) | Agent and counter receipts in one list (`kind`), newest first |

In the admin web app, **Branch counter → Counter receipts** lists receipts. A row opens the details, and a PDF can be
opened again in any paper size or language. The customer app shows counter receipts as "Paid at the branch counter",
listing each account when more than one was paid.

## Tests

`apps/api/test/counter.e2e.test.ts` (11 tests) covers:

- The account list, dues and `canCollect`.
- A cash receipt over RD + savings + loan posting Dr 1001 and never 1301, with balanced vouchers.
- An idempotent replay, and bank mode.
- Validation errors, and atomic rollback when one line fails.
- Permissions, and the list, detail and PDF endpoints.
- Public verification, and append-only enforcement.
- Receipts and their PDF in the customer app.
