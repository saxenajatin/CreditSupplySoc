import { BusinessCalendar } from '../calendar';
import { addDays, compareDates, parseIsoDate } from '../dates';
import { DayCountBasis, yearFraction } from '../day-count';
import { check, checkInt, fail } from '../errors';
import { D, Decimal, DecimalInput, HUNDRED, ONE, RoundingConfig, ZERO, maxD, minD, nonNegative, positive, roundTo, sum } from '../money';
import { DueDateRule, generateDueDates } from '../schedule-dates';

/**
 * Reducing-balance EMI (unrounded): P x r x (1+r)^n / ((1+r)^n - 1) with r = annualRatePercent / 100 / periodsPerYear.
 * With a 0% rate, EMI = P / n.
 */
export function emi(principal: DecimalInput, annualRatePercent: DecimalInput, periods: number, periodsPerYear: number): Decimal {
  const p = positive(principal, 'LOAN.INVALID_PRINCIPAL', 'principal');
  checkInt(periods, 1, 'LOAN.INVALID_TENURE', 'periods');
  checkInt(periodsPerYear, 1, 'LOAN.INVALID_PERIODS_PER_YEAR', 'periodsPerYear');
  const r = nonNegative(annualRatePercent, 'LOAN.INVALID_RATE', 'annualRatePercent').div(HUNDRED).div(periodsPerYear);
  if (r.isZero()) return p.div(periods);
  const f = ONE.plus(r).pow(periods);
  return p.mul(r).mul(f).div(f.minus(ONE));
}

export type LoanMethod = 'FLAT' | 'REDUCING_BALANCE_EMI' | 'REDUCING_BALANCE_EQUAL_PRINCIPAL';
export type LoanInterestComputation = 'PERIODIC_RATE' | 'ACTUAL_DAYS';

export interface LoanScheduleInput {
  principal: DecimalInput;
  annualRatePercent: DecimalInput;
  installmentCount: number;
  /**
   * FLAT: interest on the original principal for the whole tenure, spread equally.
   * REDUCING_BALANCE_EMI: equal installments (EMI), interest on the outstanding balance.
   * REDUCING_BALANCE_EQUAL_PRINCIPAL: equal principal parts + interest on the outstanding balance.
   */
  method: LoanMethod;
  disbursementDate: string;
  /** Due-date generation starts on/after this date. Default: disbursementDate + 1 day. */
  firstDueDate?: string;
  dueDateRule: DueDateRule;
  calendar?: BusinessCalendar;
  /** Periods per year used for the periodic rate and EMI formula, e.g. 12 monthly, 52 weekly, 26 fortnightly, 365 daily. */
  periodsPerYear: number;
  /** PERIODIC_RATE: balance x rate / periodsPerYear. ACTUAL_DAYS: balance x rate x yearFraction(previous due, due). */
  interestComputation: LoanInterestComputation;
  /** Required for ACTUAL_DAYS. */
  basis?: DayCountBasis;
  /** Rounding of interest and principal amounts. */
  rounding: RoundingConfig;
  /** Rounding of the EMI (e.g. UP to 1 rupee). Defaults to `rounding`. */
  emiRounding?: RoundingConfig;
}

export interface LoanScheduleRow {
  installmentNo: number;
  dueDate: string;
  opening: Decimal;
  principal: Decimal;
  interest: Decimal;
  /** principal + interest of this row. */
  emi: Decimal;
  closing: Decimal;
}

export interface LoanSchedule {
  rows: LoanScheduleRow[];
  /** Standard (rounded) installment amount; the last row may differ. For EQUAL_PRINCIPAL: first row's installment. */
  installmentAmount: Decimal;
  totalPrincipal: Decimal;
  totalInterest: Decimal;
  totalPayable: Decimal;
}

/** @internal validated, normalised loan terms */
export interface LoanTerms {
  principal: Decimal;
  rate: Decimal;
  ppy: number;
  computation: LoanInterestComputation;
  basis?: DayCountBasis;
  rounding: RoundingConfig;
  emiRounding: RoundingConfig;
}

/** @internal */
export function loanTerms(input: LoanScheduleInput): LoanTerms {
  checkInt(input.installmentCount, 1, 'LOAN.INVALID_TENURE', 'installmentCount');
  checkInt(input.periodsPerYear, 1, 'LOAN.INVALID_PERIODS_PER_YEAR', 'periodsPerYear');
  check(
    input.interestComputation === 'PERIODIC_RATE' || input.interestComputation === 'ACTUAL_DAYS',
    'LOAN.INVALID_INTEREST_COMPUTATION',
    'unknown interestComputation',
  );
  check(input.interestComputation !== 'ACTUAL_DAYS' || input.basis !== undefined, 'LOAN.BASIS_REQUIRED', 'basis required for ACTUAL_DAYS');
  return {
    principal: positive(input.principal, 'LOAN.INVALID_PRINCIPAL', 'principal'),
    rate: nonNegative(input.annualRatePercent, 'LOAN.INVALID_RATE', 'annualRatePercent'),
    ppy: input.periodsPerYear,
    computation: input.interestComputation,
    basis: input.basis,
    rounding: input.rounding,
    emiRounding: input.emiRounding ?? input.rounding,
  };
}

