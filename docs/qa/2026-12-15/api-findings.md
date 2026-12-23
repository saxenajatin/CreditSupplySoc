# API QA findings — Cooperative Credit & Supply Society API

Date: 2026-12-15. Tester: automated grey-box QA (Claude Code).
Target: NestJS API (`apps/api`) run in-process by the jest e2e harness on an **isolated embedded Postgres** (one cloned, migrated DB per suite file). The dev API (port 3100) and the dev DB were not touched.

Suites (all new, under `apps/api/qa/`, outside the CI `test/` root):

| File | Covers |
|---|---|
| `qa/routes.ts` | Parses every controller decorator (281 routes: method, path, @Public, @RequirePermission, @UserTypes, @Idempotent) |
| `qa/route-sweep.qa.test.ts` | Every route without token / with CUSTOMER / STAFF / AUDITOR / FIELD_AGENT tokens; malformed + unknown ids; junk bodies; report fuzzing |
| `qa/scope-idor.qa.test.ts` | Two branches: list + by-id branch scope; file-id IDOR; customer-app IDOR; agent-app IDOR |
| `qa/money.qa.test.ts` | Idempotency, concurrency (double spend, limits, maker-checker races), amount/date validation, frozen/closed accounts, day close, closed period, ceilings, counter module, append-only (API + DB triggers), voucher balance |
| `qa/auth-files.qa.test.ts` | Lockout (incl. concurrent), refresh rotation/reuse, logout, disabled user, role removal, password reset, CSRF header, OTP brute force / reuse / rate limit, files MIME/size/purpose/ownership |
| `qa/transitions.qa.test.ts` | Invalid status transitions and double-execution races (pending accounts, double closure, approvals, service requests, settlements, member closure) |
| `qa/qa-helpers.ts`, `qa/jest.config.js` | Shared fixtures + result recorder; jest config (`roots: qa/`, same global setup as CI) |

Rerun (Git Bash, from `apps/api`):

```
npx jest -c qa/jest.config.js --runInBand
# optional: QA_RESULTS_DIR=<dir> to write the per-case JSON used for the table below
```

A failing jest test = a bug (tests assert the correct behaviour). Every row below was executed; nothing is marked PASS without running it.

## (c) Totals

| Created | Executed | PASS | FAIL | BLOCKED |
|---|---|---|---|---|
| 102 cases (100 jest tests) | 102 | 86 | 16 | 0 |

The 16 failing cases come from **7 distinct bugs** (BUG-API-01 … BUG-API-07). The sweep cases (API-002 … API-013, API-016) each call every relevant route (one case = up to 281 requests).

Intended behaviour checked against DEVELOPMENT_RULES / module docs before filing. Rejected as not-a-bug:
- FIELD_AGENT reaching `/members`, `/members/:id/ledger`, `/counter/receipts*`, `/accounting/bank-accounts` through `members.view`: documented (COUNTER.md §Receipts, members.view granted by design). Recorded as inventory API-010 / API-126.
- AUDITOR gets `403 FORBIDDEN` (not `READ_ONLY_ROLE`) when the write permission was never granted to the role at all. `READ_ONLY_ROLE` is only for write grants given to a read-only role. Still refused (API-218).
- Customer of a member closed through the API loses access (the closure disables the customer user, API-318 PASS). An earlier draft that closed the member by a direct DB update kept access; that is not reachable through the API, so it is not filed.

## (a) Test cases

