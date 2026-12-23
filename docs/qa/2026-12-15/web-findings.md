# Admin web: functional UI QA findings

- Date: 2026-12-15. Target: admin web at http://localhost:5173 (Vite, proxied to the API on :3100), dev DB.
- Tooling: playwright-core with headless msedge. Scripts are in `C:/Users/admin/AppData/Local/Temp/claude/s/722680952205/scratchpad/qa/web/` (`lib.mjs`, `crawl.mjs`, `forms.mjs`, `editforms.mjs`, `workflow.mjs`, `workflow2.mjs`, `session.mjs`, `createusers.mjs`, `extra.mjs`, `reports.mjs`, `pdfs2.mjs`, `mobile2.mjs`, `gen-table.mjs`). Raw results are in `crawl-*.json`, `forms-admin.json`, `editforms.json`, `workflow-admin.json`, `workflow2.json`, `session.json`, `extra.json`, `reports.json`, `pdfs2.json`, `mobile2.json` and `qa-users.json` in the same folder. Screenshots and saved PDFs, XLSX and CSV files are in `.../qa/web/shots/`.
- Method: everything ran through the UI. Navigation inside a session used client-side routing (`history.pushState`), because every full reload calls the rate-limited `/auth/refresh` (30 per minute per IP). Each permitted route was also opened by URL. Network responses >= 400 and console errors were recorded on every page.
- Roles covered: Super Admin, Branch Manager, Field Agent, plus 6 users created through the Users UI: Society Admin, Accountant, Loan Officer, Deposit Officer, Collection Manager and Auditor.
- Routes covered: 55 static routes from App.tsx for each of the 9 roles, plus 12 detail routes reached by clicking a row, plus `/verify/receipt/:token`. Gujarati and 390x844 passes covered every permitted route for admin, manager and agent. Page content does not depend on the role.
- Before calling anything a bug, I checked it against DEFAULT_ROLE_GRANTS (`packages/shared-types/src/permissions.ts`) and the Guard/nav code.

## (d) Totals

| Total test cases | PASS | FAIL | BLOCKED |
|---|---|---|---|
| 179 | 158 | 19 | 2 |

Bugs: 16 (Critical 0, High 0, Medium 3, Low 13).

No crashes, blank pages or 5xx responses were seen on any route for any role. Every forbidden URL showed the no-access card, except `/loans?new=1` (BUG-WEB-01). The counter feature works end to end: posting, A5/58mm/80mm/Gujarati receipt PDFs, the receipts list and detail, and the public verify page.

## (b) Bug list

### BUG-WEB-01: `/loans?new=1` opens the loan application form for roles without `loans.apply`
- Module: Loans. Roles: Auditor (read-only), Accountant, Collection Manager.
- Steps: sign in as qa.auditor@test.com, type `/loans?new=1`, fill the form, click Submit.
- Expected: the form is not offered. Those roles should see the loan list, or the no-access card.
- Actual: the "New loan application" dialog opens and can be filled in. The preview call and Submit then fail with 403 "You do not have permission for this action." (`POST /api/v1/loans/preview` and `POST /api/v1/loans/accounts` are both 403 FORBIDDEN `loans.apply`). The API holds, so no data is created. For a read-only Auditor, though, the UI offers a write form.
- Severity: Medium.
- Evidence: `shots/auditor_en_loans_new_1.png`, `shots/extra_auditor_loan_apply.png`.
- Suspected root cause: `apps/admin-web/src/pages/loans/LoansPage.tsx:33`, where `const applying = params.get('new') === '1';` does not check `can('loans.apply')`. The header button at line 41 is gated, but the URL-driven modal at line 67 is not.
- Fix: `const applying = can('loans.apply') && params.get('new') === '1';`. Optionally drop the `new` param when the user lacks the permission.

### BUG-WEB-02: raw English Zod messages on forms (not translated, shown in Gujarati too)
- Module: Member registration and Number series. Role: Super Admin.
- Steps: (a) open `/members/new` and submit it empty, in English or Gujarati. (b) In `/admin/number-series`, edit a series, clear Template, and click Save.
- Expected: translated field messages, for example "This field is required.", in en and gu.
- Actual: (a) Gender shows "Invalid enum value. Expected 'MALE' | 'FEMALE' | 'OTHER', received ''" in both languages. (b) Template shows "String must contain at least 1 character(s)".
- Severity: Medium. This breaks the i18n rule (DEVELOPMENT_RULES §11 and §12: "Forms ... show translated errors") on the most-used form.
- Evidence: `shots/forms_admin_members_new_empty.png`, `shots/extra_gu_member_new_empty.png`, `shots/edit_admin_number_series.png`.
- Root cause: `packages/shared-validation/src/members.ts:73` has `gender: z.enum(['MALE','FEMALE','OTHER'])` with no message, and `packages/shared-validation/src/settings.ts:106` has `.min(1)` with no message. There is also no global `z.setErrorMap` that maps Zod issue codes to `validation:*` keys, so any schema without an explicit message leaks Zod's English default.
- Fix: add messages, for example `z.enum([...], { errorMap: () => ({ message: 'validation:required' }) })` and `.min(1, 'validation:required')`. Better, install one shared Zod errorMap in `@cssl/shared-validation`, so `invalid_enum_value`, `too_small` and similar codes map to i18n keys. Also add a lint or test that fails on schema fields without messages.

### BUG-WEB-03: loan asset classification shown as a raw code ("STANDARD")
- Module: Loans list, member detail Loans tab, Loan reports (DPD column). Roles: all with `loans.view`.
- Steps: open `/loans`, then switch to Gujarati.
- Expected: a translated label for the asset class, such as "Standard" or the Gujarati equivalent.
- Actual: the badge shows `STANDARD` in both en and gu. Overdue loans would show `· SUB_STANDARD` and similar codes.
- Severity: Medium. This is untranslated UI text on a core financial screen.
- Evidence: `shots/admin_gu_loans.png`, `shots/auditor_en_loans_new_1.png` (badge in the list), `shots/extra_gu_member_tab_7.png`.
- Root cause: `apps/admin-web/src/pages/loans/shared.tsx:56-57` (`DpdBadge`) renders `{assetClass}` directly. No `loans:assetClasses.*` keys exist in `packages/i18n/locales/*/loans.json`.
- Fix: add `assetClasses` keys in en and gu, and render `t(\`loans:assetClasses.${assetClass}\`)`.

### BUG-WEB-04: Bank accounts route guard does not match the menu permission
- Module: Accounting, `/accounting/bank-accounts`. Roles: Field Agent, Loan Officer, Deposit Officer, Collection Manager.
- Steps: sign in as agent@test.com and type `/accounting/bank-accounts`.
- Expected: the no-access card, the same as other accounting pages. The menu item is hidden for these roles.
- Actual: the page renders ("Bank accounts", empty table) and fires failing calls. For the agent these are `GET /api/v1/branches` -> 403 `branches.view` and `GET /api/v1/accounting/accounts?postableOnly=true` -> 403 `accounting.coa.view`. For the officers it is the second call only. Both show up as console errors.
- Severity: Low.
- Evidence: `shots/agent_en_accounting_bank_accounts.png`, and `crawl-agent.json` / `crawl-loanofficer.json`.
- Root cause: `apps/admin-web/src/App.tsx:191` guards the route with `members.view`, while the menu in `apps/admin-web/src/layout/AppShell.tsx` (bank accounts item) uses `bankAccounts.manage`. The GET endpoint is intentionally `members.view`, because payment fields need it, but the management page is not.
- Fix: guard the route with `bankAccounts.manage|accounting.coa.view` (or match the nav), and keep the API GET as it is.

### BUG-WEB-05: deep link is lost after signing in
- Module: Auth. Role: any.
- Steps: while signed out, open `/members/<id>`. The app redirects to `/login`. Sign in.
- Expected: return to `/members/<id>`. App.tsx already passes `state={{ from }}` for this purpose.
- Actual: the app lands on the dashboard (`/`).
- Severity: Low.
- Evidence: `session.json` (WEB-S3), `shots/sess_logout_direct.png`.
- Root cause: `apps/admin-web/src/App.tsx:135` sets `state.from`, but `apps/admin-web/src/pages/auth/LoginPage.tsx:23-31` never reads it. The authenticated `<Route path="login" element={<Navigate to="/" />}>` then sends the user home.
- Fix: in LoginPage, after `loadMe()`, call `navigate(location.state?.from ?? '/', { replace: true })`, or have the `login` route redirect to `state.from`.

### BUG-WEB-06: Profile shows raw role codes
- Module: `/profile`. Roles: all.
- Expected: role names, such as "Field Agent" or its Gujarati name.
- Actual: "Roles: FIELD_AGENT", "SUPER_ADMIN" and "BRANCH_MANAGER", in both languages.
- Severity: Low.
- Evidence: `shots/agent_gu_profile.png`.
- Root cause: `apps/admin-web/src/pages/auth/ProfilePage.tsx:30` renders `me?.roles.join(', ')`, and `/auth/me` returns only codes.
- Fix: return role names (`name`/`nameGu`) in `/auth/me`, or map the codes through `/roles`, then render with `fmt.local`.

