# End-to-end QA report: web, member app and agent app (2026-12-15)

**Decision: NOT READY FOR PRODUCTION.** This rests on 5 High-severity bugs:

- 4 are security defects in the API.
- 1 crashes the member app's savings account screen.

No Critical bug was found. No workflow failed end to end. Money posting, idempotency, concurrency on withdrawals, voucher balance and append-only rules all held.

Detailed results are in the files below. Evidence for the bugs is in `evidence/`. The full screenshot set is in the session scratchpad and was not copied into the repository.

| File | Content |
|---|---|
| [api-findings.md](api-findings.md) | 102 API cases, 7 bugs, run on isolated throwaway databases |
| [web-findings.md](web-findings.md) | 179 admin web cases, 16 bugs, Playwright against the running dev stack |
| [mobile-findings.md](mobile-findings.md) | 36 member app and agent app cases, 3 bugs, Android emulator |
| `apps/api/qa/` | Reusable API QA suites. Rerun from `apps/api` with `npx jest -c qa/jest.config.js --runInBand` (fails while bugs are open) |

## 1. How the testing was done

| Layer | Method | Environment |
|---|---|---|
| Automated regression | `npm run ci`: build, i18n check, typecheck, lint, all unit and e2e suites | Local; e2e suites start their own throwaway Postgres |
| API, security and negative | New jest suites in `apps/api/qa/`; every controller route parsed and called per role | Isolated test databases (no dev data touched) |
| Admin web | Playwright (Edge headless) scripts: every route for 9 roles, en and gu, 1366px and 390px, forms, exports, workflows | Running dev stack: admin web :5173, API :3100, dev DB `cssl_dev` |
| Member app and agent app | adb-driven manual run with screenshots | Android emulator (API 36, x86_64 debug builds; JS from Metro). The physical phone was disconnected during the run. |
| Database | Prisma queries in the QA suites: voucher Dr = Cr, append-only triggers, row counts after races | Isolated test databases |

Data rule followed: data in the dev database was created only through the user interface. API tests that create data ran only on throwaway databases.

## 2. Module inventory

| Area | Count |
|---|---|
| API modules | 22: accounting, agents, approvals, audit, auth, counter, customer, dashboard, documents, fd, files, health, jobs, loans, members, rbac, rd, reports, savings, settings, society, users |
| API routes | 281 in 18 controllers. Agents 47, loans 33, customer 28, books 27, fd 21, society 20, rd 17, members 17, savings 16, users 13, accounting 11, auth 10, reports 8, counter 5, approvals 4, files 2, health 1, dashboard 1 |
| Public routes (no sign-in) | 7, all intended: health, login / refresh / OTP request / OTP verify, public receipt verification |
| Admin web routes | 55 in `App.tsx` plus detail pages reached by clicking a row, and the public `/verify/receipt/:token` |
| Member app screens | Home, Accounts, Savings, RD, FD, Loan, Shares, Statement, Receipts, Maturities, Requests, New request, Request, Profile, Nominees, Support, Settings, Change PIN, plus sign-in / OTP / PIN lock |
| Agent app screens | Home, Customers, Collect, Collect done, Edit collection, Sync queue, Queue item, History, Report, Settlement, Commission, More, Settings, Change PIN, plus sign-in / PIN lock |
| Workflows exercised | Member admission (maker-checker); savings deposit and withdrawal; RD, FD and loan postings; agent collection to settlement to commission; **counter collection with receipt (new)**; manual voucher approval; service requests; public receipt verification; reports export |
| Not present (on hold or not in scope) | Inventory (Phase 12), payroll (Phase 13), notifications (Phase 16) are on hold. Self-registration of members in the member app is not offered, because members are admitted at the branch. There is no document upload in the agent app and no forgot-password flow for staff; these are N/A, not failures. |

## 3. Roles and permissions

87 permissions. Grants come from `DEFAULT_ROLE_GRANTS` (`packages/shared-types`).

