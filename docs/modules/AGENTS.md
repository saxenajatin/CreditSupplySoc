# Agents, collections, settlement and commission (Phase 10, rules Phases 9 admin and 13 commission)

Field agents collect RD installments, loan repayments and savings deposits from members. Every cash collection
posts at once to the member's account against the **agent clearing account** (1301, sub-ledger `AGENT_CLR` per
agent). At the end of the day the agent hands the cash in and a **settlement** clears the balance, with any
difference recorded as a shortage (1302, sub-ledger `AGENT_SHT`) or an excess (2301, sub-ledger `AGENT_EXC`).
Commission is computed monthly from configurable plans by the financial engine (`computeCommission`), accrued on
approval and paid with an optional recovery of the agent's shortage. Commission rules, cash limits and the receipt
wording are a configurable template, subject to review by the society's auditor and legal advisor.

## Masters

| Object | Table | Notes |
|---|---|---|
| Area | `cssl_agent_areas` | Per branch; code unique per branch. Code and branch cannot change. |
| Commission plan | `cssl_commission_plans` | Rule validated by `commissionRuleSchema`, plus rounding mode and unit. Code cannot change. Edits apply to commission computed afterwards; each commission keeps a snapshot of the rule it used. |
| Agent | `cssl_agents` | One per user (`cssl_uq_agents_user_id`). The user must be an active staff user of the branch with the `FIELD_AGENT` role. Code from number series `AGENT_CODE` (`{BRANCH}/AG/{SEQ:4}`). Optional area, plan and cash limit. The user cannot change. The branch can change only with no allocated accounts, no cash held and no pending digital collections (`AGENT_ALLOCATION_INVALID`, reason `BRANCH_CHANGE_BLOCKED`). |
| Allocation | `cssl_agent_allocations` | RD, loan or savings account of the agent's branch. One current agent per account (`cssl_uq_agent_allocations_account_active`); allocating an account that has another agent ends the old allocation the day before. Rows are never deleted (history). When an agent is created, RD accounts already assigned to the user (Phase 7 `agent_user_id`) are imported from the later of the joining date and the account opening date. Reassigning the RD agent on the RD screen keeps the allocation in sync. |
| Target | `cssl_agent_targets` | Per agent and month: collection amount and number of different accounts. |
| Attendance | `cssl_agent_attendance` | One row per agent and day: `PRESENT`, `ABSENT`, `HALF_DAY`, `LEAVE`, with check-in and check-out times from the mobile app (`/agents/me/check-in`, `/agents/me/check-out`). Not in the future, not before joining. |

## Collections

`POST /agents/collections` (`agents.collect`, amount ceiling, `@Idempotent`). A field agent collects for themself;
staff recording on behalf of an agent pass `agentId`.

| Check | Error |
|---|---|
| Agent active; account allocated to the agent on the value date | `AGENT_INACTIVE`, `AGENT_ACCOUNT_NOT_ALLOCATED` |
| Value date not in the future | `validation:futureDate` |
| Cash held + this collection within the agent's cash limit | `AGENT_CASH_LIMIT_EXCEEDED` |
| Digital modes only when enabled (setting `agent.features.digitalCollectionsEnabled`, off in the base seed) | `AGENT_DIGITAL_DISABLED` |
| Late fee only on RD | `validation:lateFeeRdOnly` |
| Account rules (RD advance/partial, savings limits, loan allocation) | the module's own errors |

- **Idempotent client IDs.** Each collection carries a `clientTxnId` generated on the device. It is unique in the
  database (`cssl_uq_agent_collections_client_txn_id`) and checked again under the agent row lock. Repeating the
  same request returns the original collection with `duplicate: true` and never posts again. The same ID with
  different facts is refused (`IDEMPOTENCY_KEY_MISMATCH`, reason `CLIENT_TXN_ID_REUSED`). A concurrent race is
  answered with the winner.
- **Cash** posts in the same transaction through the account module (`rd.collectInTx`, `savings.depositInTx`,
  `loans.repayInTx`) with the settlement side replaced by agent clearing: Dr 1301 (`AGENT_CLR`, agent) / Cr the
  member's account. A receipt number from `AGENT_RECEIPT` (`{BRANCH}/{FY}/AR{SEQ:7}`) and a random verification
  token are stored.
- **Digital** (UPI, bank transfer) is stored as `PENDING_VERIFICATION` with no posting.
  `POST /agents/collections/:id/verify` (`agents.collections.verify`, `@Idempotent`): the verifier must be neither
  the person who recorded it nor the agent (`MAKER_CANNOT_CHECK`). `VERIFY` posts to the chosen bank account on a
  date between the collection date and today; `REJECT` stores the reason.
- Collection rows are append-only: a trigger (`cssl_trg_agent_collections_guard`) allows only the pending → posted /
  rejected transition and linking to a settlement or commission. Delete and truncate are blocked.

### Receipts and QR verification

`GET /agents/collections/:id/receipt?lang=en|gu|en+gu` renders an A5 PDF with a QR code for
`RECEIPT_VERIFY_URL/{token}` (env, default `http://localhost:5173/verify/receipt`). The public endpoint
`GET /public/receipts/:token` (no sign-in, throttled) returns `valid` and masked details only: receipt number,
date, amount, mode, account type, the last four digits of the account, the member's and agent's first name with
initials, branch and society. The admin web serves the page at `/verify/receipt/:token`.

## Settlement

