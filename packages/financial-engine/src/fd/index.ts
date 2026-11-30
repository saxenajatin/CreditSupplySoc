import { addDays, addMonths, compareDates, daysBetween, monthsBetween, parseIsoDate } from '../dates';
import { DayCountBasis } from '../day-count';
import { check, checkInt, fail } from '../errors';
import {
  BrokenPeriodMethod,
  CompoundingFrequency,
  compoundAmount,
  monthsPerPeriod,
  periodsPerYear,
  simpleInterest,
} from '../interest';
import {
  Decimal,
  DecimalInput,
  HUNDRED,
  RoundingConfig,
  ZERO,
  maxD,
  minD,
  nonNegative,
  percentOf,
  positive,
  roundTo,
  sum,
} from '../money';

/** Tenure as months + days (maturity = addMonths(start, months) + days) or an explicit maturity date. */
export type FdTenure = { months: number; days: number } | { maturityDate: string };

export function fdMaturityDate(startDate: string, tenure: FdTenure): string {
  parseIsoDate(startDate);
  let maturity: string;
  if ('maturityDate' in tenure) {
    maturity = tenure.maturityDate;
  } else {
    checkInt(tenure.months, 0, 'FD.INVALID_TENURE', 'months');
    checkInt(tenure.days, 0, 'FD.INVALID_TENURE', 'days');
    maturity = addDays(addMonths(startDate, tenure.months), tenure.days);
  }
  check(compareDates(maturity, startDate) > 0, 'FD.INVALID_TENURE', 'maturity must be after start', { maturity });
  return maturity;
}

export type FdInterestMethod = 'SIMPLE' | 'COMPOUND';
export type FdPayoutFrequency = 'MONTHLY' | 'QUARTERLY' | 'HALF_YEARLY' | 'YEARLY' | 'AT_MATURITY';

export interface FdPayout {
  date: string;
  interest: Decimal;
}

export interface FdPayoutScheduleInput {
  principal: DecimalInput;
  annualRatePercent: DecimalInput;
  startDate: string;
  maturityDate: string;
  payoutFrequency: FdPayoutFrequency;
  /**
   * DAY_COUNT: each payout = P x r x yearFraction(previous, this) under `basis`.
   * PERIODIC: each whole period = P x r / periodsPerYear; a final broken period uses the day-count basis.
   * Default DAY_COUNT.
   */
  payoutInterestMethod?: 'DAY_COUNT' | 'PERIODIC';
  basis: DayCountBasis;
  rounding: RoundingConfig;
}

/**
 * Non-cumulative payout schedule. Payout dates are addMonths(start, k x period) (clamped to month end, always computed
 * from the start date to avoid drift) while before maturity, plus a final payout on the maturity date.
 * Each payout is rounded; the LAST payout absorbs the rounding difference so that
 * sum(payouts) == round(sum of unrounded period interest) exactly.
 */
export function generateFdPayoutSchedule(input: FdPayoutScheduleInput): { payouts: FdPayout[]; totalInterest: Decimal } {
  const p = positive(input.principal, 'FD.INVALID_PRINCIPAL', 'principal');
  const rate = nonNegative(input.annualRatePercent, 'FD.INVALID_RATE', 'annualRatePercent');
  check(compareDates(input.maturityDate, input.startDate) > 0, 'FD.INVALID_TENURE', 'maturity must be after start');
  const method = input.payoutInterestMethod ?? 'DAY_COUNT';
  check(method === 'DAY_COUNT' || method === 'PERIODIC', 'FD.INVALID_PAYOUT_METHOD', 'unknown payoutInterestMethod');
  const periods: { from: string; to: string; whole: boolean }[] = [];
  if (input.payoutFrequency === 'AT_MATURITY') {
    periods.push({ from: input.startDate, to: input.maturityDate, whole: false });
  } else {
    const freq = input.payoutFrequency as CompoundingFrequency;
    const mpp = monthsPerPeriod(freq);
    let prev = input.startDate;
    for (let k = 1; ; k++) {
      const d = addMonths(input.startDate, k * mpp);
      if (compareDates(d, input.maturityDate) >= 0) {
        periods.push({ from: prev, to: input.maturityDate, whole: d === input.maturityDate });
        break;
      }
      periods.push({ from: prev, to: d, whole: true });
      prev = d;
    }
  }
  const raw = periods.map((per) =>
    method === 'PERIODIC' && per.whole && input.payoutFrequency !== 'AT_MATURITY'
      ? p.mul(rate).div(HUNDRED).div(periodsPerYear(input.payoutFrequency as CompoundingFrequency))
      : simpleInterest(p, rate, per.from, per.to, input.basis),
  );
  const totalInterest = roundTo(sum(raw), input.rounding);
  const payouts = raw.map((r, i) => ({ date: periods[i].to, interest: roundTo(r, input.rounding) }));
  const last = payouts[payouts.length - 1];
  last.interest = totalInterest.minus(sum(payouts.slice(0, -1).map((x) => x.interest)));
  return { payouts, totalInterest };
}