| Role | Permissions | Modules | Tested |
|---|---|---|---|
| SUPER_ADMIN | 87 | all | Web, API |
| SOCIETY_ADMIN | 87 | all | Web (qa.societyadmin), API |
| BRANCH_MANAGER | 64 | all but numberSeries, holidays, roles, bankAccounts | Web (manager@test.com), API |
| ACCOUNTANT | 40 | accounting, bank accounts, reports, deposits / loans read | Web (qa.accountant), API |
| LOAN_OFFICER | 14 | loans, members, approvals, reports | Web (qa.loanofficer), API |
| DEPOSIT_OFFICER | 20 | savings, rd, fd, members, approvals, reports | Web (qa.depositofficer), API |
| COLLECTION_MANAGER | 17 | agents, collections, deposits / loans read | Web (qa.collectionmanager), API |
| FIELD_AGENT | 2 | members.view, agents (own) | Web (agent@test.com), agent app, API |
| AUDITOR | 21, read-only | everything readable, no writes | Web (qa.auditor), API |
| CUSTOMER | 0 staff permissions; `/customers/me/*` only | own data | Member app, API |

Results by role:
- For all 9 staff roles, the web menu showed exactly the items that role's grants allow.
- Typing a forbidden URL showed the no-access card in every case except `/loans?new=1` (BUG-WEB-01, API still refuses).
- In the API, every non-public route returns 401 without a token, and customer tokens get 403 on all staff routes.
- Auditors and field agents never received a 2xx or 5xx on a route that should refuse them.
- **Branch scoping fails on list endpoints when `?branchId=` is passed** (BUG-API-01).

## 4. Results by application

| Suite | Cases | Pass | Fail | Blocked | Not tested |
|---|---|---|---|---|---|
| Automated regression (`npm run ci`) | all suites, including 279 API e2e tests in 16 suites | all | 0 | 0 | — |
| API, security and negative | 102 | 86 | 16 | 0 | 0 |
| Admin web | 179 | 158 | 19 | 2 | 0 |
| Member app | 21 | 18 | 1 | 0 | 2 |
| Agent app | 15 | 13 | 0 | 0 | 2 |
| **QA cases total** | **317** | **275** | **36** | **2** | **4** |

Executed: 313 of 317 cases (98.7 %). Pass rate of executed cases: 87.9 %. The 36 failing cases trace to 26 distinct bugs; several cases fail on the same bug.

### Admin web
- No crash, blank page or 5xx on any route for any role.
- Gujarati: no raw i18n keys anywhere. Two kinds of English remain:
  - Untranslated Zod messages (BUG-WEB-02).
  - English text stored as data (BUG-WEB-08, BUG-WEB-14).
- Forms: all 18 create forms validate an empty submit and send nothing, and duplicate checks work.
- Exports: 7 reports export to PDF, Excel and CSV.
- Session: logout then Back, garbage tokens, and silent refresh all behave correctly.
- Responsive (390px): pages are fine except the member detail header (BUG-WEB-10).
- Blocked:
  - Holiday edit: no holidays exist in the selected year.
  - Agent edit from the list: agents are edited on their detail page, not from the list.

### Member app
- Passed:
  - PIN lock, including a wrong PIN with attempts left.
  - Home totals that add up.
  - Accounts, Requests and More tabs.
  - RD, FD and loan detail screens.
  - Receipts list mixing agent and counter receipts, and PDF sharing.
  - Gujarati, offline error with retry, recovery when the connection returns, re-lock after restart.
  - The new-request form blocks an empty submit.
- **Failed: the savings account detail screen crashes** (BUG-MOB-01).
- Not tested: statement PDF, maturities, profile and nominee edit, change PIN, sign-out, biometrics (none enrolled on the emulator), and submitting a request or photo (to avoid creating data).

### Agent app
- Passed:
  - Password sign-in.
  - Home, customers list (only allocated accounts), sync queue.
  - History for 7 and 30 days, daily report, settlement, commission empty state.
  - Collect form across several accounts, and amount validation.
- The development-only credential prefill is intended (`__DEV__` only).
- Not tested live: offline collection → sync → member receipt (it would leave unsettled agent cash in dev data; covered by the automated agent-mobile suites). Check-in and check-out were not tested either.

## 5. Workflows across the apps

