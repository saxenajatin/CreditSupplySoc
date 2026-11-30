import { addDays, addMonths, compareDates, daysBetween, monthsBetween } from '../dates';
import { checkInt, fail } from '../errors';
import { D, Decimal, DecimalInput, HUNDRED, RoundingConfig, ZERO, minD, nonNegative, percentOf, roundTo } from '../money';

interface LateFeeBase {
  /** Days after the due date during which no late fee is charged. */
  graceDays: number;
  /** Optional cap per installment. */
  maxAmount?: DecimalInput;
}

/**
 * Late-fee rules (all per installment):
 * - NONE
 * - FLAT_PER_INSTALLMENT: fixed `amount` once the grace period is exceeded.
 * - PERCENT_OF_INSTALLMENT: `percent` % of the installment amount.
 * - PER_DAY: `amountPerDay` x delay days, counted from the due date or from the end of grace (`countFrom`).
 * - PER_HUNDRED_PER_MONTH: `amountPerHundred` per Rs 100 of installment per month of delay; months counted
 *   COMPLETED (whole months) or STARTED (any part month counts as one), from `countFrom`.
 */
export type LateFeeRule =
  | { type: 'NONE' }
  | (LateFeeBase & { type: 'FLAT_PER_INSTALLMENT'; amount: DecimalInput })
  | (LateFeeBase & { type: 'PERCENT_OF_INSTALLMENT'; percent: DecimalInput })
  | (LateFeeBase & { type: 'PER_DAY'; amountPerDay: DecimalInput; countFrom: 'DUE_DATE' | 'GRACE_END' })
  | (LateFeeBase & {
      type: 'PER_HUNDRED_PER_MONTH';
      amountPerHundred: DecimalInput;
      countFrom: 'DUE_DATE' | 'GRACE_END';
      monthCounting: 'COMPLETED' | 'STARTED';
    });

/**
 * Late fee for one installment that was (or still is) unpaid after `dueDate` until `settledOrAsOfDate`.
 * Returns 0 when the delay is within grace. Result is rounded per `rounding` after applying the cap.
 */
export function computeLateFee(
  installmentAmount: DecimalInput,
  dueDate: string,
  settledOrAsOfDate: string,
  rule: LateFeeRule,
  rounding: RoundingConfig,
): Decimal {
  if (rule.type === 'NONE') return ZERO;
  checkInt(rule.graceDays, 0, 'RD.INVALID_LATE_FEE', 'graceDays');
  const amount = D(installmentAmount);
  const delay = daysBetween(dueDate, settledOrAsOfDate);
  if (delay <= rule.graceDays) return ZERO;
  let fee: Decimal;
  switch (rule.type) {
    case 'FLAT_PER_INSTALLMENT':
      fee = nonNegative(rule.amount, 'RD.INVALID_LATE_FEE', 'amount');
      break;
    case 'PERCENT_OF_INSTALLMENT':
      fee = percentOf(amount, nonNegative(rule.percent, 'RD.INVALID_LATE_FEE', 'percent'));
      break;
    case 'PER_DAY': {
      const days = rule.countFrom === 'DUE_DATE' ? delay : delay - rule.graceDays;
      fee = nonNegative(rule.amountPerDay, 'RD.INVALID_LATE_FEE', 'amountPerDay').mul(days);
      break;
    }
    case 'PER_HUNDRED_PER_MONTH': {
      const start = rule.countFrom === 'DUE_DATE' ? dueDate : addDays(dueDate, rule.graceDays);
      let months = monthsBetween(start, settledOrAsOfDate);
      if (rule.monthCounting === 'STARTED' && compareDates(addMonths(start, months), settledOrAsOfDate) < 0) months += 1;
      fee = nonNegative(rule.amountPerHundred, 'RD.INVALID_LATE_FEE', 'amountPerHundred')
        .mul(amount)
        .div(HUNDRED)
        .mul(months);
      break;
    }
    default:
      return fail('RD.INVALID_LATE_FEE', 'unknown late fee type', { rule });
  }
  if (rule.maxAmount !== undefined) fee = minD(fee, nonNegative(rule.maxAmount, 'RD.INVALID_LATE_FEE', 'maxAmount'));
  return roundTo(fee, rounding);
}
