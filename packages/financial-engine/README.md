# @cssl/financial-engine

A set of pure financial calculations for the Cooperative Credit & Supply Society system. It covers money and
rounding, dates and calendars, day-count bases, interest, recurring deposits (RD), fixed deposits (FD), savings,
loans and commission.

- **No I/O and no clock.** Every function is pure. "Today" is always passed in explicitly as `asOfDate`.
- **No JS `number` for money.** Amounts and rates are `DecimalInput` (`string | Decimal`) and results are `Decimal`.
  Call `.toFixed(2)` (or similar) at the boundary. Plain numbers are used only for counts: installments, days,
  months and weekday indexes.
- The engine uses its **own `Decimal` clone** (40 significant digits, ROUND_HALF_UP for intermediate steps). The
  global `decimal.js` configuration is never touched.
- **Nothing is hard-coded.** Rates, penalties, grace days, rounding, day-count basis, compounding, late-fee rules,
  allocation order, asset buckets, TDS thresholds and slabs all come in as configuration. There are no default
  interest rates.
- **Dates** are ISO `YYYY-MM-DD` strings with no timezone. All date arithmetic runs on UTC epoch days.
- **Errors.** Invalid input throws `FinancialEngineError` with a stable `code` (for example `RD.INVALID_SCHEDULE` or
  `LOAN.PART_PAYMENT_EXCEEDS_OUTSTANDING`). Translate the `code` through i18n. `message` is for developers only.

Commands (run from the repo root): `npm run test -w @cssl/financial-engine`, `npm run typecheck -w @cssl/financial-engine`,
`npm run build -w @cssl/financial-engine`. Coverage: `npx jest --coverage` in this folder (the threshold is 95% of lines).

---

## 1. Conventions the accountant should review

| Topic | Convention chosen |
|---|---|
| Rounding | `RoundingConfig { mode, unit }`. Modes: `HALF_UP` (ties away from zero), `HALF_EVEN`, `HALF_DOWN`, `UP` (away from zero), `DOWN` (towards zero), `CEIL`, `FLOOR`. Unit is any positive step: `'0.01'`, `'0.05'`, `'1'`, `'10'`. Intermediate values are never rounded. Rounding happens only on the final reported amounts listed for each function. |
| Rounding residue | The **last** item always absorbs the residue: the last loan installment, the last FD payout, the last part in `allocateProportionally` (or the largest part, if configured). Loan principal therefore always sums **exactly** to the loan amount, and FD payouts always sum exactly to the total interest. |
| Day count | `ACT_365F` = actual days / 365, also in leap years. `ACT_360` = actual / 360. `ACT_ACT` = ISDA: days in each calendar year / that year's length. `30_360` = US bond basis: D1=31 becomes 30, and D2=31 becomes 30 only if D1 >= 30. |
| Day inclusion | Interest from `from` to `to` counts `to - from` days. The start day is included and the end day is not (the usual "deposit day counts, withdrawal day doesn't" rule). Savings periods are inclusive of both `fromDate` and `toDate`. |
| Month arithmetic | `addMonths` clamps to the month end (31 Jan + 1 month = 28/29 Feb). There is an optional "stick to month end" mode. `monthsBetween` counts **complete** months under the same clamping rule. |
| Compounding | Whole periods are counted in calendar months from the start date. Period k ends on `addMonths(start, k x monthsPerPeriod)`, always computed from the original start, so dates don't drift. |
| Broken (stub) period | `brokenPeriod: 'SIMPLE'` (the default): after the last whole compounding period, the remaining days earn **simple** interest on the compounded amount, under the day-count basis. `'FRACTIONAL_COMPOUND'`: the remainder is compounded with a fractional exponent (remaining months / months-per-period + remaining-days year fraction x periods-per-year). This reproduces the published Indian bank RD formula `sum 1000 x (1 + r/400)^(k/3)`. |
| Late fees (RD) | Computed per installment and **reported separately**. Payments are never used to pay late fees. A fee applies only when the delay is greater than the rule's `graceDays`. For unpaid installments, the fee shown is the amount accrued up to `asOfDate`. |
| DPD (loans) | Counted from the **due date** of the oldest installment that is fully or partly unpaid and due before `asOfDate`. Grace days affect **only** penal, not DPD. "Overdue" means unpaid with due date < `asOfDate`. |
| Penal (loans) | Charged only when an installment is still unpaid after due date + grace. A rate-based penal then accrues either from the due date (retrospectively) or from the end of grace (`accrueFrom`), until the installment is settled, on the unpaid principal or the unpaid installment. Penal is rounded on the **total**. |
| Payment allocation (loans) | Component-wise in the configured order (e.g. CHARGES -> PENAL -> INTEREST -> PRINCIPAL), across everything due on the payment date, oldest installment first within INTEREST and PRINCIPAL. Any excess is held as **advance** and applied to later installments automatically on their due dates. |
| TDS | No TDS if a 15G/15H exemption is on file or if the FY interest is **not greater than** the threshold. Otherwise: tax on the **whole** FY interest at the applicable rate (PAN or no-PAN rate), rounded, minus TDS already deducted, floored at 0. |
| Negative savings balances | Earn no interest (treated as 0). |

