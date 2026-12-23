# Customer mobile app (Phase 15)

Android app for the society's members: their own accounts, schedules, statements, receipts and service requests.
Code: `apps/customer-mobile` (Expo SDK 58, React Native 0.88, React 19.3). Server: `apps/api/src/modules/customer`.

The app is **read-only for money**. A member can never move money, open an account, apply for a loan or change a
balance from the app (rules §8). The only things a member changes themselves are their nominees and photo (when the
society allows it) and their own service requests.

## What the member can do

| Area | Screens |
| --- | --- |
| First start | Splash, onboarding (language choice and what the app offers) |
| Sign in | Mobile number → 6-digit one-time code (OTP); a PIN (4–6 digits) and optional fingerprint unlock the app afterwards; the app locks after 2 minutes in the background; 5 wrong PINs remove the session from the phone |
| Home | Total deposits (savings + RD + FD incl. interest waiting to be paid out), loans outstanding, share capital; RD overdue and loan past-due warnings; deposits maturing in the next 90 days; quick links |
| Accounts | Savings, RD, FD and loan accounts (active, matured, frozen and closed) and share capital |
| Savings | Balance, rate, minimum balance, interest earned so far; statement for this month / 3 / 6 months / this financial year / last financial year with opening and closing balance; statement PDF |
| RD | Balance, installments paid, maturity, dues now, late fee payable, default flag; installment schedule with status; transactions for a period; statement PDF for the period; passbook PDF |
| FD | Principal, rate, interest type and payout, maturity amount, interest posted / paid / payable, TDS; payout schedule; transactions for a period; statement PDF for the period; FD receipt PDF |
| Loan | Outstanding principal, dues now, overdue principal / interest, penal, charges, advance, next installment; schedule with days past due; transactions for a period; statement PDF for the period; closure certificate PDF once the loan is closed. **View only** (loans are applied for and sanctioned at the branch by staff in the admin web) |
| Receipts | Receipts given by field agents (posted, or awaiting verification of a digital payment), with the agent's name; the receipt PDF can be shared |
| Statements | One period for everything: the member statement across all accounts (member ledger) PDF, and every savings / RD / FD / loan account listed with its own statement PDF (tap to open the account) |
| Maturities | All open deposits by maturity date, matured ones first |
| Profile and KYC | Personal details, contacts, addresses, PAN and Aadhaar **masked**, KYC documents with verification status and expiry (no document images), nominees, photo |
| Nominees | Add / change / remove up to 5 nominees; shares must total 100 % (decimal arithmetic); guardian for a minor. Saved at once, no staff approval (when the society allows it) |
| Photo | Take or choose a photo (JPEG / PNG / WebP, up to 5 MB). Saved at once, no staff approval (when the society allows it) |
| Service requests | Support, complaint, account closure (savings / RD / FD that are active, frozen or matured), certified statement copy (with a period); conversation with the society; withdraw while open |
| Help and contact | Branch and society address, phone (opens the dialler), e-mail, website; ask a question / register a complaint |
| Settings | Language (en / gu, saved on the phone and on the user profile), fingerprint, change PIN (needs the current PIN), sign out, version, server |

Not in the app (owner's decisions, 2026-12-04): loan applications, online payment (needs a payment gateway with
server-side verification; not chosen), notifications (Phase 16 is on hold).

Everything else about the member (name, mobile, address, KYC, bank details…) is changed only by staff in the admin
web; the app says so on the profile screen.

## Sign-in and sessions

1. `POST /auth/otp/request {mobile, purpose: CUSTOMER_LOGIN}` answers the same way whether or not the number belongs
   to a member (no enumeration). At most 5 codes per mobile per 15 minutes; the app allows a resend after 60 s.
2. `POST /auth/otp/verify` signs in an **ACTIVE** member whose mobile matches (the customer user is provisioned on
   first sign-in). 5 wrong codes end the challenge. The refresh token comes back in the body and is kept in the
   Android keystore (`expo-secure-store`, this device only); the access token stays in memory.
3. Session length is the society's setting **`customer.app`** (Society → Policies → Customer app):
   `sessionIdleDays` (default 30) and `sessionMaxDays` (default 90, idle ≤ max). Staff sessions keep the security
   policy's idle minutes. A staff login can never claim the customer session length (`clientApp` accepts only
   `admin-web` and `agent-mobile`).
4. The member's data is **not stored on the phone** (no offline cache); queries are dropped from memory on sign-out.
   Cloud backup of the app is off (`allowBackup: false`).
5. Signing in with another member's number on the same phone clears the previous PIN and fingerprint setting.

**Production blocker:** the server only has `OTP_PROVIDER=none|log` today (`log` writes the code to the API log and
is refused in production). Members cannot sign in on a production server until an SMS provider is connected, which
is part of Phase 16 (on hold). The app shows "Sign-in codes cannot be sent at the moment" when no provider is set.

## How the read-only views are guaranteed to match staff views