| Workflow | Result |
|---|---|
| Web counter collection → receipt PDF (A5, 58mm, 80mm; en, gu) → counter receipts list → member app receipt and PDF → public QR check | PASS. R0000002 (₹10) appeared in the member app within one refresh; the PDF shared from the phone; the verify page showed a genuine receipt |
| Web savings deposit → member app balance | PASS (13,850 → 13,870 after the two ₹10 postings) |
| Agent collections (04/12) → member receipts → settlement expected amount | PASS (100 + 750 + 4,443 = 5,293 in both apps) |
| RD dues: agent app vs member app | PASS (8 installments, ₹800 in both) |
| Loan next due date: agent app (and counter screen) vs member app | **FAIL**: 04/03/2027 vs 04/01/2027 (BUG-X-01) |
| Maker-checker: admin manual voucher → manager approval inbox | PASS (badge 1; reject needs remarks) |
| Two checkers approving at the same time; parallel withdrawals; idempotent replay | PASS (API suites) |

## 6. API and database checks

- **Passed:**
  - Idempotency replay and the same key with a different body.
  - Parallel withdrawals and over-withdrawal.
  - Monthly and balance limits, amount ceilings.
  - Frozen, closed and pending accounts; day close; closed period.
  - Counter module rules.
  - Customer and agent IDOR.
  - Every voucher balanced (Dr = Cr).
  - Database triggers block UPDATE and DELETE on financial tables.
  - No 5xx for malformed ids, junk bodies or report fuzzing.
- **Failed:**
  - Branch scope through `?branchId=` (BUG-API-01).
  - File ownership (BUG-API-02, BUG-API-03).
  - Race conditions in login lockout and OTP (BUG-API-04, -05, -06).
  - One table can be TRUNCATEd (BUG-API-07).

## 7. Bug list

26 bugs: **0 Critical, 5 High, 6 Medium, 15 Low.** Steps, evidence, root cause and fix for each are in the detail files.