export interface FdInput {
  principal: DecimalInput;
  annualRatePercent: DecimalInput;
  startDate: string;
  tenure: FdTenure;
  interestType: 'CUMULATIVE' | 'NON_CUMULATIVE';
  /** CUMULATIVE only: SIMPLE or COMPOUND. */
  method?: FdInterestMethod;
  /** CUMULATIVE + COMPOUND only. */
  compoundingFrequency?: CompoundingFrequency;
  brokenPeriod?: BrokenPeriodMethod;
  /** NON_CUMULATIVE only. */
  payoutFrequency?: FdPayoutFrequency;
  payoutInterestMethod?: 'DAY_COUNT' | 'PERIODIC';
  basis: DayCountBasis;
  rounding: RoundingConfig;
}

export interface FdResult {
  maturityDate: string;
  principal: Decimal;
  /** Total interest over the tenure (rounded). */
  totalInterest: Decimal;
  /** Amount paid on the maturity date: principal + interest (cumulative) or principal + final payout (non-cumulative). */
  maturityAmount: Decimal;
  /** Non-cumulative payouts (empty for cumulative). */
  payouts: FdPayout[];
}

/** Cumulative or non-cumulative FD maturity computation. */
export function computeFd(input: FdInput): FdResult {
  const principal = positive(input.principal, 'FD.INVALID_PRINCIPAL', 'principal');
  nonNegative(input.annualRatePercent, 'FD.INVALID_RATE', 'annualRatePercent');
  const maturityDate = fdMaturityDate(input.startDate, input.tenure);
  if (input.interestType === 'CUMULATIVE') {
    const totalInterest = roundTo(
      interestFor(principal, input.annualRatePercent, input.startDate, maturityDate, input),
      input.rounding,
    );
    return { maturityDate, principal, totalInterest, maturityAmount: principal.plus(totalInterest), payouts: [] };
  }
  if (input.interestType !== 'NON_CUMULATIVE') fail('FD.INVALID_INTEREST_TYPE', 'unknown interestType');
  check(input.payoutFrequency !== undefined, 'FD.PAYOUT_FREQUENCY_REQUIRED', 'payoutFrequency required');
  const { payouts, totalInterest } = generateFdPayoutSchedule({
    principal,
    annualRatePercent: input.annualRatePercent,
    startDate: input.startDate,
    maturityDate,
    payoutFrequency: input.payoutFrequency,
    payoutInterestMethod: input.payoutInterestMethod,
    basis: input.basis,
    rounding: input.rounding,
  });
  return {
    maturityDate,
    principal,
    totalInterest,
    maturityAmount: principal.plus(payouts[payouts.length - 1].interest),
    payouts,
  };
}

function interestFor(
  principal: Decimal,
  rate: DecimalInput,
  from: string,
  to: string,
  cfg: { method?: FdInterestMethod; compoundingFrequency?: CompoundingFrequency; brokenPeriod?: BrokenPeriodMethod; basis: DayCountBasis },
): Decimal {
  if (cfg.method === 'SIMPLE') return simpleInterest(principal, rate, from, to, cfg.basis);
  if (cfg.method === 'COMPOUND') {
    check(cfg.compoundingFrequency !== undefined, 'FD.COMPOUNDING_FREQUENCY_REQUIRED', 'compoundingFrequency required');
    return compoundAmount({
      principal,
      annualRatePercent: rate,
      from,
      to,
      frequency: cfg.compoundingFrequency,
      basis: cfg.basis,
      brokenPeriod: cfg.brokenPeriod,
    }).interest;
  }
  return fail('FD.INVALID_INTEREST_METHOD', 'method must be SIMPLE or COMPOUND', { method: cfg.method });
}