`CustomerService` first checks that the account belongs to the signed-in member and is in a visible status (savings:
active / frozen / closed; RD and FD: active / matured / closed; loans: active / closed — pending, rejected and
cancelled ones are hidden and answer 404). It then calls the **same module service** the admin web uses, with a
synthetic read-only principal holding only the view permission for that account's branch, and returns a whitelist
of fields (no guarantors, assessments, internal remarks or staff ids). `apps/api/test/customer-app.e2e.test.ts`
(26 tests) asserts that balances, positions, schedules and statements equal what staff see for the same account,
that another member's account answers 404, that customers cannot reach staff endpoints (and staff cannot reach
customer ones), and that no customer call can change a balance.

## Customer API (`/api/v1/customers/me`, customer sessions only)

| Method | Path | Notes |
| --- | --- | --- |
| GET | `` | Profile (masked PAN / Aadhaar, KYC status, nominees, share holding, self-service flags) |
| GET | `support` | Society and branch contacts |
| PUT | `nominees` | Replace own nominees (`CUSTOMER_SELF_SERVICE_DISABLED` when off) |
| POST | `photo` | Multipart `file`, image only, 5 MB |
| GET | `accounts`, `shares` | Overview with totals |
| GET | `savings/:id`, `savings/:id/statement?from&to` | |
| GET | `rd/:id`, `rd/:id/transactions?from&to` | Position and schedule as the engine computes them |
| GET | `fd/:id`, `fd/:id/transactions?from&to` | |
| GET | `loans/:id`, `loans/:id/transactions?from&to` | |
| GET | `{savings,rd,fd,loans}/:id/pdf/statement?from&to` | Period statement of any account: opening and closing position (balance; FD also interest payable; loan principal outstanding) read from the stored rows, and the period's transactions. `from` defaults to the opening / disbursement date, `to` to today |
| GET | `rd/:id/pdf/passbook`, `fd/:id/pdf/receipt`, `loans/:id/pdf/closure-certificate` | `lang=en|gu|en+gu` (all PDFs); the certificate only for a closed loan (`CUSTOMER_DOCUMENT_NOT_AVAILABLE`) |
| GET | `pdf/statement?from&to` | Member ledger PDF |
| GET | `receipts`, `receipts/:id/pdf` | Agent receipts |
| GET / POST | `service-requests`, `service-requests/:id`, `:id/messages`, `:id/cancel` | Create, message and cancel take an `Idempotency-Key` |

## Service requests (staff side)

Admin web → Members → **Service requests** (`serviceRequests.view`; replying and changing the status need
`serviceRequests.manage`, given to Society Admin and Branch Manager by default). The menu shows the number of open
requests. Staff reply (an open request moves to *In progress*), then *Resolve* or *Reject* with a message the member
sees. The actual work (closing an account, preparing a statement copy) is done in the relevant module; the request
records the outcome.

Rules enforced in the database (`database/sql/011_customer_app.sql`): an account is given exactly for closure and
statement requests; closure only for savings / RD / FD; a period only for statement copies (from ≤ to); a closed
request has its closing time and user; facts of a request and every message are immutable; nothing is deleted. One
open request of a kind per account (`SERVICE_REQUEST_DUPLICATE`). Numbers come from the `SERVICE_REQUEST` series
(`{BRANCH}/{FY}/SR{SEQ:6}`).

## Building

Same tooling as the agent app (see `docs/modules/AGENT_MOBILE.md`):

- `npm run export:android -w @cssl/customer-mobile` — Metro bundle check (1185 modules, Hermes bytecode).
- `npm test -w @cssl/customer-mobile` — unit tests of the app logic (periods, maturities, nominee shares, input).
- `npm run build:apk` / `build:apk:prod` / `build:aab` in `apps/customer-mobile` — local signed builds. They need
  JDK 17, the Android SDK and the society's upload key in `~/.gradle/gradle.properties` (created once with
  `apps/agent-mobile/scripts/create-upload-keystore.sh`; one upload key signs both apps). A release build without
  the key fails.
- Variants: development `org.cssl.member.dev` ("CSSL Member (Dev)", plain HTTP to the emulator / LAN API allowed);
  production `org.cssl.member`, which refuses to build without an HTTPS `EXPO_PUBLIC_API_URL`. Override with
  `APP_ANDROID_PACKAGE`, `APP_NAME`, `APP_VERSION_CODE`.
- Development sign-in: set `OTP_PROVIDER=log` on the API and read the code from the API log;
  `EXPO_PUBLIC_DEV_MOBILE` in `apps/customer-mobile/.env.development.local` (git-ignored) pre-fills the mobile.

## Known gaps

- Not yet run on a phone or emulator, and no signed APK / AAB yet (no JDK / Android SDK on the development machine).
- SMS OTP provider needed for production (see above).
- Counts inside sentences are shown in Latin digits even when Gujarati numerals are on (amounts and dates follow the
  setting), as in the agent app.
- PDFs follow the app language (en or gu); the bilingual en+gu layout is available from the API but not offered in
  the app.