---

## 2. Module reference

### `money.ts`
- `D(value: DecimalInput): Decimal`: converts a value, rejecting JS numbers, NaN and Infinity (`MONEY.INVALID_DECIMAL`).
- `Dec`: the engine's private Decimal constructor. `ZERO`, `ONE`, `HUNDRED`.
- `RoundingConfig { mode: 'HALF_UP'|'HALF_EVEN'|'HALF_DOWN'|'UP'|'DOWN'|'CEIL'|'FLOOR'; unit: string }`
- `roundTo(value, cfg): Decimal`, `roundingUnit(cfg)`
- `sum(values)`, `maxD(a, b)`, `minD(a, b)`, `percentOf(amount, percent)`, `nonNegative(v, code, field)`, `positive(v, code, field)`
- `allocateProportionally(total, weights, rounding, residueTo = 'LAST' | 'LARGEST'): Decimal[]`: splits `total` in
  proportion to `weights`. The rounded parts sum exactly to `total`.

### `errors.ts`
- `class FinancialEngineError { code; details? }`, `fail(code, msg, details?)`, `check(cond, code, msg)`, `checkInt(n, min, code, field)`

### `dates.ts`
`parseIsoDate`, `formatIsoDate`, `isValidIsoDate`, `toEpochDay`, `fromEpochDay`, `addDays`, `addWeeks`,
`addMonths(date, n, { stickToMonthEnd? })`, `addYears`, `daysBetween(from, to)` (signed), `monthsBetween(from, to)`
(complete months), `isLeapYear`, `daysInMonth`, `daysInYear`, `startOfMonth`, `endOfMonth`, `isEndOfMonth`,
`compareDates`, `isBefore`, `isAfter`, `isSameOrBefore`, `isSameOrAfter`, `minDate`, `maxDate`, `weekday` (0 = Sunday).

### `calendar.ts`
- `BusinessCalendar { weeklyOffDays: number[]; holidays: string[]; extraWorkingDays?: string[] }`. Extra working
  days override both weekly offs and holidays. `ALL_DAYS_WORKING` is a calendar in which every day is a working day.
- `isWorkingDay(date, cal)`, `nextWorkingDay`, `previousWorkingDay` (both return the date itself if it is a working day)
- `adjustDate(date, 'NONE'|'NEXT'|'PREVIOUS'|'MODIFIED_FOLLOWING', cal)`. MODIFIED_FOLLOWING moves to the next working
  day, unless that falls in the next month, in which case it moves to the previous working day.
- `workingDaysBetween(from, to, cal)`: working days in `(from, to]`.

### `day-count.ts`
- `DayCountBasis = 'ACT_365F' | 'ACT_360' | 'ACT_ACT' | '30_360'`
- `dayCount(from, to, basis): number`, `yearFraction(from, to, basis): Decimal`

