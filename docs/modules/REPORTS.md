# Dashboards and reports (Phase 17)

## What is built

- **Dashboard** (`/`, `GET /dashboard/summary`):
  - KPI tiles: members, share capital, savings / RD / FD deposits, loans outstanding, collections today and this month, cash and bank, pending approvals.
  - Branch comparison charts: deposits by branch, loans outstanding vs overdue, collections this month, members, admissions trend and members by status.
  - A branch comparison table carries the same figures, so the charts are never the only way to read them.
  - Series colours are fixed in order (`#257de0`, `#f47230`, `#00b894`; checked with the dataviz palette validator). Legends are always shown, and tooltips and legends use text colours.
- **Reports hub** (`/reports`, permission `reports.view`): 17 built-in reports, plus every active template.

  | Category | Reports |
  |---|---|
  | Members and shares | member register, share capital register |
  | Deposits | savings, RD and FD registers, deposit summary, maturity register (FD and RD) |
  | Loans | loan register, loan portfolio by product, loan overdue and classification |
  | Collections | agent collection register |
  | Books and statements | day book, cash book, general ledger (ledger account required), trial balance, income and expenditure, balance sheet |

  - **Filters:** period or as-of date, branch, agent, member, ledger account, scheme/product and status, depending on the report. Branch scope follows the user's permission (`p.branchScope`). A branch the user cannot see returns no rows.
  - **Output:** on-screen preview, browser print (menus hidden, full width), and export to PDF, Excel and CSV in English, Gujarati or both. The output language defaults to the user's UI language.
  - **Limits:** each report is capped at 20,000 rows (`REPORT_TOO_LARGE`). Every export is written to the audit log (`reports.export`).
- **Report templates** (`/reports/templates`; manage: `reports.templates.manage`, granted to Society Admin and Accountant):
  - Each template is a list of lines: HEADING, LINE (the sum of account groups, including sub-groups, and/or accounts, shown debit − credit or credit − debit) and TOTAL (adds up earlier lines; a `-` prefix subtracts).
  - Basis BALANCE gives balances as of a date. Basis MOVEMENT gives movement in a period and excludes FY closing vouchers.
  - Every edit increases the version, and the version is printed on the report. Templates are retired, never deleted (a DB trigger blocks deletes).
  - Templates are configurable, subject to review by the society's auditor and legal advisor.

## How totals reconcile

- **Registers** read the product transaction tables, not the ledger:
  - Savings and share balances are signed sums.
  - RD, FD and loan balances take the latest `balance_after` / `payable_after` / `principal_after`.
- **Ledger checks:** `apps/api/test/reports.e2e.test.ts` (19 tests) checks the following against the trial balance, both today and at a mid-period date:
  - each register total against its control account (`cssl_accounting_mappings` components SHARE_CAPITAL, SAVINGS_DEPOSIT, RD_DEPOSIT, FD_DEPOSIT plus FD_INTEREST_PAYABLE, LOAN_PRINCIPAL), in total and per branch;
  - the day book, cash book and trial balance reports;
  - an ASSETS balance template against the balance sheet total assets;
  - an INCOME movement template against the P&L total income.

## Exports

- **Excel** (exceljs):
  - Amounts are numeric cells with the format `#,##0.00`.
  - Totals are the server's decimal totals, not formulas.
  - Dates use the society date format.
  - Bilingual output puts English and Gujarati in the same cell, on separate lines.
- **CSV:** UTF-8 with a BOM, so Excel opens the Gujarati text correctly.
- **PDF:**
  - Rendered by the existing PDF service (Chromium) with embedded Noto fonts and page numbers. Landscape when there are more than 7 columns.
  - Gujarati conjuncts are written with `ActualText`, so copying text out of the PDF gives the original string.
  - The test extractor `apps/api/test/pdf-text.mjs` reads it that way. pdf.js ignores ActualText and shows conjuncts as blanks.

## Known gaps

- Inventory and payroll reports are out of scope while Phases 12 and 13 are on hold.
- The cash flow statement and the bank reconciliation stay on the Accounting screens (print only). Agent commission and target reports stay on the Agents screens. None of these are in the reports catalogue.
- Exports run synchronously in the request. There is no background job or scheduled email; scheduled email belongs with Phase 16 notifications, which is on hold.
- Template lines are entered as comma-separated codes. There is no account picker yet.
