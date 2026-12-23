# Mobile findings (executed on Android emulator cssl_pixel6, Android 16 / API 36, x86_64 debug builds, JS from Metro)

Environment: physical phone was disconnected (adb: no devices) → emulator used. The arm64-only APKs crash on the x86_64
emulator (`SoLoaderDSONotFoundError libreactnative.so`) — build/environment issue, not a product bug; x86_64 debug APKs
were built from C:\c and installed. Screenshots: scratchpad/qa/mobile/shots/.

## Member app (org.cssl.member.dev, member M000001)

| ID | Scenario | Expected | Actual | Status | Evidence |
|---|---|---|---|---|---|
| MOB-001 | Cold start with saved session | PIN lock screen | PIN lock shown | PASS | m03 |
| MOB-002 | Wrong PIN | Error with attempts left | "Wrong PIN. Attempts left: 4." | PASS | m04-wrongpin |
| MOB-003 | Correct PIN | Home with balances | Home, totals ₹92,050 = 13,850+3,200+75,000 | PASS | m05-home |
| MOB-004 | Receipts list merges agent + counter receipts | Both kinds, newest first | Counter R0000001/2 "Paid at the branch counter" + agent AR receipts "Collected by Arvind Solanki" | PASS | m06, sheet5 |
| MOB-005 | Share counter receipt PDF | PDF downloaded, share sheet | receipt-HO-2026-27-R0000001.pdf share sheet | PASS | m07-share |
| MOB-006 | Accounts tab | All accounts with balances | SB, 3 RD, 2 FD, 1 loan listed; totals consistent with Home | PASS | sheet1 |
| MOB-007 | Requests tab | Open/closed requests | 1 open, 1 resolved | PASS | sheet1 |
| MOB-008 | More tab | Menu | Profile, Receipts, Statement, Maturities, Help, Settings | PASS | sheet1 |
| MOB-009 | Open savings account detail | Detail screen | **Render error crash** "undefined is not a function" | **FAIL → BUG-MOB-01** | m11-sb (sheet2) |
| MOB-010 | RD detail | Detail, due, tabs | Renders; 8 installments due ₹800 | PASS | m15-rd |
| MOB-011 | FD detail | Detail | Renders | PASS | m16-fd |
| MOB-012 | Loan detail | Detail | Renders; "Next due 04/01/2027" despite ₹8,886 advance | PASS (render) / see BUG-X-01 | m17-loan |
| MOB-013 | Switch to Gujarati | All UI Gujarati | Settings, More, Home fully Gujarati, no raw keys | PASS | sheet4 |
| MOB-014 | Live data refresh | New web postings appear | Savings 13,850 → 13,870 and new ₹10 counter receipt R0000002 appear after web postings | PASS | sheet4, sheet5 |
| MOB-015 | API unreachable (adb reverse removed) | Friendly offline error + retry | Gujarati "no internet, check network, retry" + retry button | PASS | m22-offline |
| MOB-016 | API restored | Data loads | Receipts load | PASS | m23-online |
| MOB-017 | New request – empty | Submit blocked | Submit button disabled until subject/details filled | PASS | sheet6 |
| MOB-018 | App restart | Re-lock with PIN | PIN lock after force-stop/relaunch | PASS | m14 |
| MOB-019 | OTP login (API, purpose CUSTOMER_LOGIN, fixed dev OTP) | Token | Token issued | PASS | CLI |
| MOB-020 | Statement PDF, maturities, profile/nominee edit, change PIN, sign out, biometrics | — | Not executed (time; biometrics not enrolled on emulator) | NOT TESTED | — |
| MOB-021 | Submitting a request / profile photo upload | — | Not executed to avoid creating data | NOT TESTED | — |

## Agent app (org.cssl.agent.dev, agent@test.com / HO/AG/0001)