### BUG-WEB-07: Profile "Language" is stale after switching language
- Module: `/profile`. Roles: all.
- Steps: switch to ગુ in the top bar, then open My profile.
- Expected: Language shows Gujarati, because the switch also saves the preference (`POST /auth/preferences`).
- Actual: it still shows "English (અંગ્રેજી)" until the next sign-in.
- Severity: Low.
- Evidence: `shots/agent_gu_profile.png`, `shots/admin_gu_profile.png`.
- Root cause: `apps/admin-web/src/lib/hooks.ts:73-81` (`useChangeLanguage`) posts the preference but does not update `useAuth().me.user.preferredLanguage`. ProfilePage.tsx:31 reads `me`.
- Fix: after the POST succeeds, patch `me` in the store, or call `loadMe()`.

### BUG-WEB-08: member status history reasons are hard-coded English
- Module: Member detail, History tab. Roles: all with `members.view`.
- Actual: in Gujarati, the History tab shows "Application submitted" and "Admission approved".
- Severity: Low.
- Evidence: `shots/extra_gu_member_tab_9.png`.
- Root cause: `apps/api/src/modules/members/members.service.ts:324` and `:425` store English `reason` strings for system-generated status changes.
- Fix: store a reason code, such as `APPLICATION_SUBMITTED`, and translate it in the client. Keep free-text reasons only for user-entered changes.

### BUG-WEB-09: Activity log shows raw error codes
- Module: `/admin/activity`. Roles: Super Admin, Branch Manager, Auditor and others with `audit.view`.
- Actual: the Result badge shows `SESSION_EXPIRED`, `OTP_INVALID`, `REPORT_TEMPLATE_EXISTS` and similar codes. Translations exist in `errors.json`.
- Severity: Low.
- Evidence: `shots/admin_gu_admin_activity.png`, `shots/admin_en_admin_activity.png`.
- Root cause: `apps/admin-web/src/pages/users/AuditPages.tsx:64` renders `{r.errorCode}`.
- Fix: render `t(\`errors:${r.errorCode}\`, { defaultValue: r.errorCode })` and keep the code in a tooltip.

### BUG-WEB-10: Member detail header overflows at 390px
- Module: Member detail. Role: Super Admin (any role with the action buttons).
- Steps: open `/members/<id>` at a 390x844 viewport.
- Expected: the action buttons wrap.
- Actual: the "Document language / ID card / Membership certificate" group does not wrap. "Membership certificate" is cut off past the right edge, and `<main>` scrolls horizontally.
- Severity: Low.
- Evidence: `shots/m2_members_7f1bfdcc_55a3_4602_93e9_c33a9ceca145.png`.
- Root cause: `apps/admin-web/src/pages/members/MemberDetailPage.tsx:624` has `<div className="flex items-center gap-1">` with no `flex-wrap`.
- Fix: add `flex-wrap` (and `min-w-0` on the select).

### BUG-WEB-11: Counter receipts empty-state text and date range
- Module: `/counter/receipts`. Role: Super Admin.
- Steps: search "ZZZ-nonexistent", or set From 2030-01-01, or set From later than To.
- Expected: "No receipts match the filters" when filters are active. A From date later than To should be flagged.
- Actual: the page says "No counter receipts yet." even though receipts exist. From > To silently returns nothing.
- Severity: Low.
- Evidence: `shots/wf2_receipts_empty.png`, `shots/wf2_receipts_from_after_to.png`.
- Root cause: `apps/admin-web/src/pages/counter/CounterReceiptsPage.tsx:42` always uses `empty={t('counter:empty')}`.
- Fix: use a "no match" message when `q`, `from` or `to` is set, and validate `from <= to`.

### BUG-WEB-12: Counter success card labels the posted amount "Total to receive"
- Module: `/counter` after posting. Role: Super Admin.
- Actual: the receipt summary shows "TOTAL TO RECEIVE ₹10.00" after the money has already been received.
- Severity: Low (wording).
- Evidence: `shots/wf_counter_posted.png`.
- Root cause: `apps/admin-web/src/pages/counter/CounterCollectionPage.tsx:118` reuses `counter:total`.
- Fix: add a `counter:totalReceived` key (en and gu) for the posted view.

### BUG-WEB-13: public receipt verify page calls `/auth/refresh`
- Module: `/verify/receipt/:token`. Role: anonymous.
- Actual: every visit to the public page makes `POST /api/v1/auth/refresh` -> 401 SESSION_EXPIRED, logged 1 to 4 times as console errors. Each visit also counts against the per-IP refresh rate limit of 30 per minute, which could sign out staff on the same office IP if many QR codes are scanned there.
- Severity: Low.
- Evidence: `workflow2.json` (`pDrain`), `shots/wf2_verify_valid.png`.
- Root cause: `apps/admin-web/src/App.tsx:101-103`, where `useEffect(() => void restore())` runs before the public-route early return at `:115`. The `useSetupStatus` call is also made there.
- Fix: skip `restore()` (and the setup query) when `location.pathname.startsWith('/verify/receipt/')`.

### BUG-WEB-14: Number series descriptions are English-only
- Module: `/admin/number-series`. Roles: Super Admin, Branch Manager, Society Admin, Auditor.
- Actual: in Gujarati, every description reads in English ("Member number", "Loan account number" and so on).
- Severity: Low. The text is seeded data, not an i18n key, and the series has no Gujarati field.
- Evidence: `shots/admin_gu_admin_number_series.png`.
- Fix: translate by series code in the client (`settings:seriesNames.<CODE>`), or add a `descriptionGu` column.

### BUG-WEB-15: the Alert component has no `role="alert"`
- Module: shared UI (login error, form-level errors, counter errors). Roles: all.
- Actual: the "The username or password is incorrect." banner and other `<Alert tone="error">` banners are not announced by screen readers. Field-level errors do use `role="alert"`.
- Severity: Low (accessibility).
- Evidence: `shots/sess_wrong_password.png`.
- Root cause: `apps/admin-web/src/components/ui.tsx:131-134`.
- Fix: add `role={tone === 'error' ? 'alert' : 'status'}`.

### BUG-WEB-16: inconsistent menu label casing
- Module: sidebar. Roles: those with `members.create`.
- Actual: "Member register" sits next to "Member Registration" (`nav:newMember` -> `$t(terms:memberRegistration)`).
- Severity: Low (cosmetic).
- Evidence: `shots/admin_landing.png`.
- Fix: use sentence case ("Member registration" / "New member") in `terms`, or a nav-specific key.

### Checked and not bugs (intended behaviour)
- Field Agent lands on `/members`, because there is no `dashboard.view`. Guard `home` redirects there as designed.
- Counter receipts and Expiring KYC are visible to the agent: the guards are `members.view`, as granted.
- Opening a receipt after posting returns the `verifyToken` to staff. The public page masks member and account ("Kiran R. P.", "••••0001").
- The manual voucher Submit button and the new financial year Save button stay disabled until required input is present. The Approvals Reject button stays disabled until remarks are entered.
- Voucher narrations and other free-text records appear in English in Gujarati mode. These are data, not UI text.
- The login page calls `/auth/refresh` once (401) to restore a session. This is expected on the login page.

## (c) Data created through the UI
1. **Counter receipt HO/2026-27/R0000002** (id `99fb1420-5bb5-49e0-8f36-82b2079429a2`): ₹10.00 cash to savings HO/SB/000001 of M000001, remarks "QA test counter collection Rs10". This posted a receipt voucher. Verify token `S9uk0YE4orNJQ0Vv_UEhfsla`.
2. **Savings deposit ₹10.00** cash on HO/SB/000001 (txn id `d18411d3-6b0c-445b-8e33-a0d70a063b04`), remarks "QA test deposit Rs10". Account balance went from 13,850.00 to 13,870.00 across items 1 and 2.
3. **Manual voucher request HO/2026-27/MV000002** (manualVoucherId `4da7c601-1247-4ccd-a727-5fb162d905cb`, approvalId `0deabaf3-f682-49a9-90cc-00892bba835b`): Journal ₹10, Dr 2202 GST Payable / Cr 3101 Reserve Fund, narration "QA test manual voucher Rs10 (maker-checker check, do not approve)". **Left PENDING**: neither approved nor rejected. It sits in the manager's Approvals inbox (bell badge 1). The owner should withdraw it (admin, My requests) or reject it.
4. **Six staff users** created in Admin, Users, each with home branch HO and an all-branches role. Each first login forced a password change from the temporary password to **`QaUser@2026`**:
   - qa.societyadmin@test.com (Society Admin)
   - qa.accountant@test.com (Accountant)
   - qa.loanofficer@test.com (Loan Officer)
   - qa.depositofficer@test.com (Deposit Officer)
   - qa.collectionmanager@test.com (Collection Manager)
   - qa.auditor@test.com (Auditor)