/** @internal unrounded interest on `balance` for the period (from, to]. */
export function periodInterest(balance: Decimal, from: string, to: string, t: LoanTerms): Decimal {
  if (t.computation === 'PERIODIC_RATE') return balance.mul(t.rate).div(HUNDRED).div(t.ppy);
  return balance.mul(t.rate).div(HUNDRED).mul(yearFraction(from, to, t.basis as DayCountBasis));
}

/** @internal */
export interface AmortizeArgs {
  opening: Decimal;
  previousDate: string;
  dueDates: string[];
  startNo: number;
  terms: LoanTerms;
  fixedEmi?: Decimal;
  fixedPrincipal?: Decimal;
  /** Overrides the (rounded) interest of the first row. */
  firstInterest?: Decimal;
}

/**
 * @internal Amortizes a balance over due dates with either a fixed EMI or a fixed principal per row.
 * The last row (or the row where the balance would go to/below zero) takes the whole remaining balance, so the
 * principal column always sums exactly to `opening`. The schedule stops as soon as the balance reaches zero.
 */
export function amortize(a: AmortizeArgs): LoanScheduleRow[] {
  const rows: LoanScheduleRow[] = [];
  let bal = a.opening;
  let prev = a.previousDate;
  for (let k = 0; k < a.dueDates.length && bal.gt(0); k++) {
    const due = a.dueDates[k];
    const interest =
      k === 0 && a.firstInterest !== undefined ? a.firstInterest : roundTo(periodInterest(bal, prev, due, a.terms), a.terms.rounding);
    let principal: Decimal;
    if (a.fixedEmi !== undefined) principal = maxD(a.fixedEmi.minus(interest), ZERO);
    else principal = a.fixedPrincipal as Decimal;
    if (k === a.dueDates.length - 1 || principal.gte(bal)) principal = bal;
    rows.push({
      installmentNo: a.startNo + k,
      dueDate: due,
      opening: bal,
      principal,
      interest,
      emi: principal.plus(interest),
      closing: bal.minus(principal),
    });
    bal = bal.minus(principal);
    prev = due;
  }
  return rows;
}

/** @internal due dates for a loan */
export function loanDueDates(input: LoanScheduleInput): string[] {
  parseIsoDate(input.disbursementDate);
  const start = input.firstDueDate ?? addDays(input.disbursementDate, 1);
  check(compareDates(start, input.disbursementDate) > 0, 'LOAN.INVALID_FIRST_DUE_DATE', 'first due date must be after disbursement');
  return generateDueDates(start, input.installmentCount, input.dueDateRule, input.calendar).map((d) => d.dueDate);
}

/** Standard (rounded) EMI for the loan terms. */
export function standardEmi(input: LoanScheduleInput): Decimal {
  const t = loanTerms(input);
  return roundTo(emi(t.principal, t.rate, input.installmentCount, t.ppy), t.emiRounding);
}

/**
 * Generates a loan repayment schedule. Principal column always sums EXACTLY to the loan amount: rounding residue
 * (from EMI rounding and per-row interest rounding) is absorbed by the last installment. If a rounded-up EMI
 * repays the loan early, the schedule ends early (fewer rows).
 */
export function generateLoanSchedule(input: LoanScheduleInput): LoanSchedule {
  const t = loanTerms(input);
  const dueDates = loanDueDates(input);
  const n = input.installmentCount;
  let rows: LoanScheduleRow[];
  let installmentAmount: Decimal;
  switch (input.method) {
    case 'FLAT': {
      const years =
        t.computation === 'PERIODIC_RATE'
          ? D(String(n)).div(t.ppy)
          : yearFraction(input.disbursementDate, dueDates[n - 1], t.basis as DayCountBasis);
      const totalInterest = roundTo(t.principal.mul(t.rate).div(HUNDRED).mul(years), t.rounding);
      installmentAmount = roundTo(t.principal.plus(totalInterest).div(n), t.emiRounding);
      const perInterest = roundTo(totalInterest.div(n), t.rounding);
      rows = [];
      let bal = t.principal;
      let interestSoFar = ZERO;
      for (let k = 0; k < n; k++) {
        const last = k === n - 1;
        const interest = last ? totalInterest.minus(interestSoFar) : minD(perInterest, totalInterest.minus(interestSoFar));
        const principal = last ? bal : minD(maxD(installmentAmount.minus(interest), ZERO), bal);
        rows.push({
          installmentNo: k + 1,
          dueDate: dueDates[k],
          opening: bal,
          principal,
          interest,
          emi: principal.plus(interest),
          closing: bal.minus(principal),
        });
        bal = bal.minus(principal);
        interestSoFar = interestSoFar.plus(interest);
      }
      break;
    }
    case 'REDUCING_BALANCE_EMI':
      installmentAmount = roundTo(emi(t.principal, t.rate, n, t.ppy), t.emiRounding);
      rows = amortize({ opening: t.principal, previousDate: input.disbursementDate, dueDates, startNo: 1, terms: t, fixedEmi: installmentAmount });
      break;
    case 'REDUCING_BALANCE_EQUAL_PRINCIPAL':
      rows = amortize({
        opening: t.principal,
        previousDate: input.disbursementDate,
        dueDates,
        startNo: 1,
        terms: t,
        fixedPrincipal: roundTo(t.principal.div(n), t.rounding),
      });
      installmentAmount = rows[0].emi;
      break;
    default:
      return fail('LOAN.INVALID_METHOD', 'unknown method', { method: input.method });
  }
  const totalPrincipal = sum(rows.map((r) => r.principal));
  const totalInterest = sum(rows.map((r) => r.interest));
  return { rows, installmentAmount, totalPrincipal, totalInterest, totalPayable: totalPrincipal.plus(totalInterest) };
}