### `interest.ts`
- `CompoundingFrequency = 'MONTHLY'|'QUARTERLY'|'HALF_YEARLY'|'YEARLY'`. `monthsPerPeriod`, `periodsPerYear`
- `periodicRate(annualRatePercent, periodsPerYear)`: returns a **fraction** (12% / 12 = 0.01).
- `simpleInterest(P, rate%, from, to, basis)`, `simpleInterestForYears(P, rate%, years)`. Both are unrounded.
- `compoundAmount({ principal, annualRatePercent, from, to, frequency, basis, brokenPeriod? })` returns
  `{ amount, interest, wholePeriods, brokenPeriodStart }` (unrounded).

### `schedule-dates.ts` (shared by RD and loans)
`generateDueDates(startDate, count, rule: DueDateRule, calendar?)` returns `[{ scheduledDate, dueDate }]`.
- `{ frequency: 'DAILY', nonWorkingDayRule: 'SKIP'|'NEXT'|'PREVIOUS'|'NONE' }`. With SKIP, non-working days are not
  due dates. With NEXT or PREVIOUS, the installment moves, so several installments can share one date.
- `{ frequency: 'WEEKLY', collectionWeekdays: number[], holidayRule: 'SKIP'|'NONE'|'NEXT'|'PREVIOUS' }`. Every listed
  weekday is a due date, so `[1, 4]` means two installments a week (Monday and Thursday).
- `{ frequency: 'FORTNIGHTLY', holidayRule }`: start + 14k days.
- `{ frequency: 'MONTHLY', dueDayOfMonth: 1..31, monthEndRule: 'CLAMP'|'NEXT_MONTH_FIRST', holidayRule }`. The first
  due date is the first due day on or after the start date. When the month is too short, CLAMP uses the last day
  of the month and NEXT_MONTH_FIRST uses the 1st of the next month.

### RD (`rd/`)
- `generateRdSchedule({ startDate, installmentCount, installmentAmount, rule, calendar? })` returns `[{ installmentNo, dueDate, scheduledDate, amount }]`
- `deriveRdMaturityDate(input, { rule: 'LAST_DUE_DATE' | 'ONE_PERIOD_AFTER_LAST_DUE', holidayRule? })`.
  ONE_PERIOD_AFTER_LAST_DUE is the unadjusted date the next installment would have fallen due (monthly: same day
  next month).
- `LateFeeRule` options: `NONE`; `FLAT_PER_INSTALLMENT { amount }`; `PERCENT_OF_INSTALLMENT { percent }`;
  `PER_DAY { amountPerDay, countFrom: 'DUE_DATE'|'GRACE_END' }`;
  `PER_HUNDRED_PER_MONTH { amountPerHundred, countFrom, monthCounting: 'COMPLETED'|'STARTED' }`.
  All except NONE take `graceDays` and an optional `maxAmount` cap per installment.
- `computeLateFee(installmentAmount, dueDate, settledOrAsOfDate, rule, rounding)`
- `applyRdPayments(schedule, payments, asOfDate, policy)` with
  `policy { allowAdvance, maxAdvanceInstallments?, allowPartial, graceDays, lateFee, lateFeeRounding }`.
  Payments are applied in date order, oldest unpaid installment first, and payments after `asOfDate` are ignored.
  The result holds, per installment, `status` (`PAID|PARTIAL|DUE|OVERDUE|UPCOMING`), `paidAmount`, `balance`,
  `paidDate`, `paidInAdvance`, `isOverdue`, `delayDays` and `lateFee`. It also has `appliedPayments` (the actual
  deposits), `totalPaid`, `totalLateFee`, `advanceInstallmentCount`, `rejected[]` (with reasons
  `ADVANCE_NOT_ALLOWED|ADVANCE_LIMIT_EXCEEDED|PARTIAL_NOT_ALLOWED|SCHEDULE_COMPLETE`) and `excessAmount`.
  "Advance" means the installment's due date is after the payment date. `maxAdvanceInstallments` limits how many
  future installments may hold money at any one time.
