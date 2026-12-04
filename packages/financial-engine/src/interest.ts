import { addMonths, monthsBetween } from './dates';
import { DayCountBasis, yearFraction } from './day-count';
import { check, checkInt, fail } from './errors';
import { D, Decimal, DecimalInput, HUNDRED, ONE, nonNegative } from './money';

export type CompoundingFrequency = 'MONTHLY' | 'QUARTERLY' | 'HALF_YEARLY' | 'YEARLY';

/**
 * Broken (stub) period treatment after the last whole compounding period:
 * - SIMPLE: remaining time earns simple interest on the compounded amount, using the day-count basis.
 * - FRACTIONAL_COMPOUND: remaining time is compounded with a fractional exponent:
 *   (remaining whole months / months-per-period) + (remaining-days year fraction x periods-per-year).
 *   This reproduces the published Indian bank RD formula (1 + r/400)^(months/3).
 */
export type BrokenPeriodMethod = 'SIMPLE' | 'FRACTIONAL_COMPOUND';

const MONTHS: Record<CompoundingFrequency, number> = { MONTHLY: 1, QUARTERLY: 3, HALF_YEARLY: 6, YEARLY: 12 };

export function monthsPerPeriod(frequency: CompoundingFrequency): number {
  const m = MONTHS[frequency];
  if (m === undefined) return fail('INTEREST.INVALID_FREQUENCY', 'unknown frequency', { frequency });
  return m;
}

export function periodsPerYear(frequency: CompoundingFrequency): number {
  return 12 / monthsPerPeriod(frequency);
}

/** Periodic rate as a FRACTION: annualRatePercent / 100 / periodsPerYear. */
export function periodicRate(annualRatePercent: DecimalInput, periodsPerYearCount: number): Decimal {
  checkInt(periodsPerYearCount, 1, 'INTEREST.INVALID_PERIODS', 'periodsPerYear');
  return nonNegative(annualRatePercent, 'INTEREST.INVALID_RATE', 'annualRatePercent').div(HUNDRED).div(periodsPerYearCount);
}

/** Simple interest P x r/100 x years (unrounded). */
export function simpleInterestForYears(
  principal: DecimalInput,
  annualRatePercent: DecimalInput,
  years: DecimalInput,
): Decimal {
  const r = nonNegative(annualRatePercent, 'INTEREST.INVALID_RATE', 'annualRatePercent');
  return D(principal).mul(r).div(HUNDRED).mul(D(years));
}

/** Simple interest from `from` to `to` under the day-count basis (unrounded). */
export function simpleInterest(
  principal: DecimalInput,
  annualRatePercent: DecimalInput,
  from: string,
  to: string,
  basis: DayCountBasis,
): Decimal {
  return simpleInterestForYears(principal, annualRatePercent, yearFraction(from, to, basis));
}

export interface CompoundInput {
  principal: DecimalInput;
  annualRatePercent: DecimalInput;
  from: string;
  to: string;
  frequency: CompoundingFrequency;
  basis: DayCountBasis;
  /** Default 'SIMPLE'. */
  brokenPeriod?: BrokenPeriodMethod;
}

export interface CompoundResult {
  /** Unrounded accumulated amount. */
  amount: Decimal;
  /** Unrounded interest (amount - principal). */
  interest: Decimal;
  /** Number of whole compounding periods (counted from `from` in calendar months). */
  wholePeriods: number;
  /** Date the broken period starts (= `to` when there is none). */
  brokenPeriodStart: string;
}

/**
 * Compound amount from `from` to `to`. Whole periods are counted in calendar months from `from`
 * (period k ends on addMonths(from, k x monthsPerPeriod)); the remaining stub is handled per `brokenPeriod`.
 */
export function compoundAmount(input: CompoundInput): CompoundResult {
  const p = D(input.principal);
  const ppy = periodsPerYear(input.frequency);
  const mpp = monthsPerPeriod(input.frequency);
  const i = periodicRate(input.annualRatePercent, ppy);
  const months = monthsBetween(input.from, input.to);
  check(months >= 0 && input.from <= input.to, 'INTEREST.INVALID_RANGE', 'from must be <= to', {
    from: input.from,
    to: input.to,
  });
  const whole = Math.floor(months / mpp);
  const boundary = addMonths(input.from, whole * mpp);
  let amount = p.mul(ONE.plus(i).pow(whole));
  const method = input.brokenPeriod ?? 'SIMPLE';
  if (method === 'SIMPLE') {
    amount = amount.mul(ONE.plus(i.mul(ppy).mul(yearFraction(boundary, input.to, input.basis))));
  } else if (method === 'FRACTIONAL_COMPOUND') {
    const remMonths = monthsBetween(boundary, input.to);
    const afterMonths = addMonths(boundary, remMonths);
    const exponent = D(String(remMonths))
      .div(mpp)
      .plus(yearFraction(afterMonths, input.to, input.basis).mul(ppy));
    amount = amount.mul(ONE.plus(i).pow(exponent));
  } else {
    fail('INTEREST.INVALID_BROKEN_PERIOD', 'unknown broken period method', { method });
  }
  return { amount, interest: amount.minus(p), wholePeriods: whole, brokenPeriodStart: boundary };
}