5. Side effects only: login history and audit entries; one failed login for admin@test.com (wrong-password test); an auditor loan application attempt rejected with 403 (nothing saved). The language preference was toggled to gu and back to en for admin, manager and agent; it is now en. No passwords of the three test users were changed.
6. Not created: no member registration, no approvals decided, nothing closed, rejected, deactivated or deleted. The edit-form tests aborted every write request at the network layer.

## (a) Test cases

Evidence paths are relative to C:/Users/admin/AppData/Local/Temp/claude/s/722680952205/scratchpad/qa/web/. The i18n (Gujarati) rows are FAIL only because of the untranslated items logged as bugs; no raw i18n keys were found on any page.

| ID | Module/route | Role | Scenario | Expected | Actual | Result | Evidence |
|---|---|---|---|---|---|---|---|
| WEB-001 | Auth /login | Super Admin (admin@test.com) | Sign in with valid credentials | App shell shown, lands on dashboard (or first permitted page) | Signed in, landing / | PASS | shots/admin_landing.png |
| WEB-002 | Nav (AppShell) | Super Admin (admin@test.com) | Sidebar shows only items permitted by DEFAULT_ROLE_GRANTS | 53 items | 53 shown; extra=[] missing=[] | PASS | shots/admin_landing.png |
| WEB-003 | All App.tsx routes | Super Admin (admin@test.com) | Open each permitted route (55) by URL | Page renders, no error alert, no no-access card | 55/55 rendered without error UI | PASS | shots/admin_en_*.png |
| WEB-004 | Detail pages (row click) | Super Admin (admin@test.com) | Click first row on 11 list pages (members, accounts, loans, agents, settlements, service requests, vouchers, manual vouchers, counter receipts) | Detail page/dialog opens without errors | 11/11 opened (/members/7f1bfdcc-55a3-4602-93e9-c33a9ceca145, /counter/receipts, /savings/accounts, /rd/accounts, /fd/accounts, /loans/36628d59-d6ed-451c-886d-7ce397ad41ae, /agents/d368c4ed-9715-470a-8cdb-5c279d7abb39, /agents/settlements, /service-requests/1415d45d-2bdb-43cd-a286-7c9332ff760a, /accounting/vouchers, /accounting/manual-vouchers) | PASS | shots/admin_en_members_detail.png |
| WEB-005 | Console / network | Super Admin (admin@test.com) | Capture console errors and API responses >= 400 on every page | None | 0 console errors, 0 responses >= 400 | PASS |  |
| WEB-006 | i18n (Gujarati) | Super Admin (admin@test.com) | Switch to ગુજરાતી and open each permitted page (55) | No raw i18n keys; no untranslated UI text | raw keys: 0. Untranslated UI strings (BUG-WEB-03/06/07/09/14): role codes on /profile, asset class STANDARD on loans pages, number-series descriptions, audit error codes | FAIL | shots/admin_gu_*.png |
| WEB-007 | Responsive 390x844 | Super Admin (admin@test.com) | Open each permitted page at 390x844 (55) | No horizontal overflow/overlap | 55/55 without overflow | PASS | shots/admin_m_*.png |
| WEB-008 | Mobile nav | Super Admin (admin@test.com) | Tap hamburger, then a menu item | Drawer opens, navigates, closes | drawer left=0 -> after click -256, url /members | PASS | shots/admin_m_navopen.png |
| WEB-009 | Auth logout | Super Admin (admin@test.com) | Sign out from the user menu | Login page shown | URL /login | PASS |  |
| WEB-010 | Auth /login | Branch Manager (manager@test.com) | Sign in with valid credentials | App shell shown, lands on dashboard (or first permitted page) | Signed in, landing / | PASS | shots/manager_landing.png |
| WEB-011 | Nav (AppShell) | Branch Manager (manager@test.com) | Sidebar shows only items permitted by DEFAULT_ROLE_GRANTS | 49 items | 49 shown; extra=[] missing=[] | PASS | shots/manager_landing.png |
| WEB-012 | All App.tsx routes | Branch Manager (manager@test.com) | Open each permitted route (52) by URL | Page renders, no error alert, no no-access card | 52/52 rendered without error UI | PASS | shots/manager_en_*.png |
| WEB-013 | Guard (forbidden URLs) | Branch Manager (manager@test.com) | Type each forbidden route URL (3) | No-access card with "Go to <first page>"; no crash/blank | 3/3 show the no-access card | PASS | shots/manager_en_admin_users.png |
| WEB-014 | Detail pages (row click) | Branch Manager (manager@test.com) | Click first row on 11 list pages (members, accounts, loans, agents, settlements, service requests, vouchers, manual vouchers, counter receipts) | Detail page/dialog opens without errors | 11/11 opened (/members/7f1bfdcc-55a3-4602-93e9-c33a9ceca145, /counter/receipts, /savings/accounts, /rd/accounts, /fd/accounts, /loans/36628d59-d6ed-451c-886d-7ce397ad41ae, /agents/d368c4ed-9715-470a-8cdb-5c279d7abb39, /agents/settlements, /service-requests/1415d45d-2bdb-43cd-a286-7c9332ff760a, /accounting/vouchers, /accounting/manual-vouchers) | PASS | shots/manager_en_members_detail.png |
| WEB-015 | Console / network | Branch Manager (manager@test.com) | Capture console errors and API responses >= 400 on every page | None | 0 console errors, 0 responses >= 400 | PASS |  |
| WEB-016 | i18n (Gujarati) | Branch Manager (manager@test.com) | Switch to ગુજરાતી and open each permitted page (52) | No raw i18n keys; no untranslated UI text | raw keys: 0. Untranslated UI strings (BUG-WEB-03/06/07/09/14): role codes on /profile, asset class STANDARD on loans pages, number-series descriptions, audit error codes | FAIL | shots/manager_gu_*.png |
| WEB-017 | Responsive 390x844 | Branch Manager (manager@test.com) | Open each permitted page at 390x844 (52) | No horizontal overflow/overlap | 52/52 without overflow | PASS | shots/manager_m_*.png |
| WEB-018 | Mobile nav | Branch Manager (manager@test.com) | Tap hamburger, then a menu item | Drawer opens, navigates, closes | drawer left=0 -> after click -256, url /members | PASS | shots/manager_m_navopen.png |
| WEB-019 | Auth logout | Branch Manager (manager@test.com) | Sign out from the user menu | Login page shown | URL /login | PASS |  |
| WEB-020 | Auth /login | Field Agent (agent@test.com) | Sign in with valid credentials | App shell shown, lands on dashboard (or first permitted page) | Signed in, landing /members | PASS | shots/agent_landing.png |
| WEB-021 | Nav (AppShell) | Field Agent (agent@test.com) | Sidebar shows only items permitted by DEFAULT_ROLE_GRANTS | 3 items | 3 shown; extra=[] missing=[] | PASS | shots/agent_landing.png |
| WEB-022 | Guard home (/) | Field Agent (agent@test.com) | Open / without dashboard.view | Redirect to first permitted page | Redirected to /members | PASS | shots/agent_en.png |
| WEB-023 | All App.tsx routes | Field Agent (agent@test.com) | Open each permitted route (5) by URL | Page renders, no error alert, no no-access card | 5/5 rendered without error UI | PASS | shots/agent_en_*.png |
| WEB-024 | Guard (forbidden URLs) | Field Agent (agent@test.com) | Type each forbidden route URL (49) | No-access card with "Go to <first page>"; no crash/blank | 49/49 show the no-access card | PASS | shots/agent_en_admin_users.png |
| WEB-025 | Detail pages (row click) | Field Agent (agent@test.com) | Click first row on 2 list pages (members, accounts, loans, agents, settlements, service requests, vouchers, manual vouchers, counter receipts) | Detail page/dialog opens without errors | 2/2 opened (/members/7f1bfdcc-55a3-4602-93e9-c33a9ceca145, /counter/receipts) | PASS | shots/agent_en_members_detail.png |
| WEB-026 | Console / network | Field Agent (agent@test.com) | Capture console errors and API responses >= 400 on every page | None | /accounting/bank-accounts: 403 GET /api/v1/branches; 403 GET /api/v1/accounting/accounts | FAIL | shots/agent_en_accounting_bank_accounts.png |
| WEB-027 | i18n (Gujarati) | Field Agent (agent@test.com) | Switch to ગુજરાતી and open each permitted page (5) | No raw i18n keys; no untranslated UI text | raw keys: 0. Untranslated: role code FIELD_AGENT and stale language on /profile (BUG-WEB-06/07) | FAIL | shots/agent_gu_*.png |
| WEB-028 | Responsive 390x844 | Field Agent (agent@test.com) | Open each permitted page at 390x844 (5) | No horizontal overflow/overlap | 5/5 without overflow | PASS | shots/agent_m_*.png |
| WEB-029 | Mobile nav | Field Agent (agent@test.com) | Tap hamburger, then a menu item | Drawer opens, navigates, closes | drawer left=0 -> after click -256, url /members/expiring | PASS | shots/agent_m_navopen.png |
| WEB-030 | Auth logout | Field Agent (agent@test.com) | Sign out from the user menu | Login page shown | URL /login | PASS |  |
| WEB-031 | Auth /login | Society Admin (qa.societyadmin) | Sign in with valid credentials | App shell shown, lands on dashboard (or first permitted page) | Signed in, landing / | PASS | shots/societyadmin_landing.png |
| WEB-032 | Nav (AppShell) | Society Admin (qa.societyadmin) | Sidebar shows only items permitted by DEFAULT_ROLE_GRANTS | 53 items | 53 shown; extra=[] missing=[] | PASS | shots/societyadmin_landing.png |
| WEB-033 | All App.tsx routes | Society Admin (qa.societyadmin) | Open each permitted route (55) by URL | Page renders, no error alert, no no-access card | 55/55 rendered without error UI | PASS | shots/societyadmin_en_*.png |
| WEB-034 | Detail pages (row click) | Society Admin (qa.societyadmin) | Click first row on 12 list pages (members, accounts, loans, agents, settlements, service requests, vouchers, manual vouchers, counter receipts) | Detail page/dialog opens without errors | 12/12 opened (/members/7f1bfdcc-55a3-4602-93e9-c33a9ceca145, /counter/receipts, /savings/accounts, /rd/accounts, /fd/accounts, /loans/36628d59-d6ed-451c-886d-7ce397ad41ae, /agents/d368c4ed-9715-470a-8cdb-5c279d7abb39, /agents/settlements, /approvals/0deabaf3-f682-49a9-90cc-00892bba835b, /service-requests/1415d45d-2bdb-43cd-a286-7c9332ff760a, /accounting/vouchers, /accounting/manual-vouchers) | PASS | shots/societyadmin_en_members_detail.png |
| WEB-035 | Console / network | Society Admin (qa.societyadmin) | Capture console errors and API responses >= 400 on every page | None | 0 console errors, 0 responses >= 400 | PASS |  |
| WEB-036 | Auth logout | Society Admin (qa.societyadmin) | Sign out from the user menu | Login page shown | URL /login | PASS |  |
| WEB-037 | Auth /login | Accountant (qa.accountant) | Sign in with valid credentials | App shell shown, lands on dashboard (or first permitted page) | Signed in, landing / | PASS | shots/accountant_landing.png |
| WEB-038 | Nav (AppShell) | Accountant (qa.accountant) | Sidebar shows only items permitted by DEFAULT_ROLE_GRANTS | 45 items | 45 shown; extra=[] missing=[] | PASS | shots/accountant_landing.png |
| WEB-039 | All App.tsx routes | Accountant (qa.accountant) | Open each permitted route (47) by URL | Page renders, no error alert, no no-access card | 47/47 rendered without error UI | PASS | shots/accountant_en_*.png |
| WEB-040 | Guard (forbidden URLs) | Accountant (qa.accountant) | Type each forbidden route URL (8) | No-access card with "Go to <first page>"; no crash/blank | 7/8 OK; NOT blocked: /loans?new=1 | FAIL | shots/accountant_en_loans_new_1.png |
| WEB-041 | Detail pages (row click) | Accountant (qa.accountant) | Click first row on 11 list pages (members, accounts, loans, agents, settlements, service requests, vouchers, manual vouchers, counter receipts) | Detail page/dialog opens without errors | 11/11 opened (/members/7f1bfdcc-55a3-4602-93e9-c33a9ceca145, /counter/receipts, /savings/accounts, /rd/accounts, /fd/accounts, /loans/36628d59-d6ed-451c-886d-7ce397ad41ae, /agents/d368c4ed-9715-470a-8cdb-5c279d7abb39, /agents/settlements, /approvals/0deabaf3-f682-49a9-90cc-00892bba835b, /accounting/vouchers, /accounting/manual-vouchers) | PASS | shots/accountant_en_members_detail.png |
| WEB-042 | Console / network | Accountant (qa.accountant) | Capture console errors and API responses >= 400 on every page | None | 0 console errors, 0 responses >= 400 | PASS |  |
| WEB-043 | Auth logout | Accountant (qa.accountant) | Sign out from the user menu | Login page shown | URL /login | PASS |  |
| WEB-044 | Auth /login | Loan Officer (qa.loanofficer) | Sign in with valid credentials | App shell shown, lands on dashboard (or first permitted page) | Signed in, landing / | PASS | shots/loanofficer_landing.png |
| WEB-045 | Nav (AppShell) | Loan Officer (qa.loanofficer) | Sidebar shows only items permitted by DEFAULT_ROLE_GRANTS | 14 items | 14 shown; extra=[] missing=[] | PASS | shots/loanofficer_landing.png |
| WEB-046 | All App.tsx routes | Loan Officer (qa.loanofficer) | Open each permitted route (16) by URL | Page renders, no error alert, no no-access card | 16/16 rendered without error UI | PASS | shots/loanofficer_en_*.png |
| WEB-047 | Guard (forbidden URLs) | Loan Officer (qa.loanofficer) | Type each forbidden route URL (39) | No-access card with "Go to <first page>"; no crash/blank | 39/39 show the no-access card | PASS | shots/loanofficer_en_admin_users.png |
| WEB-048 | Detail pages (row click) | Loan Officer (qa.loanofficer) | Click first row on 4 list pages (members, accounts, loans, agents, settlements, service requests, vouchers, manual vouchers, counter receipts) | Detail page/dialog opens without errors | 4/4 opened (/members/7f1bfdcc-55a3-4602-93e9-c33a9ceca145, /counter/receipts, /loans/36628d59-d6ed-451c-886d-7ce397ad41ae, /approvals/0deabaf3-f682-49a9-90cc-00892bba835b) | PASS | shots/loanofficer_en_members_detail.png |
| WEB-049 | Console / network | Loan Officer (qa.loanofficer) | Capture console errors and API responses >= 400 on every page | None | /accounting/bank-accounts: 403 GET /api/v1/accounting/accounts | FAIL | shots/loanofficer_en_accounting_bank_accounts.png |
| WEB-050 | Auth logout | Loan Officer (qa.loanofficer) | Sign out from the user menu | Login page shown | URL /login | PASS |  |
| WEB-051 | Auth /login | Deposit Officer (qa.depositofficer) | Sign in with valid credentials | App shell shown, lands on dashboard (or first permitted page) | Signed in, landing / | PASS | shots/depositofficer_landing.png |
| WEB-052 | Nav (AppShell) | Deposit Officer (qa.depositofficer) | Sidebar shows only items permitted by DEFAULT_ROLE_GRANTS | 19 items | 19 shown; extra=[] missing=[] | PASS | shots/depositofficer_landing.png |
| WEB-053 | All App.tsx routes | Deposit Officer (qa.depositofficer) | Open each permitted route (21) by URL | Page renders, no error alert, no no-access card | 21/21 rendered without error UI | PASS | shots/depositofficer_en_*.png |
| WEB-054 | Guard (forbidden URLs) | Deposit Officer (qa.depositofficer) | Type each forbidden route URL (34) | No-access card with "Go to <first page>"; no crash/blank | 34/34 show the no-access card | PASS | shots/depositofficer_en_admin_users.png |
| WEB-055 | Detail pages (row click) | Deposit Officer (qa.depositofficer) | Click first row on 6 list pages (members, accounts, loans, agents, settlements, service requests, vouchers, manual vouchers, counter receipts) | Detail page/dialog opens without errors | 6/6 opened (/members/7f1bfdcc-55a3-4602-93e9-c33a9ceca145, /counter/receipts, /savings/accounts, /rd/accounts, /fd/accounts, /approvals/0deabaf3-f682-49a9-90cc-00892bba835b) | PASS | shots/depositofficer_en_members_detail.png |
| WEB-056 | Console / network | Deposit Officer (qa.depositofficer) | Capture console errors and API responses >= 400 on every page | None | /accounting/bank-accounts: 403 GET /api/v1/accounting/accounts | FAIL | shots/depositofficer_en_accounting_bank_accounts.png |
| WEB-057 | Auth logout | Deposit Officer (qa.depositofficer) | Sign out from the user menu | Login page shown | URL /login | PASS |  |
| WEB-058 | Auth /login | Collection Manager (qa.collectionmanager) | Sign in with valid credentials | App shell shown, lands on dashboard (or first permitted page) | Signed in, landing / | PASS | shots/collectionmanager_landing.png |
| WEB-059 | Nav (AppShell) | Collection Manager (qa.collectionmanager) | Sidebar shows only items permitted by DEFAULT_ROLE_GRANTS | 30 items | 30 shown; extra=[] missing=[] | PASS | shots/collectionmanager_landing.png |
| WEB-060 | All App.tsx routes | Collection Manager (qa.collectionmanager) | Open each permitted route (32) by URL | Page renders, no error alert, no no-access card | 32/32 rendered without error UI | PASS | shots/collectionmanager_en_*.png |
| WEB-061 | Guard (forbidden URLs) | Collection Manager (qa.collectionmanager) | Type each forbidden route URL (23) | No-access card with "Go to <first page>"; no crash/blank | 22/23 OK; NOT blocked: /loans?new=1 | FAIL | shots/collectionmanager_en_loans_new_1.png |
| WEB-062 | Detail pages (row click) | Collection Manager (qa.collectionmanager) | Click first row on 9 list pages (members, accounts, loans, agents, settlements, service requests, vouchers, manual vouchers, counter receipts) | Detail page/dialog opens without errors | 9/9 opened (/members/7f1bfdcc-55a3-4602-93e9-c33a9ceca145, /counter/receipts, /savings/accounts, /rd/accounts, /fd/accounts, /loans/36628d59-d6ed-451c-886d-7ce397ad41ae, /agents/d368c4ed-9715-470a-8cdb-5c279d7abb39, /agents/settlements, /approvals/0deabaf3-f682-49a9-90cc-00892bba835b) | PASS | shots/collectionmanager_en_members_detail.png |
| WEB-063 | Console / network | Collection Manager (qa.collectionmanager) | Capture console errors and API responses >= 400 on every page | None | /accounting/bank-accounts: 403 GET /api/v1/accounting/accounts | FAIL | shots/collectionmanager_en_accounting_bank_accounts.png |
| WEB-064 | Auth logout | Collection Manager (qa.collectionmanager) | Sign out from the user menu | Login page shown | URL /login | PASS |  |
| WEB-065 | Auth /login | Auditor (qa.auditor) | Sign in with valid credentials | App shell shown, lands on dashboard (or first permitted page) | Signed in, landing / | PASS | shots/auditor_landing.png |
| WEB-066 | Nav (AppShell) | Auditor (qa.auditor) | Sidebar shows only items permitted by DEFAULT_ROLE_GRANTS | 49 items | 49 shown; extra=[] missing=[] | PASS | shots/auditor_landing.png |
| WEB-067 | All App.tsx routes | Auditor (qa.auditor) | Open each permitted route (52) by URL | Page renders, no error alert, no no-access card | 52/52 rendered without error UI | PASS | shots/auditor_en_*.png |
| WEB-068 | Guard (forbidden URLs) | Auditor (qa.auditor) | Type each forbidden route URL (3) | No-access card with "Go to <first page>"; no crash/blank | 2/3 OK; NOT blocked: /loans?new=1 | FAIL | shots/auditor_en_loans_new_1.png |
| WEB-069 | Detail pages (row click) | Auditor (qa.auditor) | Click first row on 12 list pages (members, accounts, loans, agents, settlements, service requests, vouchers, manual vouchers, counter receipts) | Detail page/dialog opens without errors | 12/12 opened (/members/7f1bfdcc-55a3-4602-93e9-c33a9ceca145, /counter/receipts, /savings/accounts, /rd/accounts, /fd/accounts, /loans/36628d59-d6ed-451c-886d-7ce397ad41ae, /agents/d368c4ed-9715-470a-8cdb-5c279d7abb39, /agents/settlements, /approvals/0deabaf3-f682-49a9-90cc-00892bba835b, /service-requests/1415d45d-2bdb-43cd-a286-7c9332ff760a, /accounting/vouchers, /accounting/manual-vouchers) | PASS | shots/auditor_en_members_detail.png |
| WEB-070 | Console / network | Auditor (qa.auditor) | Capture console errors and API responses >= 400 on every page | None | 0 console errors, 0 responses >= 400 | PASS |  |
| WEB-071 | Auth logout | Auditor (qa.auditor) | Sign out from the user menu | Login page shown | URL /login | PASS |  |
| WEB-072 | Form /accounting/accounts | Super Admin | Open "New ledger account", clear fields, submit empty; Cancel; reopen + Esc | Validation shown, nothing posted, dialog stays open; Cancel/Esc close | 3 messages; writes=0; cancel closes=true; Esc closes=true | PASS | shots/forms_admin_accounting_accounts_empty.png |
| WEB-073 | Form /accounting/bank-accounts | Super Admin | Open "New bank account", clear fields, submit empty; Cancel; reopen + Esc | Validation shown, nothing posted, dialog stays open; Cancel/Esc close | 4 messages; writes=0; cancel closes=true; Esc closes=true | PASS | shots/forms_admin_accounting_bank_accounts_empty.png |
| WEB-074 | Form /agents/areas | Super Admin | Open "New area", clear fields, submit empty; Cancel; reopen + Esc | Validation shown, nothing posted, dialog stays open; Cancel/Esc close | 3 messages; writes=0; cancel closes=true; Esc closes=true | PASS | shots/forms_admin_agents_areas_empty.png |
| WEB-075 | Form /agents | Super Admin | Open "New agent", clear fields, submit empty; Cancel; reopen + Esc | Validation shown, nothing posted, dialog stays open; Cancel/Esc close | 3 messages; writes=0; cancel closes=true; Esc closes=true | PASS | shots/forms_admin_agents_empty.png |
| WEB-076 | Form /agents/plans | Super Admin | Open "New plan", clear fields, submit empty; Cancel; reopen + Esc | Validation shown, nothing posted, dialog stays open; Cancel/Esc close | 3 messages; writes=0; cancel closes=true; Esc closes=true | PASS | shots/forms_admin_agents_plans_empty.png |
| WEB-077 | Form /fd/accounts | Super Admin | Open "Open fixed deposit", clear fields, submit empty; Cancel; reopen + Esc | Validation shown, nothing posted, dialog stays open; Cancel/Esc close | 6 messages; writes=0; cancel closes=true; Esc closes=true | PASS | shots/forms_admin_fd_accounts_empty.png |
| WEB-078 | Form /fd/schemes | Super Admin | Open "New scheme", clear fields, submit empty; Cancel; reopen + Esc | Validation shown, nothing posted, dialog stays open; Cancel/Esc close | 11 messages; writes=0; cancel closes=true; Esc closes=true | PASS | shots/forms_admin_fd_schemes_empty.png |
| WEB-079 | Form /loans/products | Super Admin | Open "New loan product", clear fields, submit empty; Cancel; reopen + Esc | Validation shown, nothing posted, dialog stays open; Cancel/Esc close | 17 messages; writes=0; cancel closes=true; Esc closes=true | PASS | shots/forms_admin_loans_products_empty.png |
| WEB-080 | Form /loans | Super Admin | Open "New loan application", clear fields, submit empty; Cancel; reopen + Esc | Validation shown, nothing posted, dialog stays open; Cancel/Esc close | 6 messages; writes=0; cancel closes=true; Esc closes=true | PASS | shots/forms_admin_loans_empty.png |
| WEB-081 | Form /rd/accounts | Super Admin | Open "Open RD account", clear fields, submit empty; Cancel; reopen + Esc | Validation shown, nothing posted, dialog stays open; Cancel/Esc close | 6 messages; writes=0; cancel closes=true; Esc closes=true | PASS | shots/forms_admin_rd_accounts_empty.png |
| WEB-082 | Form /rd/schemes | Super Admin | Open "New scheme", clear fields, submit empty; Cancel; reopen + Esc | Validation shown, nothing posted, dialog stays open; Cancel/Esc close | 10 messages; writes=0; cancel closes=true; Esc closes=true | PASS | shots/forms_admin_rd_schemes_empty.png |
| WEB-083 | Form /savings/accounts | Super Admin | Open "Open savings account", clear fields, submit empty; Cancel; reopen + Esc | Validation shown, nothing posted, dialog stays open; Cancel/Esc close | 4 messages; writes=0; cancel closes=true; Esc closes=true | PASS | shots/forms_admin_savings_accounts_empty.png |
| WEB-084 | Form /savings/schemes | Super Admin | Open "New scheme", clear fields, submit empty; Cancel; reopen + Esc | Validation shown, nothing posted, dialog stays open; Cancel/Esc close | 6 messages; writes=0; cancel closes=true; Esc closes=true | PASS | shots/forms_admin_savings_schemes_empty.png |
| WEB-085 | Form /admin/branches | Super Admin | Open "New branch", clear fields, submit empty; Cancel; reopen + Esc | Validation shown, nothing posted, dialog stays open; Cancel/Esc close | 2 messages; writes=0; cancel closes=true; Esc closes=true | PASS | shots/forms_admin_admin_branches_empty.png |
| WEB-086 | Form /admin/financial-years | Super Admin | Open "New financial year", clear fields, submit empty; Cancel; reopen + Esc | Validation shown, nothing posted, dialog stays open; Cancel/Esc close | no messages (Save button disabled until a date is chosen); writes=0; cancel closes=true; Esc closes=true | PASS | shots/forms_admin_admin_financial_years_empty.png |
| WEB-087 | Form /admin/holidays | Super Admin | Open "New holiday", clear fields, submit empty; Cancel; reopen + Esc | Validation shown, nothing posted, dialog stays open; Cancel/Esc close | 2 messages; writes=0; cancel closes=true; Esc closes=true | PASS | shots/forms_admin_admin_holidays_empty.png |
| WEB-088 | Form /admin/roles | Super Admin | Open "New role", clear fields, submit empty; Cancel; reopen + Esc | Validation shown, nothing posted, dialog stays open; Cancel/Esc close | 2 messages; writes=0; cancel closes=true; Esc closes=true | PASS | shots/forms_admin_admin_roles_empty.png |
| WEB-089 | Form /admin/users | Super Admin | Open "New user", clear fields, submit empty; Cancel; reopen + Esc | Validation shown, nothing posted, dialog stays open; Cancel/Esc close | 2 messages; writes=0; cancel closes=true; Esc closes=true | PASS | shots/forms_admin_admin_users_empty.png |
| WEB-090 | Modal /agents/commissions | Super Admin | Open "Compute commission" then Esc (not submitted: form has defaults and would compute commission) | Dialog opens/closes | escCloses=true | PASS |  |
| WEB-091 | Form /members/new | Super Admin | Submit the empty full-page form | Field validation shown or submit disabled; nothing posted | 11 messages; writes=0; one message is raw Zod English (BUG-WEB-02) | FAIL | shots/forms_admin_members_new_empty.png |
| WEB-092 | Form /loans?new=1 | Super Admin | Submit the empty full-page form | Field validation shown or submit disabled; nothing posted | 5 messages; writes=0 | PASS | shots/forms_admin_loans_new_1_empty.png |
| WEB-093 | Form /accounting/manual-vouchers/new | Super Admin | Submit empty manual voucher | Submit disabled / validation; nothing posted | Submit button disabled until lines balance; nothing posted | PASS | shots/forms_admin_accounting_manual_vouchers_new_nosubmit.png |
| WEB-094 | Edit /admin/users | Super Admin | Edit first record, clear all fields, Save (all writes intercepted+aborted), Cancel, reopen | Validation, no write, values restored after Cancel | 1 messages; writes=0; closed=true; restored=true | PASS | shots/edit_admin_users.png |
| WEB-095 | Edit /admin/branches | Super Admin | Edit first record, clear all fields, Save (all writes intercepted+aborted), Cancel, reopen | Validation, no write, values restored after Cancel | 2 messages; writes=0; closed=true | PASS | shots/edit_admin_branches.png |
| WEB-096 | Edit /savings/schemes | Super Admin | Edit first record, clear all fields, Save (all writes intercepted+aborted), Cancel, reopen | Validation, no write, values restored after Cancel | 6 messages; writes=0; closed=true | PASS | shots/edit_savings_schemes.png |
| WEB-097 | Edit /rd/schemes | Super Admin | Edit first record, clear all fields, Save (all writes intercepted+aborted), Cancel, reopen | Validation, no write, values restored after Cancel | 9 messages; writes=0; closed=true | PASS | shots/edit_rd_schemes.png |
| WEB-098 | Edit /fd/schemes | Super Admin | Edit first record, clear all fields, Save (all writes intercepted+aborted), Cancel, reopen | Validation, no write, values restored after Cancel | 20 messages; writes=0; closed=true | PASS | shots/edit_fd_schemes.png |
| WEB-099 | Edit /loans/products | Super Admin | Edit first record, clear all fields, Save (all writes intercepted+aborted), Cancel, reopen | Validation, no write, values restored after Cancel | 14 messages; writes=0; closed=true | PASS | shots/edit_loans_products.png |
| WEB-100 | Edit /agents/areas | Super Admin | Edit first record, clear all fields, Save (all writes intercepted+aborted), Cancel, reopen | Validation, no write, values restored after Cancel | 1 messages; writes=0; closed=true | PASS | shots/edit_agents_areas.png |
| WEB-101 | Edit /agents/plans | Super Admin | Edit first record, clear all fields, Save (all writes intercepted+aborted), Cancel, reopen | Validation, no write, values restored after Cancel | 2 messages; writes=0; closed=true | PASS | shots/edit_agents_plans.png |
| WEB-102 | Edit /admin/holidays | Super Admin | Open edit form | Edit dialog | no edit control found (no holidays in the selected year) | BLOCKED |  |
| WEB-103 | Edit /accounting/accounts | Super Admin | Edit first record, clear all fields, Save (all writes intercepted+aborted), Cancel, reopen | Validation, no write, values restored after Cancel | 2 messages; writes=0; closed=true | PASS | shots/edit_accounting_accounts.png |
| WEB-104 | Edit /admin/number-series | Super Admin | Edit first record, clear all fields, Save (all writes intercepted+aborted), Cancel, reopen | Validation, no write, values restored after Cancel | 2 messages; writes=0; closed=true; raw Zod text: "String must contain at least 1 character(s)" (BUG-WEB-02) | FAIL | shots/edit_admin_number_series.png |
| WEB-105 | Edit /agents | Super Admin | Open edit form | Edit dialog | no edit control found (agents are edited on the detail page) | BLOCKED |  |
| WEB-106 | Edit /admin/society | Super Admin | Edit first record, clear all fields, Save (all writes intercepted+aborted), Cancel, reopen | Validation, no write, values restored after Cancel | 1 messages; writes=0; closed=undefined | PASS | shots/edit_society.png |
| WEB-107 | Users | Super Admin | Create user with existing username manager@test.com | Field error "already in use", not saved | duplicate username manager@test.com -> dialog open=1, messages= * / Already in use. Choose a different value. /  * / Shree Sahyog Credit & Supply Co-operative Society Ltd Co-operative Society Management Dashboard MEMBERS Member register Member Registration Exp | PASS | shots/users_duplicate.png |
| WEB-108 | Users | Super Admin | Create user with invalid mobile/email | Field validation | invalid mobile/email -> Enter a valid 10-digit mobile number. / Enter a valid email address. | PASS | shots/users_invalid.png |
| WEB-109 | Members detail | Super Admin | Member M000001 page shows "Collect payment" | Button visible (has counter permission, member ACTIVE) | member page shows Collect payment button | PASS | shots/wf_member_detail.png |
| WEB-110 | Counter | Super Admin | Click "Collect payment" on member page | Opens /counter?memberId=<id> with member preselected | Collect payment navigates to /counter?memberId=7f1bfdcc-5 | PASS |  |
| WEB-111 | Counter | Super Admin | Enter "abc" as amount and post | Line validation, nothing posted | invalid amount "abc" rejected client-side: Enter an amount with up to 2 decimals.; posts=0 | PASS | shots/wf_counter_invalid.png |
| WEB-112 | Counter | Super Admin | Enter 0 as amount and post | Line validation, nothing posted | zero amount rejected: The amount must be more than zero.; posts=[] | PASS | shots/wf_counter_zero.png |
| WEB-113 | Counter | Super Admin | Savings line ₹10, cash, post | Receipt created, success card | 201 Created, receipt HO/2026-27/R0000002, total ₹10.00, success card + toast | PASS | shots/wf_counter_posted.png |
| WEB-114 | Counter receipt PDF | Super Admin | Open receipt PDF on A5 | PDF blob (A5 page 420x596pt) | receipt PDF a5: %PDF- 33205 bytes src=blob:http://localhost:5173/6ae | PASS | shots/wf_counter_receipt_a5.png |
| WEB-115 | Counter receipt PDF | Super Admin | Open receipt PDF on 58mm | PDF blob (165pt wide) | receipt PDF 58mm: %PDF- 33555 bytes src=blob:http://localhost:5173/d91 | PASS | shots/wf_counter_receipt_58mm.png |
| WEB-116 | Counter receipt PDF | Super Admin | Open receipt PDF on 80mm | PDF blob (227pt wide) | receipt PDF 80mm: %PDF- 34625 bytes src=blob:http://localhost:5173/dfe | PASS | shots/wf_counter_receipt_80mm.png |
| WEB-117 | Counter receipt PDF | Super Admin | Open receipt PDF in Gujarati only | PDF blob | receipt PDF gu: 29073 bytes | PASS | shots/wf_counter_receipt_a5_gu.png |
| WEB-118 | Savings account detail | Super Admin | Deposit dialog, submit empty | Validation, nothing posted | empty deposit shows validation: Enter an amount with up to 2 decimals. | PASS | shots/wf_savings_deposit_empty.png |
| WEB-119 | Savings account detail | Super Admin | Deposit ₹10 cash on HO/SB/000001 | Posted; balance 13,850 -> 13,870 incl. counter ₹10 | savings deposit ₹10 -> 201 {"id":"d18411d3-6b0c-445b-8e33-a0d70a063b04","accountId":"a18c9cc7-69ce-4996-9072-25a4ee9a4164","branchId":"2a0a3035-8111-4bba-8517-67559914d11e","txn | PASS | shots/wf_savings_deposit_done.png |
| WEB-120 | Manual vouchers (maker) | Super Admin | Create manual voucher ₹10 (needs approval) | Saved as PENDING approval | admin created manual voucher ₹10 (2202 · GST Payable / 3101 · Reserve Fund) -> 201 {"status":"PENDING","approvalId":"0deabaf3-f682-49a9-90cc-00892bba835b","manualVoucherId":"4da7c601-1247-4ccd-a727-5fb162d905cb","requestNo":"HO/2026-27/MV00000 | PASS | shots/wf_manual_voucher_submitted.png |
| WEB-121 | Counter receipts | Super Admin | Find the new receipt in /counter/receipts | Listed | receipt HO/2026-27/R0000002 listed in Counter receipts | PASS | shots/wf2_counter_receipts.png |
| WEB-122 | Counter receipts | Super Admin | Search by receipt no. | Only that receipt | search "R0000002" -> 1 row(s) | PASS | shots/wf2_receipts_search.png |
| WEB-123 | Counter receipts | Super Admin | Search by member name | Rows shown | search by member name "Kiran" returns rows | PASS |  |
| WEB-124 | Counter receipts | Super Admin | Search with no match | Empty state for "no match" | search with no match shows "No counter receipts yet." | FAIL | shots/wf2_receipts_empty.png |
| WEB-125 | Counter receipts | Super Admin | From-date filter in the future | Empty list | From date 2030-01-01 filter -> "No counter receipts yet." | PASS |  |
| WEB-126 | Counter receipts | Super Admin | Open receipt detail dialog | Shows receipt no., member, line ₹10.00, voucher | receipt detail dialog shows HO/2026-27/R0000002 with ₹10.00 | PASS | shots/wf2_receipt_detail.png |
| WEB-127 | Counter receipts | Super Admin | Open 58mm PDF from the detail dialog | PDF blob | PDF (58mm) from detail 33555 bytes | PASS | shots/wf2-detail-58mm.pdf |
| WEB-128 | Savings account detail | Super Admin | Statement PDF | PDF blob in preview | savings Statement: {"dialog":1,"popup":false,"size":16836,"head":"%PDF-","file":"","shot2":""} | PASS | shots/wf2_savings_Statement.png |
| WEB-129 | Savings account detail | Super Admin | Passbook PDF | PDF blob in preview | savings Passbook: {"dialog":1,"popup":false,"size":17570,"head":"%PDF-","file":"","shot2":""} | PASS | shots/wf2_savings_Passbook.png |
| WEB-130 | Header global search | Super Admin | Search "Kiran" from the top bar | Member list filtered | header global search -> /members?q=Kiran | PASS | shots/wf2_global_search.png |
| WEB-131 | Header global search | Super Admin | Search with no match | Empty state | global search no match -> "No records found." | PASS |  |
| WEB-132 | Approvals (checker) | Branch Manager | Open Approvals inbox | Admin's manual voucher listed; bell badge count | manager sees Manual voucher request in Approvals inbox (bell badge "1") | PASS | shots/wf2_manager_approvals.png |
| WEB-133 | Approvals (checker) | Branch Manager | Open the approval detail | Narration, Approve/Reject shown (not acted on) | approval detail shows narration + Approve/Reject (not acted on) | PASS | shots/wf2_manager_approval_detail.png |
| WEB-134 | Public /verify/receipt/:token | Anonymous | Open verify URL of the new counter receipt (token from the receipt's verifyToken) | "Genuine" with masked member/account | verify page valid token: "Receipt verification This receipt is genuine. SOCIETY Shree Sahyog Credit & Supply Co-operative Society Ltd BRANCH Head Office RECEIPT NUMBER HO/2026-27/R0000002 DATE 15/12/2026 AMOUNT ₹10.00 PAYMENT MODE Cash ACCOUNT Savings · ••••00 | PASS | shots/wf2_verify_valid.png |
| WEB-135 | Public /verify/receipt/:token | Anonymous | Open verify URL with an invalid token | "Receipt not found" message, no crash | verify page invalid token: "Receipt verification Receipt not found This receipt could not be verified. Please contact the society's branch." | PASS | shots/wf2_verify_invalid.png |
| WEB-136 | Session | Super Admin | Logout, then browser Back | Login page, no protected data | after logout, Back -> /login loginForm=1 protectedMain=0; cookies left= | PASS | shots/sess_logout_back.png |
| WEB-137 | Session | Super Admin | Logout, then type a protected deep link | Redirect to login | after logout, direct URL to member detail -> /login | PASS | shots/sess_logout_direct.png |
| WEB-138 | Session | Super Admin | Sign in after being sent to login from a deep link | Return to the deep link | after login from a deep link, lands on / (deep link /members/7f1bfdcc-55a3-4602-93e9-c33a9ceca145) | FAIL |  |
| WEB-139 | Session | Anonymous | Garbage refresh cookie (cssl_rt), reload | Login page, no crash | garbage refresh cookie -> /login (login shown, no crash) | PASS | shots/sess_garbage_cookie.png |
| WEB-140 | Session | Super Admin | Garbage localStorage (cssl.lang/branch/fy) then sign in | App renders, falls back to defaults | garbage localStorage (lang=xx, branch=not-a-uuid, fy={{bad) -> page renders; html lang=en; net errors=["401 /api/v1/auth/refresh {\"code\":\"SESSION_EXPIRED\",\"message\":\"SESSION_EXPIRED\",\"traceId\":\"3a5d7aaa-b2aa-4"] | PASS | shots/sess_garbage_ls.png |
| WEB-141 | Session | Super Admin | With garbage branch/FY open savings list | No API errors | with garbage branch/fy, savings list net errors=[] | PASS | shots/sess_garbage_ls_savings.png |
| WEB-142 | Session | Super Admin | Expired access token (401) with no refresh cookie | Back to login page | expired access token + no refresh cookie -> /login (login page) | PASS | shots/sess_expired.png |
| WEB-143 | Session | Super Admin | Expired access token (401) with valid refresh cookie | Silent refresh + retry; page shows data | 401 on a call with a valid refresh cookie -> silently refreshed, list shown (rows=1, refresh calls=1) | PASS | shots/sess_silent_refresh.png |
| WEB-144 | Auth /login | Anonymous | Wrong password | Error message | Alert "The username or password is incorrect." shown (note: the Alert has no role="alert", BUG-WEB-15) | PASS | shots/sess_wrong_password.png |
| WEB-145 | Auth /login | Anonymous | Submit empty login | Field validation | empty login submit shows: This field is required. / This field is required. | PASS | shots/sess_empty_login.png |
| WEB-146 | i18n Members /members/new | Super Admin | Gujarati: submit empty registration | All messages in Gujarati | gu: /members/new empty submit messages (11); English ones: ["Invalid enum value. Expected 'MALE' / 'FEMALE' / 'OTHER', received ''"] | FAIL | shots/extra_gu_member_new_empty.png |
| WEB-147 | i18n form /admin/users | Super Admin | Gujarati: submit empty create form | Messages in Gujarati | gu: /admin/users create-form empty submit (2 msgs) English: []; latin text in dialog/page: ["Super Administrator","Arvind Solanki","Mahesh Desai","QA Accountant","QA Auditor","QA Collection Manager","QA Deposit Officer","QA Loan Officer"] | PASS | shots/extra_gu_form_admin_users.png |
| WEB-148 | i18n form /savings/accounts | Super Admin | Gujarati: submit empty create form | Messages in Gujarati | gu: /savings/accounts create-form empty submit (3 msgs) English: []; latin text in dialog/page: ["Super Administrator","SB-GEN"] | PASS | shots/extra_gu_form_savings_accounts.png |
| WEB-149 | i18n form /loans/products | Super Admin | Gujarati: submit empty create form | Messages in Gujarati | gu: /loans/products create-form empty submit (15 msgs) English: []; latin text in dialog/page: ["Super Administrator"] | PASS | shots/extra_gu_form_loans_products.png |
| WEB-150 | i18n form /admin/branches | Super Admin | Gujarati: submit empty create form | Messages in Gujarati | gu: /admin/branches create-form empty submit (2 msgs) English: []; latin text in dialog/page: ["Super Administrator"] | PASS | shots/extra_gu_form_admin_branches.png |
| WEB-151 | i18n /counter | Super Admin | Gujarati: counter page with member | No English UI text (data excepted) | Only Latin text is the signed-in user name "Super Administrator" (data); all UI labels Gujarati | PASS | shots/extra_gu_counter.png |
| WEB-152 | i18n Approval detail | Super Admin | Gujarati: approval detail | No raw keys | gu approval detail: keys= latin=["Super Administrator","QA test manual voucher Rs10 (maker-checker check, do not approve)"] | PASS | shots/extra_gu_approval_detail.png |
| WEB-153 | i18n Member detail tabs | Super Admin | Gujarati: click every member tab | No raw keys / English UI text, no API errors | No raw keys, no API errors. History tab shows English reasons "Application submitted", "Admission approved" (BUG-WEB-08); Loans tab shows "STANDARD" (BUG-WEB-03); other Latin text is member data | FAIL |  |
| WEB-154 | Activity log | Super Admin | Next/Previous page | Page indicator + rows change | activity log pagination: Page 1 of 23 -> Page 2 of 23, rows changed=true | PASS | shots/extra_activity_pagination.png |
| WEB-155 | Savings (read-only) | Auditor | Savings account detail | Only Statement/Passbook, no write buttons | auditor savings detail buttons: Statement, Passbook | PASS | shots/extra_auditor_savings.png |
| WEB-156 | Members (read-only) | Auditor | Member detail | No Collect payment/Edit/Change status | auditor member detail buttons: ID card, Membership certificate, Profile, KYC, Nominees, Share Capital, Savings Account, Recurring Deposit, Fixed Deposit, Loans, Member Ledger, History | PASS | shots/extra_auditor_member.png |
| WEB-157 | Loans /loans?new=1 | Auditor | Type /loans?new=1 (no loans.apply) | No application form (no-access or plain list) | auditor (no loans.apply) opening /loans?new=1 -> application dialog shown=1. options=2; responses=["403 POST /api/v1/loans/preview {\"code\":\"FORBIDDEN\",\"message\":\"FORBIDDEN\",\"params\":{\"permission\":\"loans.apply\"},\"traceId\":\"3318b5b9-","403 POST  | FAIL | shots/extra_auditor_loan_apply.png |
| WEB-158 | Reports: Member register | Super Admin | Open report, export PDF, Excel, CSV | Data shown; PDF blob; .xlsx (zip) and .csv downloads | Member register: rows=1 errs= net=[] pdf={"size":25989,"head":"%PDF-"} xlsx={"size":7526,"zip":true} csv={"size":186,"first":"﻿Member no.,Name,Branch,Member type,Admission date,Status,Shares,Share capital\r"} | PASS | shots/rpt_Member_register.png |
| WEB-159 | Reports: Savings account register | Super Admin | Open report, export PDF, Excel, CSV | Data shown; PDF blob; .xlsx (zip) and .csv downloads | Savings account register: rows=1 errs= net=[] pdf={"size":26583,"head":"%PDF-"} xlsx={"size":7485,"zip":true} csv={"size":181,"first":"﻿Account no.,Member no.,Name,Scheme,Opened on,Status,Balance\r"} | PASS | shots/rpt_Savings_account_register.png |
| WEB-160 | Reports: Loan overdue and classification | Super Admin | Open report, export PDF, Excel, CSV | Data shown; PDF blob; .xlsx (zip) and .csv downloads | Loan overdue and classification: rows=1 errs= net=[] pdf={"size":27451,"head":"%PDF-"} xlsx={"size":7741,"zip":true} csv={"size":296,"first":"﻿Account no.,Member no.,Name,Product,Principal outstanding,Days past due,Overdue principal,Overdue interest,Penal inte | PASS | shots/rpt_Loan_overdue_and_classification.png |
| WEB-161 | Reports: Day book | Super Admin | Open report, export PDF, Excel, CSV | Data shown; PDF blob; .xlsx (zip) and .csv downloads | Day book: rows=44 errs= net=[] pdf={"size":35870,"head":"%PDF-"} xlsx={"size":9432,"zip":true} csv={"size":5480,"first":"﻿Date,Voucher no.,Voucher type,Code,Account,Narration,Debit,Credit\r"} | PASS | shots/rpt_Day_book.png |
| WEB-162 | Reports: Trial balance | Super Admin | Open report, export PDF, Excel, CSV | Data shown; PDF blob; .xlsx (zip) and .csv downloads | Trial balance: rows=14 errs= net=[] pdf={"size":30141,"head":"%PDF-"} xlsx={"size":8323,"zip":true} csv={"size":1261,"first":"﻿Code,Account,Group,Opening Dr,Opening Cr,Debit,Credit,Closing Dr,Closing Cr\r"} | PASS | shots/rpt_Trial_balance.png |
| WEB-163 | Reports: Balance sheet | Super Admin | Open report, export PDF, Excel, CSV | Data shown; PDF blob; .xlsx (zip) and .csv downloads | Balance sheet: rows=26 errs= net=[] pdf={"size":29799,"head":"%PDF-"} xlsx={"size":8042,"zip":true} csv={"size":828,"first":"﻿Code,Particulars,Amount\r"} | PASS | shots/rpt_Balance_sheet.png |
| WEB-164 | Reports: Agent collection register | Super Admin | Open report, export PDF, Excel, CSV | Data shown; PDF blob; .xlsx (zip) and .csv downloads | Agent collection register: rows=3 errs= net=[] pdf={"size":27223,"head":"%PDF-"} xlsx={"size":7752,"zip":true} csv={"size":546,"first":"﻿Date,Receipt no.,Agent,Member no.,Name,Account type,Account no.,Mode,Amount,Late fee,Status\r"} | PASS | shots/rpt_Agent_collection_register.png |
| WEB-165 | Member detail | Super Admin | ID card PDF | PDF blob | member ID card: {"size":14747,"head":"%PDF-","shot":""} net=[] | PASS |  |
| WEB-166 | Member detail | Super Admin | Membership certificate PDF | PDF blob | member Membership certificate: {"size":14731,"head":"%PDF-","shot":""} net=[] | PASS |  |
| WEB-167 | Member ledger | Super Admin | Member Ledger tab -> PDF export | PDF blob | member ledger PDF export: {"size":20827,"head":"%PDF-"} | PASS | shots/member_ledger_pdf.png |
| WEB-168 | Loan detail | Super Admin | Loan detail page loads (buttons: Collect repayment, Part payment, Levy charge, Foreclose, Sanction letter, Loan agreement) | No errors | loan detail tabs:  | PASS | shots/loan_detail_tabs.png |
| WEB-169 | Accounting statements | Super Admin | Click every tab | No errors | statements tabs: Trial balance:ok:0 / Profit and loss:ok:0 / Balance sheet:ok:0 / Cash flow:ok:0 | PASS | shots/statements.png |
| WEB-170 | Accounting books | Super Admin | Click every tab | No errors | books tabs: Day book:ok:0 / Cash book:ok:0 / Bank book:ok:0 / General ledger:ok:0 | PASS | shots/books.png |
| WEB-171 | FD detail | Super Admin | FD receipt PDF | PDF blob | FD receipt: {"size":18643,"head":"%PDF-","shot":"","net":[]} | PASS |  |
| WEB-172 | Loan detail | Super Admin | Sanction letter PDF | PDF blob | Sanction letter: {"size":17136,"head":"%PDF-","shot":"","net":[]} | PASS |  |
| WEB-173 | Loan detail | Super Admin | Loan agreement PDF | PDF blob | Loan agreement: {"size":20895,"head":"%PDF-","shot":"","net":[]} | PASS |  |
| WEB-174 | Agent collections | Super Admin | Receipt icon on a collection row | PDF opens in a new tab | agent collection receipt (opens new tab): {"popup":"blob:http://localhost:5173/cc176bba-0c66","popupPdf":{"size":31638,"head":"%PDF-"},"net":[]} | PASS |  |
| WEB-175 | Approvals reject guard | Branch Manager | Reject with empty remarks | Not allowed | Reject button disabled until remarks entered | PASS | shots/wf2_manager_approval_detail.png |
| WEB-176 | Responsive 390x844 (detail pages) | Super Admin | Counter with member, member detail, savings detail, loan detail, receipts, manual voucher form, member form, modal | No overflow | Member detail header: "Membership certificate" button off-screen (main scrolls horizontally); others OK | FAIL | shots/m2_members_7f1bfdcc_55a3_4602_93e9_c33a9ceca145.png |
| WEB-177 | Counter receipt PDF page sizes | Super Admin | Inspect MediaBox of saved PDFs | A5 420x596pt, 58mm 165pt, 80mm 227pt | A5 420x595.9, 58mm 165.1x525, 80mm 227x528, all 1 page | PASS | shots/wf-counter-receipt-58mm.pdf |
| WEB-178 | Public verify page (mobile) | Anonymous | Verify page at 390px | Readable | Readable, no overflow | PASS | shots/wf2_verify_mobile.png |
| WEB-179 | Public verify page console | Anonymous | Console/network on /verify/receipt/* | No errors | POST /api/v1/auth/refresh -> 401 (x1-4) logged as console errors (BUG-WEB-13) | FAIL | shots/wf2_verify_valid.png |