- `assessRdDefault(application, asOfDate, { graceDays, missedThreshold, thresholdMode: 'TOTAL'|'CONSECUTIVE', countLatePaidAsMissed })`
  returns `{ missedCount, currentConsecutiveMissed, maxConsecutiveMissed, isDefault, missedInstallmentNos }`.
- `computeRdInterest(deposits, maturityDate, terms)` and `projectRdMaturity(schedule, maturityDate, terms)` with
  `terms { annualRatePercent, method: 'SIMPLE_RUNNING_BALANCE'|'COMPOUND_RUNNING_BALANCE', compoundingFrequency?, basis, brokenPeriod?, rounding }`.
  Each deposit earns interest from its own date to maturity. Only the **total** interest is rounded.
  - For the classic simple formula `P x n(n+1)/2 x r/1200`, use SIMPLE + `30_360`.
  - For the Indian bank quarterly formula, use COMPOUND + QUARTERLY + `FRACTIONAL_COMPOUND`.
  - Use `projectRdMaturity` with the schedule for the projected maturity, and `computeRdInterest` with
    `appliedPayments` for the actual maturity.
- `computeRdPrematureClosure({ openingDate, closureDate, deposits, terms, config, penaltyRounding })` with
  `config { lockInDays?, lockInMonths?, prematureRatePercent? | rateReductionPercent?, noInterestIfBeforeDays?, noInterestIfBeforeMonths?, penaltyPercent?, penaltyBase?: 'DEPOSITS'|'DEPOSITS_PLUS_INTEREST' }`.
  Returns `{ allowed, reasonCode?, applicableRatePercent, totalDeposits, interest, penalty, payable }`. If the
  lock-in is not complete, it returns `allowed: false` with `RD.LOCK_IN_NOT_COMPLETED`. If neither rate option is
  given, the contracted rate applies. A rate reduction never takes the rate below 0.

### FD (`fd/`)
- `fdMaturityDate(start, { months, days } | { maturityDate })`. Months are added first (with clamping), then days.
- `computeFd({ principal, annualRatePercent, startDate, tenure, interestType: 'CUMULATIVE'|'NON_CUMULATIVE', method?, compoundingFrequency?, brokenPeriod?, payoutFrequency?, payoutInterestMethod?, basis, rounding })`
  returns `{ maturityDate, principal, totalInterest, maturityAmount, payouts }`. For NON_CUMULATIVE, `maturityAmount`
  is the principal plus the final payout.
- `generateFdPayoutSchedule({ principal, annualRatePercent, startDate, maturityDate, payoutFrequency: 'MONTHLY'|'QUARTERLY'|'HALF_YEARLY'|'YEARLY'|'AT_MATURITY', payoutInterestMethod?: 'DAY_COUNT'|'PERIODIC', basis, rounding })`.
  - Payout dates are start + k periods, plus a final payout on the maturity date.
  - With `DAY_COUNT` (the default), each payout is P x r x yearFraction.
  - With `PERIODIC`, each whole period pays P x r / periods-per-year, and the broken final period uses the day count.
  - Total = round(sum of unrounded payouts). The last payout absorbs the rounding.
  - The "discounted monthly payout" some banks use is **not** built in. Pass the discounted rate if the society
    uses it.
- `computeFdPrematureClosure({ principal, startDate, closureDate, contractedRatePercent, method, compoundingFrequency?, brokenPeriod?, basis, rounding, rateForCompletedTenure, capAtContractedRate, penaltyPercent, minimumDaysForInterest?, interestAlreadyPaid })`.
  - `rateForCompletedTenure` is either `{ type: 'SLABS', slabs: [{ minDays, ratePercent }] }` (the slab with the
    highest qualifying `minDays` wins; no qualifying slab means 0%) or `{ type: 'LOOKUP', lookup({ days, months }) }`.
  - Applicable rate = max(0, (capAtContractedRate ? min(slab, contracted) : slab) - penaltyPercent).
  - Returns `{ completedDays, completedMonths, slabRatePercent, applicableRatePercent, interest, interestAlreadyPaid, excessInterestRecovery, netInterestPayable, payable }`.