export interface FdRateSlab {
  /** Slab applies when completed days >= minDays (the slab with the highest qualifying minDays wins). */
  minDays: number;
  ratePercent: DecimalInput;
}

export type FdCompletedTenureRate =
  | { type: 'SLABS'; slabs: FdRateSlab[] }
  | { type: 'LOOKUP'; lookup: (completed: { days: number; months: number }) => DecimalInput };

export interface FdPrematureClosureInput {
  principal: DecimalInput;
  startDate: string;
  closureDate: string;
  contractedRatePercent: DecimalInput;
  /** Interest method used to recompute (SIMPLE for non-cumulative, COMPOUND for cumulative typically). */
  method: FdInterestMethod;
  compoundingFrequency?: CompoundingFrequency;
  brokenPeriod?: BrokenPeriodMethod;
  basis: DayCountBasis;
  rounding: RoundingConfig;
  /** Card rate for the tenure actually completed. No qualifying slab = 0%. */
  rateForCompletedTenure: FdCompletedTenureRate;
  /** If true, the applicable (pre-penalty) rate is min(slab rate, contracted rate). */
  capAtContractedRate: boolean;
  /** Penalty in percentage points deducted from the applicable rate (result floored at 0). */
  penaltyPercent: DecimalInput;
  /** No interest at all if closed before this many days. */
  minimumDaysForInterest?: number;
  /** Interest already paid out (non-cumulative payouts) - recovered if it exceeds recomputed interest. */
  interestAlreadyPaid: DecimalInput;
}

export interface FdPrematureClosureResult {
  completedDays: number;
  completedMonths: number;
  slabRatePercent: Decimal;
  applicableRatePercent: Decimal;
  /** Recomputed interest for the completed tenure (rounded). */
  interest: Decimal;
  interestAlreadyPaid: Decimal;
  /** max(0, interestAlreadyPaid - interest). */
  excessInterestRecovery: Decimal;
  /** max(0, interest - interestAlreadyPaid). */
  netInterestPayable: Decimal;
  /** principal + interest - interestAlreadyPaid. */
  payable: Decimal;
}

/** Premature closure of an FD with completed-tenure slab rate minus penalty, and recovery of excess interest paid. */
export function computeFdPrematureClosure(input: FdPrematureClosureInput): FdPrematureClosureResult {
  const principal = positive(input.principal, 'FD.INVALID_PRINCIPAL', 'principal');
  const completedDays = daysBetween(input.startDate, input.closureDate);
  check(completedDays >= 0, 'FD.INVALID_CLOSURE_DATE', 'closure before start');
  const completedMonths = monthsBetween(input.startDate, input.closureDate);
  let slabRate: Decimal;
  const src = input.rateForCompletedTenure;
  if (src.type === 'SLABS') {
    let best: FdRateSlab | undefined;
    for (const s of src.slabs) {
      checkInt(s.minDays, 0, 'FD.INVALID_SLAB', 'minDays');
      if (s.minDays <= completedDays && (best === undefined || s.minDays > best.minDays)) best = s;
    }
    slabRate = best ? nonNegative(best.ratePercent, 'FD.INVALID_SLAB', 'ratePercent') : ZERO;
  } else if (src.type === 'LOOKUP') {
    slabRate = nonNegative(src.lookup({ days: completedDays, months: completedMonths }), 'FD.INVALID_SLAB', 'ratePercent');
  } else {
    return fail('FD.INVALID_SLAB', 'unknown rate source');
  }
  const contracted = nonNegative(input.contractedRatePercent, 'FD.INVALID_RATE', 'contractedRatePercent');
  let rate = input.capAtContractedRate ? minD(slabRate, contracted) : slabRate;
  rate = maxD(rate.minus(nonNegative(input.penaltyPercent, 'FD.INVALID_PENALTY', 'penaltyPercent')), ZERO);
  if (input.minimumDaysForInterest !== undefined) {
    checkInt(input.minimumDaysForInterest, 0, 'FD.INVALID_PENALTY', 'minimumDaysForInterest');
    if (completedDays < input.minimumDaysForInterest) rate = ZERO;
  }
  const interest = roundTo(interestFor(principal, rate, input.startDate, input.closureDate, input), input.rounding);
  const paid = nonNegative(input.interestAlreadyPaid, 'FD.INVALID_AMOUNT', 'interestAlreadyPaid');
  return {
    completedDays,
    completedMonths,
    slabRatePercent: slabRate,
    applicableRatePercent: rate,
    interest,
    interestAlreadyPaid: paid,
    excessInterestRecovery: maxD(paid.minus(interest), ZERO),
    netInterestPayable: maxD(interest.minus(paid), ZERO),
    payable: principal.plus(interest).minus(paid),
  };
}