| ID | Area | Role | Scenario | Expected | Actual | Result |
|---|---|---|---|---|---|---|
| API-001 | Route sweep | - | Parse every @Get/@Post/@Put/@Patch/@Delete route | >= 280 routes | 281 routes | PASS |
| API-002 | Route sweep | anonymous | Call 274 non-public routes without a token | 401 on all | all 401 | PASS |
| API-003 | Route sweep | anonymous | List @Public routes | GET /api/v1/health, GET /api/v1/setup/status, POST /api/v1/auth/login, POST /api/v1/auth/refresh, POST /api/v1/auth/otp/request, POST /api/v1/auth/otp/verify, GET /api/v1/public/receipts/:token | GET /api/v1/public/receipts/:token, POST /api/v1/auth/login, POST /api/v1/auth/refresh, POST /api/v1/auth/otp/request, POST /api/v1/auth/otp/verify, GET /api/v1/health, GET /api/v1/setup/status | PASS |
| API-004 | Auth | anonymous | alg=none / garbage bearer token on GET /members | 401 | 401 SESSION_EXPIRED, 401 SESSION_EXPIRED | PASS |
| API-005 | Route sweep | CUSTOMER | Call 244 staff-only routes with a customer token | 403 on all | all 403 | PASS |
| API-006 | Route sweep | SOCIETY_ADMIN | Call 23 customer-only routes with a staff token | 403 on all | all 403 | PASS |
| API-007 | Route sweep | AUDITOR | Call 117 mutating staff routes (excluding /auth/*) | 403 FORBIDDEN/READ_ONLY_ROLE; never 2xx/5xx | no 2xx/5xx | PASS |
| API-008 | Route sweep | AUDITOR | Inventory: mutating routes whose guard admits a read-only role (service must refuse; probed with real ids in API-219) | refused by service with real ids | POST /api/v1/approvals/:id/cancel → 404 NOT_FOUND; POST /api/v1/files → 422 VALIDATION_FAILED | PASS |
| API-009 | Route sweep | FIELD_AGENT | Call 221 routes needing a permission the agent lacks | 403 on all | all 403 | PASS |
| API-010 | Route sweep | FIELD_AGENT | Inventory of routes gated only by members.view (granted to FIELD_AGENT) | read-only member lookups | GET /api/v1/accounting/bank-accounts; GET /api/v1/counter/receipts; GET /api/v1/counter/receipts/:id; GET /api/v1/counter/receipts/:id/pdf; POST /api/v1/files; GET /api/v1/members; GET /api/v1/members/documents/expiring; GET /api/v1/members/:id; GET /api/v1/members/:id/ledger; GET /api/v1/members/:id/pdf/:doc | PASS |
| API-011 | Validation | SOCIETY_ADMIN | 116 routes with :id = "not-a-uuid" | 400/404/422 | all 4xx | PASS |
| API-012 | Validation | SOCIETY_ADMIN | 46 GET routes with an unknown UUID | 404 | all 404 | PASS |
| API-013 | Validation | SOCIETY_ADMIN | 116 mutating routes with {} and junk bodies | never 5xx | no 5xx | PASS |
| API-014 | Validation | SOCIETY_ADMIN | Malformed JSON / array body on POST /members/duplicate-check | 400/422 | 400 VALIDATION_FAILED, 422 VALIDATION_FAILED | PASS |
| API-015 | Validation | SOCIETY_ADMIN | POST /members firstName 10k chars / gender ROBOT / {}; GET /members?page=-1&pageSize=100000; ?q=SQL-ish | 422 x4; search 200 with 0 rows | 422 VALIDATION_FAILED, 422 VALIDATION_FAILED, 422 VALIDATION_FAILED, 422 VALIDATION_FAILED, search 200 total=0 | PASS |
| API-016 | Validation | SOCIETY_ADMIN | 17 reports (+export) with malformed uuid / SQL-ish / impossible dates | never 5xx | no 5xx (17 reports) | PASS |
| API-101 | Branch scope | BRANCH_MANAGER (HO) | GET /members and /members?branchId=<B2> | no B2 rows (403 or filtered) | default 200 leak=false; ?branchId=B2 200 leak=true (2 rows) | FAIL |
| API-102 | Branch scope | BRANCH_MANAGER (HO) | GET /savings/accounts and /savings/accounts?branchId=<B2> | no B2 rows (403 or filtered) | default 200 leak=false; ?branchId=B2 200 leak=true (1 rows) | FAIL |
| API-103 | Branch scope | BRANCH_MANAGER (HO) | GET /rd/accounts and /rd/accounts?branchId=<B2> | no B2 rows (403 or filtered) | default 200 leak=false; ?branchId=B2 200 leak=true (1 rows) | FAIL |
| API-104 | Branch scope | BRANCH_MANAGER (HO) | GET /counter/receipts and /counter/receipts?branchId=<B2> | no B2 rows (403 or filtered) | default 200 leak=false; ?branchId=B2 200 leak=true (1 rows) | FAIL |
| API-105 | Branch scope | BRANCH_MANAGER (HO) | GET /accounting/vouchers and /accounting/vouchers?branchId=<B2> | no B2 rows (403 or filtered) | default 200 leak=false; ?branchId=B2 200 leak=true (3 rows) | FAIL |
| API-106 | Branch scope | BRANCH_MANAGER (HO) | GET /agents and /agents?branchId=<B2> | no B2 rows (403 or filtered) | default 200 leak=false; ?branchId=B2 200 leak=true (1 rows) | FAIL |
| API-107 | Branch scope | BRANCH_MANAGER (HO) | GET /savings/interest/accrued?branchId=<B2> | 403 or no B2 accounts | 200 leak=true | FAIL |
| API-108 | Branch scope | COLLECTION_MANAGER (HO) | /agents/attendance, /agents/reports/targets, /agents/reports/clearing, /agents/areas with ?branchId=<B2> | no B2 agent | /agents/attendance 200; /agents/reports/targets 200; /agents/reports/clearing 200; /agents/areas 200 | FAIL |
| API-109 | Branch scope | BRANCH_MANAGER (HO) | GET /approvals (inbox) | no B2 approvals | 200 leak=false | PASS |
| API-110 | Branch scope | BRANCH_MANAGER (HO) | dashboard / day book / day-closes with ?branchId=<B2> | 403 | all refused | PASS |
| API-111 | Branch scope | BRANCH_MANAGER (HO) | 16 direct GETs of B2 rows | 403/404 | all refused | PASS |
| API-112 | Branch scope | DEPOSIT_OFFICER / BRANCH_MANAGER (HO) | Deposit, withdraw, RD collect, counter collection on B2 accounts | 403, nothing posted | 403 FORBIDDEN_BRANCH, 403 FORBIDDEN_BRANCH, 403 FORBIDDEN_BRANCH, 403 FORBIDDEN_BRANCH; txns 2→2 | PASS |
| API-113 | Branch scope | BRANCH_MANAGER (HO) | Approve B2 approval, freeze B2 savings, verify/delete B2 KYC doc | 403/404 | 403 FORBIDDEN_BRANCH, 403 FORBIDDEN_BRANCH, 403 FORBIDDEN_BRANCH, 403 FORBIDDEN_BRANCH | PASS |
| API-114 | Files IDOR | BRANCH_MANAGER (HO) | POST /members/<HO member>/documents with fileId of a B2 member's KYC upload, then GET /files/<id> | 422/403 on attach; 403 on read | attach 201; read 200 | FAIL |
| API-115 | Files IDOR | BRANCH_MANAGER (HO) | PUT /members/<HO member>/photo with a photo file uploaded by a B2 user (unattached) | 403/422 (file not owned) | 200 | FAIL |
| API-116 | Files IDOR | SOCIETY_ADMIN | PUT /society/logo with fileId of a member-document upload | 422 (purpose society-logo only) | 200 | FAIL |
| API-117 | Files IDOR | CUSTOMER | GET /files/<another member's KYC file> | 403/404 | 403 FORBIDDEN | PASS |
| API-118 | Customer IDOR | CUSTOMER | Other member's savings/RD detail, statement, PDF, counter/agent receipt PDFs | 404 | all refused | PASS |
| API-119 | Customer IDOR | CUSTOMER | GET / message / cancel another member's service request | 404 | 404 NOT_FOUND, 404 NOT_FOUND, 404 NOT_FOUND | PASS |
| API-120 | Customer IDOR | CUSTOMER | Service request referencing another member's account | 422 SERVICE_REQUEST_ACCOUNT_INVALID | 422 SERVICE_REQUEST_ACCOUNT_INVALID | PASS |
| API-121 | Auth IDOR | CUSTOMER | DELETE /auth/sessions/<a staff user's session id> | 403/404, session stays live | 404 NOT_FOUND; revoked=false | PASS |
| API-122 | Files | CUSTOMER | POST /files?purpose=member-document | 403 | 403 FORBIDDEN | PASS |
| API-123 | Agent IDOR | FIELD_AGENT | Agent B: list own accounts, collect on A's account, collect with agentId=A | not listed; 4xx | listed=false; 422 AGENT_ACCOUNT_NOT_ALLOCATED; 403 FORBIDDEN | PASS |
| API-124 | Agent IDOR | FIELD_AGENT | Agent B reads A's collection/receipt/agent record | 403/404 | all refused | PASS |
| API-125 | Agent IDOR | FIELD_AGENT | GET /members?branchId=<B2>; GET /savings/accounts/<unallocated> | no B2 members; 403 | 200 leak=true; 403 FORBIDDEN | FAIL |
| API-126 | Agent IDOR | FIELD_AGENT | GET /counter/receipts (gated by members.view, documented in COUNTER.md) | branch-scoped list (documented behaviour) | 200 rows=0 | PASS |
| API-201 | Idempotency | DEPOSIT_OFFICER | Deposit replayed with the same Idempotency-Key | same body, one txn | 201/201 differing fields: none replayHeader=true; txns +1 | PASS |
| API-202 | Idempotency | DEPOSIT_OFFICER | Same key, different amount | 422 IDEMPOTENCY_KEY_MISMATCH | 422 IDEMPOTENCY_KEY_MISMATCH | PASS |
| API-203 | Idempotency | DEPOSIT_OFFICER | Deposit key reused on withdrawal with identical body | 422 IDEMPOTENCY_KEY_MISMATCH | 422 IDEMPOTENCY_KEY_MISMATCH | PASS |
| API-204 | Idempotency/Concurrency | DEPOSIT_OFFICER | 6 parallel deposits with one Idempotency-Key | one txn; others 201 replay or 409 IN_PROGRESS | statuses 201,201,201,201,201,201; txns +1 | PASS |
| API-205 | Idempotency | DEPOSIT_OFFICER | No key / 3-char key / key with spaces | 400 IDEMPOTENCY_KEY_REQUIRED | 400 IDEMPOTENCY_KEY_REQUIRED, 400 IDEMPOTENCY_KEY_REQUIRED, 400 IDEMPOTENCY_KEY_REQUIRED | PASS |
| API-206 | Money validation | DEPOSIT_OFFICER | Deposit with negative / zero / 3-decimal / exponent / JSON number / 17-digit / junk amounts | 422 for each, nothing posted | all 422; txns +0 | PASS |
| API-207 | Money validation | DEPOSIT_OFFICER | Deposit amount "૧૦૦" | 201, amount 100.00 | 201 amount=100 | PASS |
| API-208 | Money validation | DEPOSIT_OFFICER | Deposit above maxDepositPerTxn; 16-digit deposit & withdrawal | 422 | 422 SAVINGS_LIMIT_EXCEEDED, 422 SAVINGS_LIMIT_EXCEEDED, 422 SAVINGS_MIN_BALANCE | PASS |
| API-209 | Money validation | DEPOSIT_OFFICER | valueDate tomorrow / 2025-02-30 / before opening / 1900-01-01 | 422 | 422 SAVINGS_VALUE_DATE_INVALID, 422 VALIDATION_FAILED, 422 SAVINGS_VALUE_DATE_INVALID, 422 SAVINGS_VALUE_DATE_INVALID | PASS |
| API-210 | Validation | DEPOSIT_OFFICER | remarks 5000 chars; paymentMode BITCOIN | 422 | 422 VALIDATION_FAILED, 422 VALIDATION_FAILED | PASS |
| API-211 | Concurrency | DEPOSIT_OFFICER | 8 parallel withdrawals of 400 from balance 1000 (min 100) | 2 succeed, balance 200, no 5xx | 2 succeeded [201,422,201,422,422,422,422,422]; balance 200.00, last balance_after 200.00 | PASS |
| API-212 | Concurrency | DEPOSIT_OFFICER | 6 parallel withdrawals, scheme maxWithdrawalsPerMonth = 2 | <= 2 succeed | 2 succeeded [201,201,422,422,422,422] | PASS |
| API-213 | Concurrency | DEPOSIT_OFFICER | 8 parallel deposits of 1000 into balance 1000, maxBalance 5000 | 4 succeed, balance 5000 | 4 succeeded; balance 5000.00 | PASS |
| API-214 | Concurrency/Counter | BRANCH_MANAGER | 8 parallel vs 8 serial counter RD collections of one installment (advance limit 3) | same number accepted; no 5xx | parallel 3 [422,422,422,201,422,201,422,201], serial 3 [201,201,201,422,422,422,422,422] | PASS |
| API-215 | Maker-checker race | BRANCH_MANAGER x3 | Withdrawal 6000 (> approval limit) approved by 3 checkers in parallel | exactly one withdrawal, balance 14000, no 5xx | statuses 409 APPROVAL_NOT_PENDING,200,409 APPROVAL_NOT_PENDING,409 APPROVAL_NOT_PENDING; txns +1; balance 14000.00 | PASS |
| API-216 | Account state | DEPOSIT_OFFICER / BRANCH_MANAGER | TOTAL freeze, then deposit / withdraw / counter collection | 4xx on all | status FROZEN; 409 SAVINGS_ACCOUNT_FROZEN, 409 SAVINGS_ACCOUNT_FROZEN, 409 SAVINGS_ACCOUNT_FROZEN | PASS |
| API-217 | Account state | DEPOSIT_OFFICER / BRANCH_MANAGER | Close account, then deposit / counter / close again | 4xx on all | status CLOSED; 409 SAVINGS_ACCOUNT_NOT_ACTIVE, 409 SAVINGS_ACCOUNT_NOT_ACTIVE, 409 SAVINGS_ACCOUNT_NOT_ACTIVE | PASS |
| API-218 | RBAC | AUDITOR | Deposit and counter collection | 403 (FORBIDDEN or READ_ONLY_ROLE) | 403 FORBIDDEN, 403 FORBIDDEN | PASS |
| API-219 | RBAC | AUDITOR | POST /approvals/:id/cancel, /decision, POST /files (guards admit read permissions) | 403 (READ_ONLY_ROLE) | 403 FORBIDDEN, 403 FORBIDDEN, 403 FORBIDDEN | PASS |
| API-220 | Accounting | SOCIETY_ADMIN | POST /accounting/vouchers/<savings voucher>/reversal | 409 IMMUTABLE_RECORD (REVERSE_FROM_SOURCE_MODULE) | 409 IMMUTABLE_RECORD | PASS |
| API-221 | Accounting | SOCIETY_ADMIN + ACCOUNTANT | Two pending reversal requests for one voucher, both approved | second refused (409) at request or approval; 1 reversal | requests 201, 409 APPROVAL_PENDING_EXISTS; decisions 200; reversals 1 | PASS |
| API-222 | Accounting | BRANCH_MANAGER | Close HO day, then deposit / counter collection dated today | 409 BRANCH_DAY_CLOSED | close 201; 409 BRANCH_DAY_CLOSED, 409 BRANCH_DAY_CLOSED | PASS |
| API-223 | Accounting | SOCIETY_ADMIN | Close current period, then deposit / counter collection | 4xx (period closed), no 5xx | close 200; 409 PERIOD_CLOSED, 409 PERIOD_CLOSED | PASS |
| API-224 | RBAC ceiling | DEPOSIT_OFFICER (ceiling 1000) | Deposit 1500, deposit 1000, counter savings line 1500 | 403 FORBIDDEN_AMOUNT, 201, 403 | 403 FORBIDDEN_AMOUNT, 201, 403 FORBIDDEN_AMOUNT | PASS |
| API-225 | Counter | BRANCH_MANAGER | Mixed SAVINGS+RD; with other member's account; RD type with savings id; unknown account; unknown member | 201 then 4xx x4; 1 receipt | 201, 422 VALIDATION_FAILED, 422 VALIDATION_FAILED, 422 VALIDATION_FAILED, 404 NOT_FOUND; receipts +1 | PASS |
| API-226 | Counter | BRANCH_MANAGER | line amount 0 / -5; 200 lines; RD late fee 99,999,999 | 422 | 422 VALIDATION_FAILED, 422 VALIDATION_FAILED, 422 VALIDATION_FAILED, 422 RD_LATE_FEE_EXCEEDS_DUE | PASS |
| API-227 | Append-only | SOCIETY_ADMIN | PATCH/PUT/DELETE on savings account, voucher, counter receipt | 404/405 | 404 NOT_FOUND, 404 NOT_FOUND, 404 NOT_FOUND, 404 NOT_FOUND, 404 NOT_FOUND, 404 NOT_FOUND | PASS |
| API-228 | Append-only (DB) | DB (app role) | UPDATE/DELETE/TRUNCATE on 9 non-empty financial tables (empty skipped: cssl_agent_collections, cssl_fd_transactions, cssl_loan_transactions) | all blocked by triggers | TRUNCATE cssl_approval_actions | FAIL |
| API-229 | Accounting invariants | - | SUM(Dr)=SUM(Cr) per voucher; savings balance = last balance_after; no source posted twice | 0 / 0 / 0 | unbalanced 0; balance mismatches 0 ; duplicate sources 0 | PASS |
| API-301 | Auth | ACCOUNTANT | 5 sequential wrong passwords, then the right one | ACCOUNT_LOCKED | INVALID_CREDENTIALS,INVALID_CREDENTIALS,INVALID_CREDENTIALS,INVALID_CREDENTIALS,ACCOUNT_LOCKED; right → 401 ACCOUNT_LOCKED | PASS |
| API-302 | Auth/Concurrency | ACCOUNTANT | 20 parallel wrong passwords (policy: lock after 5), then the right password | account locked; right password refused with ACCOUNT_LOCKED | codes INVALID_CREDENTIALS; failed_login_count=1; locked_until=null; right → 200 | FAIL |
| API-303 | Auth | anonymous | Wrong password vs unknown username | identical 401 INVALID_CREDENTIALS | 401 INVALID_CREDENTIALS vs 401 INVALID_CREDENTIALS | PASS |
| API-304 | Auth | ACCOUNTANT (disabled) | Disable user, then use existing access and refresh tokens | 401 / 401 | 401 ACCOUNT_DISABLED, 401 SESSION_EXPIRED | PASS |
| API-305 | Auth | ACCOUNTANT | Remove role, reuse access token on GET /accounting/vouchers | 200 then 403 | 200 → 403 FORBIDDEN | PASS |
| API-306 | Auth | SOCIETY_ADMIN → ACCOUNTANT | Reset password, then old access/refresh tokens | 401 / 401 | reset 201; 401 SESSION_EXPIRED, 401 SESSION_EXPIRED | PASS |
| API-307 | Auth | ACCOUNTANT | POST /auth/change-password with wrong currentPassword | 4xx | 422 INVALID_CREDENTIALS | PASS |
| API-308 | Auth | ACCOUNTANT | refresh → refresh → replay first token → use newest | REFRESH_TOKEN_REUSED, then newest refused | 401 REFRESH_TOKEN_REUSED, 401 SESSION_EXPIRED | PASS |
| API-309 | Auth/Concurrency | ACCOUNTANT | 5 parallel refreshes with one refresh token | <= 1 usable successor, no 5xx | statuses 401,200,401,401,401; usable successors 0 | PASS |
| API-310 | Auth | ACCOUNTANT | Logout, then refresh with the old refresh token | 401 | 401 SESSION_EXPIRED | PASS |
| API-311 | Auth | ACCOUNTANT (web) | Cookie refresh without / with X-Requested-With: cssl-admin | 403 / 200 | 403 FORBIDDEN, 200 | PASS |
| API-312 | Auth | anonymous | refresh with random / missing / numeric token | 401 / 401 / 4xx | 401 SESSION_EXPIRED, 401 SESSION_EXPIRED, 422 VALIDATION_FAILED | PASS |
| API-313 | Auth/OTP | CUSTOMER | 5 wrong OTPs then the right one | OTP_INVALID x5, then OTP_TOO_MANY_ATTEMPTS | OTP_INVALID,OTP_INVALID,OTP_INVALID,OTP_INVALID,OTP_INVALID; right → 401 OTP_TOO_MANY_ATTEMPTS | PASS |
| API-314 | Auth/OTP/Concurrency | anonymous | 30 parallel wrong OTP guesses on one challenge (budget 5) | <= 5 guesses evaluated (rest OTP_TOO_MANY_ATTEMPTS) | 30 evaluated as OTP_INVALID; attempts column=30 | FAIL |
| API-315 | Auth/OTP/Concurrency | CUSTOMER | 5 parallel verifies with the correct OTP | exactly 1 session | 5 sessions [200,200,200,200,200] | FAIL |
| API-316 | Auth/OTP | anonymous | 6 OTP requests for one mobile in 15 min; request for a non-member mobile | 6th → 429; non-member gets the same 200 body | 200,200,200,200,200,429; non-member 200 | PASS |
| API-317 | Auth/OTP | anonymous | Correct OTP for a mobile that is not an ACTIVE member | 401 INVALID_CREDENTIALS | 401 INVALID_CREDENTIALS | PASS |
| API-318 | Auth/Customer | CUSTOMER | Member status set to CLOSED while the app session is live; then /customers/me and refresh | 4xx and 401 (only ACTIVE members may use the app) | member status CLOSED; before 200; after 401 ACCOUNT_DISABLED; refresh 401 SESSION_EXPIRED | PASS |
| API-319 | Files | BRANCH_MANAGER | Upload text/html, .exe, SVG with script, HTML declared image/png | 415 FILE_TYPE_NOT_ALLOWED | 415 FILE_TYPE_NOT_ALLOWED, 415 FILE_TYPE_NOT_ALLOWED, 415 FILE_TYPE_NOT_ALLOWED, 415 FILE_TYPE_NOT_ALLOWED | PASS |
| API-320 | Files | BRANCH_MANAGER | Upload 6 MB PNG (limit 5 MB) and 21 MB PNG (multer cap 20 MB) | 413 / 413 | 413 FILE_TOO_LARGE, 413 FILE_TOO_LARGE | PASS |
| API-321 | Files | BRANCH_MANAGER | purpose=../../etc; no file part; purpose=society-logo without society.manage | 422 / 422 / 403 | 422 VALIDATION_FAILED, 422 VALIDATION_FAILED, 403 FORBIDDEN | PASS |
| API-322 | Files | BRANCH_MANAGER x2 | Upload with filename ../../../evil".png; other user downloads; owner downloads | 403 for other; owner 200 with encoded filename | upload 201; other 403 FORBIDDEN; own 200 cd=inline; filename="evil_.png" | PASS |
| API-323 | Files | BRANCH_MANAGER | GET /files/<uuid> anonymous; unknown uuid; ../../etc/passwd | 401 / 404 / 400 | 401 UNAUTHENTICATED, 404 NOT_FOUND, 400 VALIDATION_FAILED | PASS |
| API-401 | Status transitions | DEPOSIT_OFFICER / BRANCH_MANAGER | Deposit / withdraw / RD collect / counter on PENDING accounts | 4xx | 409 SAVINGS_ACCOUNT_NOT_ACTIVE, 409 SAVINGS_ACCOUNT_NOT_ACTIVE, 409 RD_ACCOUNT_NOT_ACTIVE, 409 SAVINGS_ACCOUNT_NOT_ACTIVE | PASS |
| API-402 | Status transitions | BRANCH_MANAGER | Two closure requests (second while first pending), both approved | second refused at request or approval; one CLOSURE txn | requests 201, 409 APPROVAL_PENDING_EXISTS; decisions 200; closures 1 | PASS |
| API-403 | Status transitions | BRANCH_MANAGER | UNFREEZE an ACTIVE account; FREEZE a CLOSED account | 4xx / 4xx | 409 SAVINGS_INVALID_STATUS_TRANSITION, 409 SAVINGS_INVALID_STATUS_TRANSITION | PASS |
| API-404 | Maker-checker | DEPOSIT_OFFICER / BRANCH_MANAGER | Maker decides own; cancel after approval; reject after approval | 403 / 409 / 409 | 403 FORBIDDEN, 409 APPROVAL_NOT_PENDING, 409 APPROVAL_NOT_PENDING | PASS |
| API-405 | Status transitions | BRANCH_MANAGER | RESOLVED → IN_PROGRESS; RESOLVED → REJECTED | 4xx / 4xx | resolve 200; 409 SERVICE_REQUEST_NOT_OPEN, 409 SERVICE_REQUEST_NOT_OPEN | PASS |
| API-406 | Concurrency/Agents | COLLECTION_MANAGER | 4 parallel settlement submissions for one agent | one settlement; others 4xx; no 5xx | collection 201; 409 AGENT_SETTLEMENT_PENDING,409 AGENT_SETTLEMENT_PENDING,201,409 AGENT_SETTLEMENT_PENDING; settlements 1 | PASS |
| API-407 | Status transitions | BRANCH_MANAGER | Close a member who has an ACTIVE savings account | refused (member stays ACTIVE) | request 409 MEMBER_HAS_BALANCES; final 409 MEMBER_HAS_BALANCES; status ACTIVE | PASS |
| API-408 | Accounting invariants | - | SUM(Dr)=SUM(Cr) after the transition tests | 0 unbalanced | 0 | PASS |

## (b) Bug list

### BUG-API-01 — Branch scope bypass: `?branchId=<other branch>` overrides the branch filter on list endpoints
- **Module:** members, savings, rd, fd, loans, accounting (vouchers, manual vouchers), counter, agents
- **Role:** any branch-scoped staff user (BRANCH_MANAGER, DEPOSIT_OFFICER, LOAN_OFFICER, COLLECTION_MANAGER, **FIELD_AGENT**, ACCOUNTANT with a branch grant …)
- **Severity:** **High** (confidentiality: other branches' member PII such as name, mobile and member no., plus account balances, receipts, vouchers and agent cash positions; violates rules §8 "Branch scope is applied automatically to queries")
- **Steps:** HO-scoped BRANCH_MANAGER token:
  `GET /api/v1/members?branchId=<B2 id>` (and the same for `/savings/accounts`, `/rd/accounts`, `/counter/receipts`, `/accounting/vouchers`, `/agents`, `/savings/interest/accrued`, `/agents/attendance`, `/agents/reports/targets`, `/agents/reports/clearing`, `/agents/areas`). FIELD_AGENT (HO): `GET /members?branchId=<B2>`.
- **Expected:** `403 FORBIDDEN_BRANCH`, or an empty list. The same lists *without* `branchId` are correctly filtered.
- **Actual:** `200` with the B2 rows. API-101 members `200 (2 rows: B2 member + pending B2 applicant)`, API-102 savings `200 (1 row)`, API-103 RD `200 (1 row)`, API-104 counter receipts `200 (1 row)`, API-105 vouchers `200 (3 rows)`, API-106 agents `200 (1 row)`, API-107 accrued interest `200` (lists B2 account), API-108 attendance / targets / clearing / areas `200` with the B2 agent / area, API-125 FIELD_AGENT members `200` with the B2 member.
- **Root cause:** the where-clause spreads `branchFilter()` (`branch_id: { in: scope }`), then spreads `{ branch_id: q.branchId }`, which **replaces** the scope key:
  - `apps/api/src/modules/members/members.service.ts:127-128`
  - `apps/api/src/modules/savings/savings.service.ts:149-150` (list), `:756-757` (accrued)
  - `apps/api/src/modules/rd/rd.service.ts:247-248`
  - `apps/api/src/modules/fd/fd.service.ts:181-182` (FD list: same code, not executed)
  - `apps/api/src/modules/loans/loans.service.ts:528-529` (loan list: same code, not executed)
  - `apps/api/src/modules/accounting/accounting.service.ts:152-153` (vouchers)
  - `apps/api/src/modules/accounting/manual-vouchers.service.ts:94-95` (same code, not executed)
  - `apps/api/src/modules/counter/counter.service.ts:214-215`
  - `apps/api/src/modules/agents/agents.service.ts:147` (areas), `:228-229` (list), `:443` (targets), `:478` (attendance)
  - `apps/api/src/modules/agents/collections.service.ts:666` (clearing report), `:709` (collection summary: same code, not executed)
  Endpoints that do it right already call `this.access.assert(p, perm, { branchId: q.branchId })` first, e.g. books.service.ts:226, day-close.service.ts:71, fd.service.ts:306 (maturities), loans.service.ts:634, service-requests.service.ts:161, reports.service.ts `branchSql`.
- **Recommended fix:** in every list, when `q.branchId` is given, call `this.access.assert(p, perm, { branchId: q.branchId })` (or return no rows), or combine the filters with `AND: [branchFilter, { branch_id: q.branchId }]`. Better still, add one helper in `AccessService` (e.g. `scopedBranchWhere(p, perm, requestedBranchId)`) and a regression test per list endpoint.

### BUG-API-02 — File-id IDOR: any stored file can be attached to a member or loan you control, then downloaded
- **Module:** members (documents / photo / signature), loans (documents / securities), files
- **Role:** any staff with `members.documents.manage` (BRANCH_MANAGER, LOAN_OFFICER, DEPOSIT_OFFICER) or `loans.apply`
- **Severity:** **High** (KYC documents such as PAN or Aadhaar images of members in other branches, or of files other users uploaded, can be read; rules §9 KYC confidentiality)
- **Steps:**
  1. B2 manager uploads `POST /files?purpose=member-document` and attaches it with `POST /members/<B2 member>/documents`.
  2. HO manager: `POST /api/v1/members/<HO member>/documents {"fileId":"<B2 file id>","documentType":"PAN","documentNo":"ZZZZZ9999Z"}`
  3. HO manager: `GET /api/v1/files/<B2 file id>`
  Also: `PUT /members/<HO member>/photo {"fileId": <photo uploaded, unattached, by a B2 user>}`.
- **Expected:** attach refused (`403`/`422`: the file is not yours or is already attached elsewhere); download `403`.
- **Actual:** attach `201`, download `200` with the B2 member's document (API-114). The photo attach also succeeds: `200` (API-115).
- **Root cause:** `members.service.ts:524-527` (`addDocument`) and `:513-516` (`setImage`) check only `purpose` and MIME. They never check `uploaded_by`, the branch, or whether the file is already attached. `loans.service.ts:250-253` (`assertLoanFile`) has the same gap. `files.controller.ts:52-60` authorises a download by `findFirst` over *any* member that references the file, so a second attachment grants access.
- **Recommended fix:** at attach time, require `file.uploaded_by === p.userId` (or same branch and still unattached) and refuse files already referenced. Add a unique constraint on `cssl_member_documents.file_id` and the loan document/security `file_id`. In `download`, authorise against **all** owners of the file, so access is denied if any owner is out of scope.

### BUG-API-03 — Society logo can be set to any file (e.g. a member's KYC document)
- **Module:** society / files. **Role:** SOCIETY_ADMIN (`society.manage`). **Severity:** Medium
- **Steps:** `PUT /api/v1/society/logo {"fileId":"<member-document file id>"}`
- **Expected:** `422` (only `purpose = society-logo` image files).
- **Actual:** `200`; `logo_file_id` now points at a KYC document, which then appears in the society logo slot (rendered on PDFs, including customer receipts and statements) (API-116).
- **Root cause:** `apps/api/src/modules/society/society.service.ts:86-88` (`setLogo`) does not check the file's purpose, type or existence.
- **Fix:** load the stored file and require `purpose === 'society-logo'` and an `image/*` content type.

### BUG-API-04 — Account lockout bypassed by concurrent wrong-password attempts
- **Module:** auth (`POST /auth/login`). **Role:** anonymous attacker vs. any staff user. **Severity:** **High** (password brute force; the per-IP throttle is the only limit left)
- **Steps:** send 20 parallel `POST /api/v1/auth/login {"username":"par","password":"bad-guess","clientApp":"agent-mobile"}`, then log in with the correct password.
- **Expected:** after 5 failures the account is locked (`locked_until` set); the correct password gets `401 ACCOUNT_LOCKED`.
- **Actual:** all 20 return `INVALID_CREDENTIALS`; afterwards `failed_login_count=1`, `locked_until=null`; the correct password then gets `200` with tokens (API-302). Sequential attempts do lock (API-301 PASS).
- **Root cause:** read-modify-write on the counter: `apps/api/src/modules/auth/auth.service.ts:91-101` reads `user.failed_login_count` (read before the slow Argon2 verify) and writes `failed + 1`. Concurrent requests overwrite each other.
- **Fix:** increment atomically, e.g. `UPDATE cssl_users SET failed_login_count = failed_login_count + 1 WHERE id = $1 RETURNING failed_login_count` (or `prisma.user.update({ data: { failed_login_count: { increment: 1 } } })`), then lock when the returned value is at least `maxFailedLogins`. Optionally take a row lock or advisory lock per username.

### BUG-API-05 — OTP 5-attempt budget bypassed by concurrent guesses
- **Module:** auth (`POST /auth/otp/verify`). **Role:** anonymous attacker vs. any member's mobile. **Severity:** **High** (customer account takeover by brute-forcing a 6-digit OTP; the only remaining limit is the per-IP throttle, 10/min, which a distributed attacker avoids)
- **Steps:** request an OTP for a member mobile, then send 30 parallel `POST /api/v1/auth/otp/verify {"mobile":"…","purpose":"CUSTOMER_LOGIN","code":"1000xx",…}` with distinct wrong codes.
- **Expected:** at most 5 guesses are evaluated; the rest get `OTP_TOO_MANY_ATTEMPTS`.
- **Actual:** all 30 are evaluated (`OTP_INVALID`), and `attempts` ends at 30 (API-314). The sequential limit works (API-313 PASS).
- **Root cause:** check-then-increment at `apps/api/src/modules/auth/auth.service.ts:299-302`. `attempts >= 5` is read once per request before the atomic increment.
- **Fix:** claim an attempt atomically before comparing: `UPDATE cssl_otp_challenges SET attempts = attempts + 1 WHERE id = $1 AND attempts < 5 AND consumed_at IS NULL RETURNING …`. Zero rows means `OTP_TOO_MANY_ATTEMPTS`. Also consider a per-mobile guess limit across challenges.

### BUG-API-06 — One OTP can be redeemed several times concurrently (multiple sessions)
- **Module:** auth (`POST /auth/otp/verify`). **Role:** CUSTOMER / attacker holding an intercepted OTP. **Severity:** Medium
- **Steps:** five parallel `POST /auth/otp/verify` calls with the same correct code.
- **Expected:** exactly one session; the others `401 OTP_EXPIRED`.
- **Actual:** `200` x5, so five independent sessions or refresh tokens (API-315).
- **Root cause:** `apps/api/src/modules/auth/auth.service.ts:304` marks the challenge consumed with an unconditional `update` after a non-locking `findFirst({ consumed_at: null })`.
- **Fix:** `updateMany({ where: { id, consumed_at: null }, data: { consumed_at: now } })` and continue only when `count === 1` (the same pattern the refresh-token code already uses at line 202-205).

### BUG-API-07 — Append-only table `cssl_approval_actions` can be TRUNCATEd
- **Module:** database / governance. **Role:** application DB role. **Severity:** Low (defence in depth: maker-checker decision history can be wiped without a trace; UPDATE and DELETE are blocked)
- **Steps:** `TRUNCATE cssl_approval_actions CASCADE` (run inside a rolled-back transaction by the test).
- **Expected:** blocked like `cssl_audit_logs`, vouchers, voucher lines, ledger entries and transaction tables, which all have a `BEFORE TRUNCATE … FOR EACH STATEMENT` trigger.
- **Actual:** allowed (API-228). UPDATE, DELETE and TRUNCATE were blocked on the other 8 non-empty financial tables tested.
- **Root cause:** `database/sql/003_governance.sql:13-15` defines only the row-level UPDATE/DELETE trigger. A static scan finds the same missing TRUNCATE trigger on `cssl_agent_settlements`, `cssl_agent_commissions`, `cssl_fy_opening_balances`, `cssl_fy_closings` (not executed: tables empty in the run; some, such as allocations, service requests and report templates, may be mutable by design).
- **Fix:** add `CREATE TRIGGER cssl_trg_approval_actions_no_truncate BEFORE TRUNCATE ON cssl_approval_actions FOR EACH STATEMENT EXECUTE FUNCTION cssl_tf_block_update_delete();` and the same for the other append-only tables. Revoke TRUNCATE from the runtime role in `999_lockdown.sql`.

### Code-review notes (not executed, not counted as bugs)
- `apps/api/src/modules/society/society.service.ts:143-156`: a LOCKED period can be reopened (`PUT /periods/:id/status {status:'OPEN'}`) by any user with society-wide `financialYears.manage`, with no maker-checker. Rules §5.6 require a recorded, approved override for postings into a locked period. Worth confirming with the owner.
- `POST /approvals/:id/cancel` (guard: `approvals.view`) and `POST /files` (guard: `members.view`) admit an AUDITOR past the guard. The services refuse it (`403 FORBIDDEN`, API-219), but the response is not `READ_ONLY_ROLE`, so a read-only write attempt may not be logged as such (rules §8 "rejected and logged").