- `computeTds({ interestThisFy, alreadyDeductedThisFy, thresholdAmount, ratePercent, noPanRatePercent, panAvailable, exemptionDeclared, rounding })`
  returns `{ tdsAmount, applicableRatePercent, thresholdExceeded, totalTaxForFy }`.
- `computeFdRenewal({ maturedPrincipal, interest, tds?, mode: 'PRINCIPAL_ONLY'|'PRINCIPAL_PLUS_INTEREST' })` returns `{ renewalPrincipal, payoutAmount }`.

### Savings (`savings/`)
- `dailyClosingBalances(opening, transactions, from, to)`. Transactions are signed: + for credit, - for debit.
  `opening` is the balance at the start of `from`. A transaction before `from` throws. Transactions after `to` are
  ignored.
- `computeSavingsInterest({ openingBalance, transactions, fromDate, toDate, annualRatePercent, method: 'DAILY_PRODUCT'|'MIN_BALANCE_MONTHLY', basis?, minBalanceFromDay?, rounding, minimumPostingAmount? })`.
  - DAILY_PRODUCT = sum over days of closing balance x rate x (1-day year fraction).
  - MIN_BALANCE_MONTHLY = for each month, the lowest closing balance from day `minBalanceFromDay` (clamped to the
    month length) to the month end, within the period, x rate / 12.
  - Returns `{ interest, interestToPost, belowPostingThreshold, product, months[] }`.
- `checkMinimumBalance({ ..., minimumBalance, mode: 'ANY_DAY'|'AVERAGE' })` returns
  `{ breached, lowestBalance, averageBalance, breachDates }`. `checkWithdrawal(balance, amount, minimum)` returns
  `{ allowed, balanceAfter, shortfall }`.

### Loans (`loans/`)
- `emi(principal, annualRatePercent, periods, periodsPerYear)` gives the unrounded reducing-balance EMI. At a 0%
  rate it is P / n.
- `generateLoanSchedule({ principal, annualRatePercent, installmentCount, method: 'FLAT'|'REDUCING_BALANCE_EMI'|'REDUCING_BALANCE_EQUAL_PRINCIPAL', disbursementDate, firstDueDate?, dueDateRule, calendar?, periodsPerYear, interestComputation: 'PERIODIC_RATE'|'ACTUAL_DAYS', basis?, rounding, emiRounding? })`
  returns `{ rows: [{ installmentNo, dueDate, opening, principal, interest, emi, closing }], installmentAmount, totalPrincipal, totalInterest, totalPayable }`.
  - `periodsPerYear` is configurable: 12 monthly, 52 weekly, 26 fortnightly, 365 daily, or the number of working
    days if the society uses that.
  - FLAT: interest = P x r x n / periodsPerYear (or the actual-days year fraction from disbursement to the last due
    date), spread equally across installments.
  - Interest is rounded per row with `rounding`. EMI is rounded with `emiRounding`, for example `{ mode: 'UP', unit: '1' }`.
  - The last row takes the whole remaining balance. If a rounded-up EMI clears the loan early, the schedule is shorter.
  - With ACTUAL_DAYS, the EMI is still derived from the periodic formula, and the last row absorbs the difference.
  - If the first due date isn't given, generation starts the day after disbursement.
- `standardEmi(loanInput)`: the rounded EMI.
- `applyPartPayment({ loan, schedule, paymentDate, amount, mode: 'REDUCE_TENURE'|'REDUCE_EMI' })` returns
  `{ rows, outstandingBefore, outstandingAfter, newInstallmentAmount, remainingInstallments }`.
  - Installments due on or before the payment date are taken as paid as scheduled.
  - With ACTUAL_DAYS, the first recomputed row's interest is split at the payment date. With PERIODIC_RATE, the
    payment is treated as made on the due date.
  - Reducing-balance methods only (FLAT throws `LOAN.PART_PAYMENT_UNSUPPORTED`).