| Step | Permission | Notes |
|---|---|---|
| Preview | `agents.view` | `GET /agents/:id/settlement-preview?upTo`: posted cash collections not yet settled, the expected total, any pending settlement and the shortage outstanding. |
| Submit | `agents.settle` (amount ceiling), `@Idempotent` | One pending settlement per agent (`AGENT_SETTLEMENT_PENDING`, plus a unique index). Takes the unsettled cash collections dated up to the settlement date, computes the shortage or excess from the cash received, takes a number from `AGENT_SETTLEMENT` (`{BRANCH}/{FY}/ST{SEQ:6}`) and links the collections. Approval `AGENT_SETTLEMENT` (checker needs `agents.settle`). |
| Approve | — | Posts one voucher (below). Status `SETTLED`. |
| Reject | — | Unlinks the collections, which return to the cash to settle. Status `REJECTED`. |

Settlement voucher (`AGENT_SETTLEMENT`, receipt):

| Line | Dr | Cr |
|---|---|---|
| Cash (branch cash account) | received | |
| 1302 Agent cash shortage (`AGENT_SHT`, agent) | shortage | |
| 1301 Agent collection clearing (`AGENT_CLR`, agent) | | expected |
| 2301 Agent cash excess (`AGENT_EXC`, agent) | | excess |

After approval the agent's clearing balance for the settled collections is exactly zero. The shortage stays on the
agent's sub-ledger until recovered.

## Commission

1. **Compute** (`POST /agents/commissions/compute`, `agents.commission.manage`, `@Idempotent`) for a finished month
   (`AGENT_COMMISSION_PERIOD_OPEN` otherwise), optionally per branch. For each agent with a plan: posted collections
   dated up to the month end with no commission yet (late-verified collections of earlier months are included).
   The base is the collection amount; RD late fees are society income and earn no commission. Skips are reported
   (`PLAN_INACTIVE`, `ALREADY_COMPUTED`, `NO_COLLECTIONS`, `ZERO_COMMISSION`). Each result stores totals, a breakdown
   per account type and the rule snapshot, links its collections and goes for approval `AGENT_COMMISSION`. One live
   commission per agent and month (`cssl_uq_agent_commissions_agent_period_active`).
2. **Approve:** accrual voucher on the approval date: Dr 5201 commission expense / Cr 2302 commission payable
   (`AGENT_COM`, agent). Status `APPROVED`. Rejection unlinks the collections (they can be computed again).
3. **Pay** (`POST /agents/commissions/:id/pay`, `agents.commission.manage`, amount ceiling, `@Idempotent`): Dr 2302
   commission / Cr cash or bank paid / Cr 1302 shortage recovered. Recovery cannot exceed the shortage outstanding or
   the commission (`AGENT_RECOVERY_EXCEEDS_SHORTAGE`, `params.max`). With full recovery the voucher is a journal.
   Status `PAID`.

Rule types (`@cssl/financial-engine` `CommissionRule`): `FIXED_PER_TRANSACTION`, `PERCENT_OF_COLLECTION`, `SLAB`
(`FLAT`: the whole amount at the rate of its slab; `INCREMENTAL`: each band at its own rate) and `PRODUCT_WISE` (a
rule per account type plus an optional default). Each rule takes an optional monthly minimum and maximum.

## Reconciliation and reports

- `cssl_vw_agent_clearing_mismatches`: per agent, posted unsettled cash collections against the 1301 sub-ledger
  balance. Must be empty.
- `cssl_vw_agent_commission_mismatches`: approved unpaid commission against the 2302 sub-ledger balance. Must be
  empty.
- `GET /agents/reports/clearing`: cash held, in pending settlement, to settle, shortage outstanding, commission
  payable, with both views.
- `GET /agents/reports/collections?from&to`: count and amount per agent for cash posted, digital posted, pending and
  rejected.
- `GET /agents/reports/targets?month`: target against collected amount and accounts, with achievement %.

## Permissions

| Permission | Purpose |
|---|---|
| `agents.view` | Agents, collections, settlements, commissions, reports (branch scoped) |
| `agents.manage` | Areas, plans, agents, allocations, targets |
| `agents.attendance.manage` | Mark attendance |
| `agents.collect` | Record collections (amount ceiling). Field agents hold only this and use the `/agents/me/...` routes for their own data. |
| `agents.collections.verify` | Verify or reject digital collections |
| `agents.settle` | Submit and approve settlements (amount ceiling) |
| `agents.commission.manage` | Compute, approve and pay commission (amount ceiling) |

## Admin screens

Agents (list, detail with overview, accounts, collections, settlement, commission, targets and attendance tabs),
collections (filters, record, verify, receipt), settlements and settlement detail, commission (compute, pay), the
attendance register, areas, commission plans (rule editor) and reports (cash position, collection summary, targets).
The digital collections switch is under Admin → Policies → Agents.

## Tests

`apps/api/test/agents.e2e.test.ts` (20 tests):
- Cash collections post to 1301.
- Duplicate client IDs (concurrent, retry, replay with the idempotency key, mismatch) post once.
- Cash limit, allocation and identity checks.
- The digital flag, and verify/reject maker-checker.
- Append-only collection rows.
- Settlement: exact (1301 back to zero), shortage (1302) and excess (2301), and rejection.
- Commission of 62.00 accrued on 3,100 and paid with a 40.00 shortage recovery (22.00 paid).
- Target report, receipt PDF and public verification.
- Agent self scope, RD reassignment sync and the blocked branch change.

## Known gaps

- Tax deduction on commission (TDS) is not applied. The society's auditor and tax advisor must confirm the
  treatment before commission is paid.
- The agent mobile app (offline queue, signature, printing) is Phase 14. The API for it (`/agents/me/...`, client
  IDs, check-in) is in place.
- Commission is computed on request; there is no scheduled monthly run.
- Admin agent screens have not been checked in a browser.