export interface PartPaymentInput {
  /** The loan's original schedule input. */
  loan: LoanScheduleInput;
  /** Current schedule rows (original or after earlier part payments). */
  schedule: readonly LoanScheduleRow[];
  /** Installments with dueDate <= paymentDate are treated as already paid as scheduled. */
  paymentDate: string;
  amount: DecimalInput;
  /** REDUCE_TENURE keeps the installment (EMI / principal part) and shortens the schedule; REDUCE_EMI keeps the remaining count. */
  mode: 'REDUCE_TENURE' | 'REDUCE_EMI';
}

export interface PartPaymentResult {
  rows: LoanScheduleRow[];
  outstandingBefore: Decimal;
  outstandingAfter: Decimal;
  /** Standard installment of the recomputed part. */
  newInstallmentAmount: Decimal;
  remainingInstallments: number;
}

/**
 * Part (pre-)payment on a reducing-balance loan. The remaining installments keep their due dates.
 * With ACTUAL_DAYS interest the first recomputed row's interest is split: old balance from the previous due date to
 * the payment date + new balance from the payment date to the next due date. With PERIODIC_RATE the full first
 * period's interest is charged on the reduced balance (payment assumed made on a due date).
 */
export function applyPartPayment(input: PartPaymentInput): PartPaymentResult {
  const t = loanTerms(input.loan);
  check(input.loan.method !== 'FLAT', 'LOAN.PART_PAYMENT_UNSUPPORTED', 'part payment is supported on reducing-balance loans only');
  check(input.mode === 'REDUCE_TENURE' || input.mode === 'REDUCE_EMI', 'LOAN.INVALID_PART_PAYMENT_MODE', 'unknown mode');
  const amount = positive(input.amount, 'LOAN.INVALID_AMOUNT', 'amount');
  parseIsoDate(input.paymentDate);
  check(compareDates(input.paymentDate, input.loan.disbursementDate) >= 0, 'LOAN.INVALID_PAYMENT_DATE', 'payment before disbursement');
  const kept = input.schedule.filter((r) => compareDates(r.dueDate, input.paymentDate) <= 0);
  const remaining = input.schedule.slice(kept.length);
  check(remaining.length > 0, 'LOAN.NO_REMAINING_INSTALLMENTS', 'no installments after payment date');
  const last = kept[kept.length - 1];
  const outstanding = last ? last.closing : remaining[0].opening;
  check(amount.lt(outstanding), 'LOAN.PART_PAYMENT_EXCEEDS_OUTSTANDING', 'use foreclosure to repay the whole outstanding');
  const newBal = outstanding.minus(amount);
  const prevDate = last ? last.dueDate : input.loan.disbursementDate;
  const dueDates = remaining.map((r) => r.dueDate);
  let firstInterest: Decimal | undefined;
  if (t.computation === 'ACTUAL_DAYS') {
    firstInterest = roundTo(
      periodInterest(outstanding, prevDate, input.paymentDate, t).plus(periodInterest(newBal, input.paymentDate, dueDates[0], t)),
      t.rounding,
    );
  }
  const base = { opening: newBal, previousDate: prevDate, dueDates, startNo: remaining[0].installmentNo, terms: t, firstInterest };
  let rows: LoanScheduleRow[];
  let newInstallmentAmount: Decimal;
  if (input.loan.method === 'REDUCING_BALANCE_EMI') {
    newInstallmentAmount =
      input.mode === 'REDUCE_EMI' ? roundTo(emi(newBal, t.rate, dueDates.length, t.ppy), t.emiRounding) : standardEmi(input.loan);
    rows = amortize({ ...base, fixedEmi: newInstallmentAmount });
  } else {
    const fixedPrincipal =
      input.mode === 'REDUCE_EMI'
        ? roundTo(newBal.div(dueDates.length), t.rounding)
        : roundTo(t.principal.div(input.loan.installmentCount), t.rounding);
    rows = amortize({ ...base, fixedPrincipal });
    newInstallmentAmount = rows[0].emi;
  }
  return {
    rows: [...kept, ...rows],
    outstandingBefore: outstanding,
    outstandingAfter: newBal,
    newInstallmentAmount,
    remainingInstallments: rows.length,
  };
}