- `allocateByOrder(amount, outstanding: { PENAL?, CHARGES?, INTEREST?, PRINCIPAL? }, order)` returns `{ allocation, remaining }`.
- `computeLoanOverdue({ schedule, payments, charges?, asOfDate, config: { graceDays, penal, allocationOrder, rounding } })`.
  - `penal` options: `{ type: 'NONE' }`;
    `{ type: 'RATE_ON_OVERDUE_PRINCIPAL'|'RATE_ON_OVERDUE_INSTALLMENT', ratePercentPa, basis, accrueFrom: 'DUE_DATE'|'GRACE_END' }`;
    `{ type: 'FLAT_PER_INSTALLMENT', amount }`.
  - Returns `{ asOfDate, dpd, overduePrincipal, overdueInterest, penalAccrued, penalPaid, penalDue, chargesTotal, chargesPaid, chargesDue, advanceBalance, totalPaid, installments[] }`.
  - Each entry in `installments[]` has the due, paid and unpaid principal and interest, a status
    (`PAID|PARTIALLY_PAID|UNPAID|NOT_DUE`), `settledDate`, `daysPastDue` and `penalAccrued`.
- `computeForeclosureQuote({ schedule, disbursementDate, foreclosureDate, annualRatePercent, basis, overdue, config: { chargePercentOfOutstanding?, chargeFlat?, taxPercentOnCharge?, rounding } })`.
  - `overdue` must be computed as of the foreclosure date.
  - Total = outstanding principal (not yet due + due and unpaid) + unpaid interest + interest accrued on the
    not-yet-due principal from the last due date (or disbursement) to the foreclosure date + penal due + charges
    due + foreclosure charge (percent of outstanding principal + flat) + tax on the charge - advance held.
- `classifyAsset(dpd, buckets: { code, minDpd }[])`: picks the bucket with the highest `minDpd` that is <= dpd.
  Throws `LOAN.NO_ASSET_BUCKET` if none qualifies.

### Commission (`commission/`)
- `computeCommission(collections: { amount, productCode?, transactionCount? }[], rule, rounding)` returns
  `{ commission, totalCollection, transactionCount, byProduct }`.
- `CommissionRule` options, each with optional `min` and `max`:
  - `FIXED_PER_TRANSACTION { amount }`
  - `PERCENT_OF_COLLECTION { ratePercent }`
  - `PRODUCT_WISE { rules: { [code]: rule }, defaultRule? }`
  - `SLAB { mode: 'FLAT'|'INCREMENTAL', slabs: [{ upTo?, ratePercent }] }`
- Slab upper bounds are inclusive and must be ascending. Only the last slab may be open-ended. FLAT applies one
  rate to the whole amount; INCREMENTAL works like tax brackets.
- `min` is applied only when the collection is > 0. `slabCommission(amount, slabs, mode)` is also exported.

---

## 3. Golden values (verified independently)

All of these are in `test/` with the arithmetic shown, and were cross-checked against closed-form formulas in
floating point.

| Case | Value |
|---|---|
| EMI 100000 @ 12% p.a., 12 monthly | 8884.88 (last installment 8884.85, total interest 6618.53) |
| Same loan, EMI rounded UP to the rupee | 8885 (last installment 8883.46) |
| FD 100000 @ 7%, quarterly compounding, 1 year | 107185.90 |
| RD 1000/month x 12 @ 7.5%, quarterly, fractional (bank formula) | 12495.69 |
| RD 1000/month x 12 @ 6% simple (30/360) | interest 390.00 = 1000 x 78 x 6 / 1200 |
| Flat 100000 @ 10% x 12 | EMI 9166.67, last 9166.63 |
| Part payment 20000 after 3rd EMI (100000 @ 12%) | REDUCE_EMI 6550.07 x 9; REDUCE_TENURE 7 more installments, last 4948.87 |