export interface TdsInput {
  /** Total interest paid/credited to the depositor in this financial year INCLUDING the current credit. */
  interestThisFy: DecimalInput;
  /** TDS already deducted this financial year. */
  alreadyDeductedThisFy: DecimalInput;
  /** TDS applies only when interestThisFy EXCEEDS this threshold. */
  thresholdAmount: DecimalInput;
  ratePercent: DecimalInput;
  /** Higher rate applied when PAN is not available. */
  noPanRatePercent: DecimalInput;
  panAvailable: boolean;
  /** Form 15G/15H (or other exemption) on record. */
  exemptionDeclared: boolean;
  rounding: RoundingConfig;
}

export interface TdsResult {
  /** TDS to deduct now (never negative). */
  tdsAmount: Decimal;
  applicableRatePercent: Decimal;
  thresholdExceeded: boolean;
  /** Rounded tax on the whole FY interest. */
  totalTaxForFy: Decimal;
}

/**
 * TDS hook: if exempt or FY interest <= threshold -> 0. Otherwise tax on the WHOLE FY interest at the applicable rate
 * (rounded), minus what was already deducted (floored at 0).
 */
export function computeTds(input: TdsInput): TdsResult {
  const interest = nonNegative(input.interestThisFy, 'FD.INVALID_TDS', 'interestThisFy');
  const already = nonNegative(input.alreadyDeductedThisFy, 'FD.INVALID_TDS', 'alreadyDeductedThisFy');
  const threshold = nonNegative(input.thresholdAmount, 'FD.INVALID_TDS', 'thresholdAmount');
  const rate = input.panAvailable
    ? nonNegative(input.ratePercent, 'FD.INVALID_TDS', 'ratePercent')
    : nonNegative(input.noPanRatePercent, 'FD.INVALID_TDS', 'noPanRatePercent');
  const exceeded = interest.gt(threshold);
  if (input.exemptionDeclared || !exceeded) {
    return { tdsAmount: ZERO, applicableRatePercent: input.exemptionDeclared ? ZERO : rate, thresholdExceeded: exceeded, totalTaxForFy: ZERO };
  }
  const total = roundTo(percentOf(interest, rate), input.rounding);
  return { tdsAmount: maxD(total.minus(already), ZERO), applicableRatePercent: rate, thresholdExceeded: true, totalTaxForFy: total };
}

export interface FdRenewalInput {
  maturedPrincipal: DecimalInput;
  interest: DecimalInput;
  tds?: DecimalInput;
  mode: 'PRINCIPAL_ONLY' | 'PRINCIPAL_PLUS_INTEREST';
}

/** Renewal split: new FD principal and the amount paid out to the depositor. */
export function computeFdRenewal(input: FdRenewalInput): { renewalPrincipal: Decimal; payoutAmount: Decimal } {
  const principal = positive(input.maturedPrincipal, 'FD.INVALID_RENEWAL', 'maturedPrincipal');
  const interest = nonNegative(input.interest, 'FD.INVALID_RENEWAL', 'interest');
  const tds = input.tds === undefined ? ZERO : nonNegative(input.tds, 'FD.INVALID_RENEWAL', 'tds');
  check(tds.lte(interest), 'FD.INVALID_RENEWAL', 'tds cannot exceed interest');
  const netInterest = interest.minus(tds);
  if (input.mode === 'PRINCIPAL_ONLY') return { renewalPrincipal: principal, payoutAmount: netInterest };
  if (input.mode === 'PRINCIPAL_PLUS_INTEREST') return { renewalPrincipal: principal.plus(netInterest), payoutAmount: ZERO };
  return fail('FD.INVALID_RENEWAL', 'unknown mode', { mode: input.mode });
}