| ID | Sev | App / module | Summary | Root cause |
|---|---|---|---|---|
| BUG-API-01 | High | API / all branch-scoped lists | `?branchId=<other branch>` returns another branch's members, accounts, vouchers, counter receipts and agent data to a branch-limited user, field agents included | `{branch_id: q.branchId}` spread after `branchFilter()` overrides it (e.g. `members.service.ts:127`, `counter.service.ts:215`, `savings`, `rd`, `accounting`, `agents`, `collections`) |
| BUG-API-02 | High | API / files, members, loans | Any staff user can attach another branch's KYC file to a member and then download it | No ownership or already-attached check (`members.service.ts:513-527`, `loans.service.ts:250-253`, `files.controller.ts:52-60`) |
| BUG-API-04 | High | API / auth | Parallel wrong passwords never trigger the lockout | Counter is read, incremented in code and written back (`auth.service.ts:91-101`) |
| BUG-API-05 | High | API / auth (customer OTP) | Parallel wrong OTPs bypass the 5-attempt limit (30 checked) | Count checked before it is incremented (`auth.service.ts:299-302`) |
| BUG-MOB-01 | High | Member app / savings detail | Opening the savings account crashes the screen | API returns `accruedInterest` as an object; the client types and formats it as a string (`customer-mobile/src/lib/data.ts:53`, `AccountScreens.tsx:74`) |
| BUG-API-03 | Medium | API / society logo | Logo can be set to any uploaded file (e.g. a KYC document), which then prints on PDFs | No purpose or type check (`society.service.ts:86-88`) |
| BUG-API-06 | Medium | API / auth (customer OTP) | One OTP gives several sessions when verified in parallel | "Used" flag set without checking it is still unused (`auth.service.ts:304`) |
| BUG-X-01 | Medium | Member app vs agent app / counter | Loan next due date differs (scheduled date vs date after the advance) | Two calculations: customer `position.nextDueDate` and `AgentsService.accountDues` |
| BUG-WEB-01 | Medium | Web / loans | `/loans?new=1` opens the application form for roles without `loans.apply` (API refuses the save) | `LoansPage.tsx:33` has no permission check |
| BUG-WEB-02 | Medium | Web / forms | Raw English Zod messages (gender, number-series template), also in Gujarati | Schemas without message keys; no global errorMap (`shared-validation/src/members.ts:73`, `settings.ts:106`) |
| BUG-WEB-03 | Medium | Web / loans | Asset class shown as raw code "STANDARD" | `pages/loans/shared.tsx:56-57` |
| BUG-API-07 | Low | DB / approvals | `cssl_approval_actions` can be TRUNCATEd (static scan finds the same on settlements, commissions, year opening and closing tables) | Row trigger only (`database/sql/003_governance.sql:13-15`) |
| BUG-AGT-01 | Low | Agent app / collect | Validation error not scrolled into view when Review is tapped | No scroll to the first invalid field |
| BUG-WEB-04 | Low | Web / bank accounts | Route guard `members.view` vs menu `bankAccounts.manage`; opening by URL fires 403 calls | `App.tsx:191` |
| BUG-WEB-05 | Low | Web / login | Deep link lost after sign-in | `LoginPage` ignores `state.from` |
| BUG-WEB-06 | Low | Web / profile | Raw role codes shown | `ProfilePage.tsx:30` |
| BUG-WEB-07 | Low | Web / profile | Language shown is stale after switching | `hooks.ts:73-81` |
| BUG-WEB-08 | Low | API + web / members | Status history reasons hard-coded in English | `members.service.ts:324,425` |
| BUG-WEB-09 | Low | Web / activity log | Raw error codes shown | `AuditPages.tsx:64` |
| BUG-WEB-10 | Low | Web / member detail | Header buttons overflow at 390px | `MemberDetailPage.tsx:624` (no wrap) |
| BUG-WEB-11 | Low | Web / counter receipts | "No counter receipts yet." shown for an empty filter result; From > To not validated | `CounterReceiptsPage.tsx` (new) |
| BUG-WEB-12 | Low | Web / counter | Success card labels the posted amount "Total to receive" | `CounterCollectionPage.tsx` (new) |
| BUG-WEB-13 | Low | Web / public verify page | Public page calls `/auth/refresh` (console 401s, uses the per-IP refresh limit) | `App.tsx:101` restores the session before the public-route check |
| BUG-WEB-14 | Low | Data / number series | Descriptions are English-only data | Seed data |
| BUG-WEB-15 | Low | Web / accessibility | `Alert` has no `role="alert"` | `ui.tsx:131` |
| BUG-WEB-16 | Low | Web / menu | Inconsistent label casing ("Member register" vs "Member Registration") | nav.json |

BUG-API-01 (counter list), BUG-WEB-11 and BUG-WEB-12 include code added today for counter collections.

### Checked and not filed (intended)
- Field agents can read members and counter receipts through `members.view` (documented).
- Auditors get `FORBIDDEN` rather than `READ_ONLY_ROLE` for permissions their role never had.
- Dev-only credential prefill in the agent app.
- The arm64 APK crashing on the x86_64 emulator: a build-target issue, not a product bug.

### Review notes (from reading the code, not executed)
- A single society-wide admin can reopen a LOCKED period with no maker-checker.
- Approval cancel and file upload let an auditor past the route guard; the service then refuses (403).

## 8. Data created in the dev database (through the user interface)

| Item | Status / action needed |
|---|---|
| Counter receipt HO/2026-27/R0000002, ₹10 cash to HO/SB/000001 (QA web agent) | Posted. Financial rows are append-only; leave or reverse through normal flows |
| Savings deposit ₹10 on HO/SB/000001 (QA web agent) | Posted |
| **Manual voucher request HO/2026-27/MV000002, ₹10 (Dr 2202 / Cr 3101)** | **Still pending in the manager's Approvals inbox.** Withdraw it as admin or reject it as manager |
| Users qa.societyadmin, qa.accountant, qa.loanofficer, qa.depositofficer, qa.collectionmanager, qa.auditor (@test.com), password `QaUser@2026` | Active. Keep for role testing or deactivate |
| Counter receipt HO/2026-27/R0000001, ₹100 by admin at 12:53 IST, no remarks | **Not created by the QA scripts.** Possibly a manual test; please confirm |
| Login and audit entries, a customer device session `qa-cli-device`, one failed admin login | Side effects only |

