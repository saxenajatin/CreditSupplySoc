import {
  addMonths,
  computeFd,
  computeFdPrematureClosure,
  D,
  daysBetween,
  fdMaturityDate,
  roundTo,
  simpleInterest,
  type Decimal,
  type FdPrematureClosureResult,
  type RoundingConfig,
} from '@cssl/financial-engine';
import type { FdTerms } from '@cssl/shared-validation';

/**
 * Pure translation of validated FD scheme terms (fdTermsSchema) into financial-engine inputs. No I/O.
 */

export type InterestType = 'CUMULATIVE' | 'NON_CUMULATIVE';
export type PayoutFrequency = 'MONTHLY' | 'QUARTERLY' | 'HALF_YEARLY' | 'YEARLY' | 'AT_MATURITY';

export const rounding = (t: FdTerms): RoundingConfig => ({ mode: t.roundingMode, unit: t.roundingUnit });

/** True when someone born on `birthDate` is at least `age` years old on `onDate`. */
export function isAtLeastAge(birthDate: string, age: number, onDate: string): boolean {
  return addMonths(birthDate, age * 12) <= onDate;
}

/** Card rate for a tenure of `days`: the slab with the highest minDays not above it, or null when none applies. */
export function slabRate(t: FdTerms, days: number): Decimal | null {
  let best: { minDays: number; ratePercent: string } | null = null;
  for (const s of t.rateSlabs) if (s.minDays <= days && (!best || s.minDays > best.minDays)) best = s;
  return best ? D(best.ratePercent) : null;
}

/** Extra points for a senior citizen (0 when the scheme has none or the depositor does not qualify). */
export function seniorExtra(t: FdTerms, birthDate: string, onDate: string): Decimal {
  return t.seniorCitizenExtraRate !== null && isAtLeastAge(birthDate, t.seniorCitizenAge, onDate) ? D(t.seniorCitizenExtraRate) : D('0');
}

export interface FdDeposit {
  openingDate: string;
  principal: string;
  tenureMonths: number;
  tenureDays: number;
  interestType: InterestType;
  payoutFrequency: PayoutFrequency | null;
}

export interface FdPlan {
  maturityDate: string;
  tenureDaysTotal: number;
  ratePercent: string;
  totalInterest: string;
  maturityAmount: string;
  payouts: { payoutNo: number; date: string; interest: string }[];
}

/** Engine computation for a deposit at a known contracted rate. */
export function computePlan(t: FdTerms, d: FdDeposit, ratePercent: string): FdPlan {
  const r = computeFd({
    principal: d.principal,
    annualRatePercent: ratePercent,
    startDate: d.openingDate,
    tenure: { months: d.tenureMonths, days: d.tenureDays },
    interestType: d.interestType,
    method: t.cumulativeMethod,
    compoundingFrequency: t.compoundingFrequency,
    brokenPeriod: t.brokenPeriod,
    ...(d.interestType === 'NON_CUMULATIVE' && d.payoutFrequency ? { payoutFrequency: d.payoutFrequency } : {}),
    payoutInterestMethod: t.payoutInterestMethod,
    basis: t.dayCountBasis,
    rounding: rounding(t),
  });
  return {
    maturityDate: r.maturityDate,
    tenureDaysTotal: daysBetween(d.openingDate, r.maturityDate),
    ratePercent,
    totalInterest: r.totalInterest.toFixed(2),
    maturityAmount: r.maturityAmount.toFixed(2),
    payouts: r.payouts.map((p, i) => ({ payoutNo: i + 1, date: p.date, interest: p.interest.toFixed(2) })),
  };
}

/** Tenure in days for months + days from the opening date. */
export function tenureDays(d: Pick<FdDeposit, 'openingDate' | 'tenureMonths' | 'tenureDays'>): number {
  return daysBetween(d.openingDate, fdMaturityDate(d.openingDate, { months: d.tenureMonths, days: d.tenureDays }));
}

/**
 * Interest earned but not yet posted, from `from` to `asOf` (never past maturity). Cumulative deposits accrue
 * from the deposit date with the scheme method; non-cumulative ones accrue simple interest since the last posted payout.
 */
export function accruedInterest(
  t: FdTerms,
  a: { interestType: InterestType; principal: string; ratePercent: string; openingDate: string; maturityDate: string },
  from: string,
  asOf: string,
): string {
  const to = asOf < a.maturityDate ? asOf : a.maturityDate;
  if (to <= from) return '0.00';
  if (a.interestType === 'CUMULATIVE') {
    // `from` is the deposit date for a cumulative deposit (interest is posted only at closure).
    const r = computeFd({
      principal: a.principal, annualRatePercent: a.ratePercent, startDate: a.openingDate, tenure: { maturityDate: to },
      interestType: 'CUMULATIVE', method: t.cumulativeMethod, compoundingFrequency: t.compoundingFrequency, brokenPeriod: t.brokenPeriod,
      basis: t.dayCountBasis, rounding: rounding(t),
    });
    return r.totalInterest.toFixed(2);
  }
  return roundTo(simpleInterest(a.principal, a.ratePercent, from, to, t.dayCountBasis), rounding(t)).toFixed(2);
}

/**
 * Early closure: the card rate for the completed tenure (or the contracted rate), capped and less the penalty,
 * recomputed from the deposit date; interest already posted is netted (or recovered when it was more).
 */
export function prematureClosure(
  t: FdTerms,
  a: { interestType: InterestType; principal: string; ratePercent: string; openingDate: string; seniorExtra: Decimal },
  closureDate: string,
  interestAlreadyPosted: string,
): FdPrematureClosureResult {
  return computeFdPrematureClosure({
    principal: a.principal,
    startDate: a.openingDate,
    closureDate,
    contractedRatePercent: a.ratePercent,
    // A non-cumulative deposit never compounded: its early-closure interest is simple.
    method: a.interestType === 'CUMULATIVE' ? t.cumulativeMethod : 'SIMPLE',
    compoundingFrequency: t.compoundingFrequency,
    brokenPeriod: t.brokenPeriod,
    basis: t.dayCountBasis,
    rounding: rounding(t),
    rateForCompletedTenure:
      t.prematureRateBasis === 'CONTRACTED'
        ? { type: 'LOOKUP', lookup: () => a.ratePercent }
        : { type: 'LOOKUP', lookup: ({ days }) => (slabRate(t, days) ?? D('0')).plus(a.seniorExtra) },
    capAtContractedRate: t.capAtContractedRate,
    penaltyPercent: t.prematurePenaltyRate,
    minimumDaysForInterest: t.minimumDaysForInterest,
    interestAlreadyPaid: interestAlreadyPosted,
  });
}
