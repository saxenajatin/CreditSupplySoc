import { compareDates } from '../dates';
import { DayCountBasis, yearFraction } from '../day-count';
import { check } from '../errors';
import { Decimal, DecimalInput, HUNDRED, RoundingConfig, ZERO, nonNegative, percentOf, roundTo, sum } from '../money';
import { LoanOverdueResult } from './overdue';
import { LoanScheduleRow } from './schedule';

export interface ForeclosureConfig {
  /** Foreclosure charge as % of outstanding principal (optional). */
  chargePercentOfOutstanding?: DecimalInput;
  /** Flat foreclosure charge (optional). Added to the percentage charge. */
  chargeFlat?: DecimalInput;
  /** Tax (e.g. GST) % on the foreclosure charge (optional). */
  taxPercentOnCharge?: DecimalInput;
  rounding: RoundingConfig;
}

export interface ForeclosureInput {
  schedule: readonly LoanScheduleRow[];
  disbursementDate: string;
  foreclosureDate: string;
  annualRatePercent: DecimalInput;
  /** Day-count basis for interest accrued since the last due date. */
  basis: DayCountBasis;
  /** Overdue position computed with computeLoanOverdue as of the foreclosure date. */
  overdue: LoanOverdueResult;
  config: ForeclosureConfig;
}

export interface ForeclosureQuote {
  /** Principal of installments not yet due. */
  futurePrincipal: Decimal;
  /** Unpaid principal of installments due on or before the foreclosure date. */
  duePrincipal: Decimal;
  outstandingPrincipal: Decimal;
  /** Unpaid interest of installments due on or before the foreclosure date. */
  dueInterest: Decimal;
  /** Interest on futurePrincipal from the last due date (or disbursement) to the foreclosure date. */
  accruedInterest: Decimal;
  penalDue: Decimal;
  chargesDue: Decimal;
  foreclosureCharge: Decimal;
  taxOnCharge: Decimal;
  /** Advance/excess already held, deducted from the total. */
  advanceAdjusted: Decimal;
  totalPayable: Decimal;
}

/** Foreclosure (full pre-closure) quote. */
export function computeForeclosureQuote(input: ForeclosureInput): ForeclosureQuote {
  const F = input.foreclosureDate;
  check(input.overdue.asOfDate === F, 'LOAN.FORECLOSURE_OVERDUE_DATE_MISMATCH', 'overdue must be computed as of the foreclosure date');
  check(compareDates(F, input.disbursementDate) >= 0, 'LOAN.INVALID_FORECLOSURE_DATE', 'foreclosure before disbursement');
  const rate = nonNegative(input.annualRatePercent, 'LOAN.INVALID_RATE', 'annualRatePercent');
  const future = input.schedule.filter((r) => compareDates(r.dueDate, F) > 0);
  const past = input.overdue.installments.filter((i) => compareDates(i.dueDate, F) <= 0);
  const futurePrincipal = sum(future.map((r) => r.principal));
  const duePrincipal = sum(past.map((i) => i.principalUnpaid));
  const dueInterest = sum(past.map((i) => i.interestUnpaid));
  const pastRows = input.schedule.filter((r) => compareDates(r.dueDate, F) <= 0);
  const lastDue = pastRows.length ? pastRows[pastRows.length - 1].dueDate : input.disbursementDate;
  const { rounding } = input.config;
  const accruedInterest = roundTo(futurePrincipal.mul(rate).div(HUNDRED).mul(yearFraction(lastDue, F, input.basis)), rounding);
  const outstandingPrincipal = futurePrincipal.plus(duePrincipal);
  const pct = input.config.chargePercentOfOutstanding;
  const flat = input.config.chargeFlat;
  const foreclosureCharge = roundTo(
    (pct === undefined ? ZERO : percentOf(outstandingPrincipal, nonNegative(pct, 'LOAN.INVALID_FORECLOSURE_CONFIG', 'chargePercentOfOutstanding'))).plus(
      flat === undefined ? ZERO : nonNegative(flat, 'LOAN.INVALID_FORECLOSURE_CONFIG', 'chargeFlat'),
    ),
    rounding,
  );
  const tax = input.config.taxPercentOnCharge;
  const taxOnCharge =
    tax === undefined ? ZERO : roundTo(percentOf(foreclosureCharge, nonNegative(tax, 'LOAN.INVALID_FORECLOSURE_CONFIG', 'taxPercentOnCharge')), rounding);
  const totalPayable = outstandingPrincipal
    .plus(dueInterest)
    .plus(accruedInterest)
    .plus(input.overdue.penalDue)
    .plus(input.overdue.chargesDue)
    .plus(foreclosureCharge)
    .plus(taxOnCharge)
    .minus(input.overdue.advanceBalance);
  return {
    futurePrincipal,
    duePrincipal,
    outstandingPrincipal,
    dueInterest,
    accruedInterest,
    penalDue: input.overdue.penalDue,
    chargesDue: input.overdue.chargesDue,
    foreclosureCharge,
    taxOnCharge,
    advanceAdjusted: input.overdue.advanceBalance,
    totalPayable,
  };
}