## 9. Production readiness

**NOT READY FOR PRODUCTION.** Before release:

1. Fix BUG-API-01. Branch isolation is a core control.
2. Fix the auth races (BUG-API-04, -05, -06) with atomic conditional updates.
3. Fix file ownership checks (BUG-API-02, -03).
4. Fix the member app savings crash (BUG-MOB-01). Add render tests with real API fixtures so changes to the API's response shape are caught.
5. Agree on one definition of "next due" (BUG-X-01).
6. Rerun `apps/api/qa`, the web scripts and the mobile checks. Also run the tests not executed here: agent offline collection with sync on a device, statement PDFs, profile and nominee edits.

The Medium and Low UI items can follow in a later release. Statutory wording, interest and fee rules remain a configurable template, subject to review by the society's auditor and legal advisor.

## 10. Fixes and re-test (2026-12-15, after the report)

The owner authorised fixing the 5 High and 6 Medium bugs. The 15 Low bugs and BUG-API-07 are still open.

| Bug | Fix | Re-test |
|---|---|---|
| BUG-API-01 | New `AccessService.branchWhere(p, permission, requestedBranchId)`: a requested branch outside the user's scope is refused with `FORBIDDEN_BRANCH` instead of replacing the scope. All 23 list queries that spread `branchFilter` and `branch_id` now use it (members, savings + accrued, RD, FD + maturities + interest, loans + overdue + reports, vouchers, manual vouchers, day book, day-close history, counter receipts, service requests, agents list/areas/targets/attendance/clearing/summary) | QA cases API-101 … API-108, API-125: PASS |
| BUG-API-02 | New `StorageService.assertAttachable`: a file can be attached only if it has the right purpose (and is an image where required), the caller uploaded it, and nothing references it yet (new error `FILE_NOT_AVAILABLE`, en + gu). Used by member photo, signature, KYC document, own photo (member app), loan documents and securities. Download now requires access to *every* record that references the file | API-114, API-115: PASS |
| BUG-API-03 | Society logo uses the same check with purpose `society-logo` and an image type | API-116: PASS |
| BUG-API-04 | Failed logins are counted with an atomic `increment`; the lock is set from the returned count. A successful login must also win an atomic "not locked" update, so a request already past the check cannot sign in after a parallel guess locked the account | API-302: PASS (API-301 sequential still PASS) |
| BUG-API-05 | An OTP attempt is claimed with one conditional update (`attempts < 5`, not consumed) before the code is compared | API-314: PASS (API-313 still PASS) |
| BUG-API-06 | The OTP is consumed with a conditional update; only one caller wins, the rest get `OTP_EXPIRED` | API-315: PASS |
| BUG-MOB-01 | `GET /customers/me/savings/:id` returns `accruedInterest` as the amount string again (the app contract), plus `accruedFrom`. Installed app builds work without an update. The e2e test now pins the string type instead of comparing it with the staff object | Emulator: savings HO/SB/000001 opens and shows "Interest earned so far ₹18.00" (`fix-04.png`) |
| BUG-X-01 | One definition of "next due" (`loans/next-due.ts`): the first upcoming installment the advance does not fully cover, and the part still to pay. Used by the loan position (staff detail, overdue report, member app) and by agent and counter dues | Live, loan HO/LN/000001: member app, staff loan detail and counter all show ₹4,443.00 on 04/03/2027 |
| BUG-WEB-01 | `/loans?new=1` opens the form only with `loans.apply` | Auditor: no dialog: PASS |
| BUG-WEB-02 | New `formErrorMap` in `@cssl/shared-validation` turns every Zod issue without an explicit message into a `validation:*` key (new keys `tooShort`, `tooSmall`, `tooLarge`, `tooMany`, en + gu). Used by every admin web form and the member app's nominee and request forms. Unit test added | Empty `/members/new`: 11 messages, all translated, no raw Zod text: PASS |
| BUG-WEB-03 | New `GET /loans/asset-classes` (`loans.view`) returns the configured buckets; `DpdBadge` shows the label in the current language | `/loans` shows "Standard", no raw code: PASS |