| ID | Scenario | Expected | Actual | Status | Evidence |
|---|---|---|---|---|---|
| AGT-001 | Start with old session | PIN or sign-in | PIN 1234 → returned to password sign-in (session expired since 04/12) | PASS (expected) | a01, a02 |
| AGT-002 | Password sign-in | Home | Home: agent, branch, sync status, attendance, cash, dues | PASS | a03 |
| AGT-003 | Dev credential prefill | Only in dev builds | Prefill guarded by `__DEV__` + git-ignored env (config.ts:17) | PASS (not a bug) | a02 |
| AGT-004 | Customers tab | Only allocated members/accounts | M000001 with RD1, RD2, SB1, LN1; due ₹800 | PASS | sheet7 |
| AGT-005 | Sync tab | Queue status | Waiting/Sent/Refused all 0 | PASS | sheet7 |
| AGT-006 | Collection history 7d / 30d | Period filter | 7d empty (collections 11 days old), 30d 3 items ₹5,293 | PASS | sheet8, a11 |
| AGT-007 | Daily report | Summary | Renders, ₹0 today | PASS | sheet8 |
| AGT-008 | Settlement | Cash to hand in + history | ₹0 to hand in, shortage ₹93, past ST000001 5,293/5,200/93 | PASS | sheet8 |
| AGT-009 | Commission | Statements | "No commission statements yet." empty state | PASS | sheet8 |
| AGT-010 | Collect form – multi-account | All allocated accounts, toggles, dues | RD prefilled with ₹800 due, others toggle; payment Cash only (digital off) note; signature pad | PASS | a13, a14 |
| AGT-011 | Collect – amount 0 → Review | Validation error | "The amount must be more than zero" shown on the field (at top of form; no scroll to error) | PASS / BUG-AGT-01 (Low) | a17 |
| AGT-012 | Cross-app dues | Agent dues = member app dues | RD due ₹800 (8) in both | PASS | a03, m15 |
| AGT-013 | Cross-app settlement vs receipts | Expected = sum of agent receipts | 100+750+4,443 = 5,293 | PASS | sheet8, m06 |
| AGT-014 | Live offline collection → sync → member receipt | — | Not executed live (would leave unsettled agent cash in dev data); covered by automated suites agent-mobile.e2e (API) + agent-mobile jest | NOT TESTED (live) | — |
| AGT-015 | Check-in/out, settings, sign out, Gujarati | — | Not executed | NOT TESTED | — |

## Bugs

### BUG-MOB-01 — Member app: savings account detail crashes (High)
- App: Member app · Module: Accounts → Savings detail · Role: CUSTOMER · Env: emulator API 36, dev build, dev API.
- Steps: sign in as 9876543210 → Accounts → tap HO/SB/000001.
- Expected: savings detail with balance, accrued interest, statement.
- Actual: red "Render Error: undefined is not a function" at `packages/i18n/src/format.ts:37` (`value.trim()`), component `SavingsScreen` (`apps/customer-mobile/src/screens/AccountScreens.tsx:59`). In a release build an uncaught render error closes/blank-screens the app.
- Evidence: shots/m11-sb.png (sheet2.png). API: `GET /customers/me/savings/:id` returns `"accruedInterest":{"fromDate":"2026-12-04","toDate":"2026-12-15","amount":"18.00"}`.
- Root cause: API contract changed to an object; the client type `SavingsDetail.accruedInterest: string | null` (`apps/customer-mobile/src/lib/data.ts:53`) and the screen call `fmt.money(a.accruedInterest)` (`AccountScreens.tsx` ~line 74) still treat it as a string. No component/API contract test caught it.
- Fix: update the type to `{ fromDate; toDate; amount } | null` and render `fmt.money(a.accruedInterest.amount)` (optionally with the period); add a render test for SavingsScreen with a realistic API fixture; consider an error boundary per screen.

### BUG-X-01 — Loan "next due" differs between member app and agent app / counter (Medium)
- Apps: Member app vs Agent app (and new admin counter screen, which uses the same agent dues calculation).
- Loan HO/LN/000001 has ₹8,886 paid in advance (2 installments).
- Member app (API `GET /customers/me/loans/:id` → `position.nextDueDate = 2027-01-04`, `nextDueAmount 4443.00`) shows "Next due ₹4,443 · 04/01/2027".
- Agent app (`AgentsService.accountDues`) shows "Next due on 04/03/2027".
- Expected: one definition across the system (either next scheduled installment, or next installment not covered by advance), labelled clearly.
- Fix: decide the rule with the society; compute it in one place (financial engine / loans service) and reuse in customer, agent and counter views. If the scheduled date is kept for members, show "covered by advance" next to it.

### BUG-AGT-01 — Agent collect: validation error not scrolled into view (Low)
- Review button is at the bottom; with an invalid amount on an account near the top, tapping Review shows the error off-screen and nothing visibly happens.
- Fix: scroll to the first invalid field (or show a banner near the button) when Review fails.