Gates after the fixes: `npm run build:packages`, `i18n:check` (1935 entries), `typecheck`, `lint` (0 errors), and `npm run test` all pass (API 279/279). `apps/api/qa`: 99/100. The one failure is API-228, BUG-API-07 (Low, not in this batch).

**Readiness after the fixes:** no High or Medium bugs remain open. Before release, decide on the 15 Low bugs and BUG-API-07, and run the checks not executed in this round (agent offline collection with sync on a device, statement PDFs, profile and nominee edits).

## 11. Low bugs fixed and re-tested (2026-12-15)

The owner then authorised the 15 Low bugs and BUG-API-07.

| Bug | Fix | Re-test |
|---|---|---|
| BUG-API-07 | New `database/sql/014_truncate_guards.sql` (migration `20261215115253_truncate_guards`): statement-level TRUNCATE guards on every table that already blocked row deletes: approval actions, agent allocations, settlements, commissions, FY opening balances, FY closings, service requests, report templates | `apps/api/qa` API-228: PASS (suite 100/100) |
| BUG-AGT-01 | The collect form records each card's position and, when Review fails, scrolls to the first account with an error (or to the payment card when only the reference is missing). The red banner by the button stays | Emulator: amount 0 on account 1, Review tapped at the bottom → form scrolls to account 1 showing "The amount must be more than zero." (`fix-agt01-*.png`) |
| BUG-WEB-04 | `/accounting/bank-accounts` route guard is `bankAccounts.manage`, matching the menu | Agent: no-access card, no failing API calls: PASS |
| BUG-WEB-05 | After sign-in the app returns to the page that sent the user to sign in (path and query; only same-app paths are followed) | Signed out → `/counter/receipts` → sign in → lands on `/counter/receipts`: PASS |
| BUG-WEB-06 | `/auth/me` also returns `roleNames` (code, name, Gujarati name); My profile shows them | Profile in Gujarati shows role names, no codes: PASS |
| BUG-WEB-07 | Switching language updates the signed-in profile after the preference is saved | Profile shows ગુજરાતી right after switching: PASS |
| BUG-WEB-08 | System status changes store `SYS:<CODE>` reasons, translated on screen (`members:systemReasons`); older rows holding the English text are translated too; typed reasons show as entered | History tab in Gujarati: no English reasons: PASS |
| BUG-WEB-09 | Activity log shows the translated error message (code kept as a tooltip; unfilled `{{…}}` shown as "…") | Badges show messages, no raw codes: PASS |
| BUG-WEB-10 | Member header PDF group wraps (`flex-wrap`, `min-w-0`) | 390px: horizontal overflow 0px: PASS |
| BUG-WEB-11 | Counter receipts: "No receipts match the filters." when a filter is set; From later than To is flagged and not queried | Both: PASS |
| BUG-WEB-12 | Success card uses "Total received" (`counter:totalReceived`, en + gu) | Code change only. Not re-run in the browser, because it needs a new posting |
| BUG-WEB-13 | The public verify page no longer restores a session | No `/auth/refresh` call on `/verify/receipt/…`: PASS |
| BUG-WEB-14 | Seeded series descriptions translate by code (`settings:seriesNames`); an edited description shows as entered | Number series in Gujarati: PASS |
| BUG-WEB-15 | Error `Alert` has `role="alert"` (other tones unchanged) | Wrong-password banner found by role=alert: PASS |
| BUG-WEB-16 | Menu label "Member registration" (sentence case, like the rest of the menu). The glossary term is unchanged | PASS |

Also corrected: the previous batch left one admin-web type error in `lib/form.ts` (the resolver's parse-options type). It worked at runtime but was missed because the typecheck output was piped through `tail`, which hid the failing exit code. It is fixed now, and every gate below was checked by its exit code.

Gates: `npm run ci` exit 0 (build, i18n 1939 entries, typecheck, lint with 0 errors, all tests; API 279/279). `apps/api/qa`: 100/100.

**Status:** all 26 bugs from this QA round are fixed and re-tested, except BUG-WEB-12 (checked in the code only). Still to run before release: agent offline collection with sync on a device, statement PDFs, profile and nominee edits.
