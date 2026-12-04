import { addMonths, compareDates, daysBetween, parseIsoDate } from '../dates';
import { DayCountBasis } from '../day-count';
import { check, checkInt, fail } from '../errors';
import { BrokenPeriodMethod, CompoundingFrequency, compoundAmount, simpleInterest } from '../interest';
import {
  Decimal,
  DecimalInput,
  RoundingConfig,
  ZERO,
  maxD,
  nonNegative,
  percentOf,
  positive,
  roundTo,
  sum,
} from '../money';
import { RdInstallment } from './schedule';

export type RdInterestMethod = 'SIMPLE_RUNNING_BALANCE' | 'COMPOUND_RUNNING_BALANCE';

export interface RdInterestTerms {
  annualRatePercent: DecimalInput;
  /**
   * SIMPLE_RUNNING_BALANCE: each deposit earns simple interest from its date to maturity.
   * COMPOUND_RUNNING_BALANCE: each deposit is compounded at `compoundingFrequency` from its date to maturity.
   */
  method: RdInterestMethod;
  /** Required for COMPOUND_RUNNING_BALANCE. */
  compoundingFrequency?: CompoundingFrequency;
  basis: DayCountBasis;
  /** Broken-period treatment for compounding (default SIMPLE). See interest.ts. */
  brokenPeriod?: BrokenPeriodMethod;
  /** Applied to the TOTAL interest (per-deposit interest stays unrounded). */
  rounding: RoundingConfig;
}

export interface RdDeposit {
  date: string;
  amount: DecimalInput;
}

export interface RdInterestResult {
  totalDeposits: Decimal;
  /** Rounded total interest. */
  interest: Decimal;
  maturityAmount: Decimal;
  perDeposit: { date: string; amount: Decimal; interest: Decimal }[];
}

/** Interest and maturity amount for a list of deposits up to `maturityDate` (deposits must not be after it). */
export function computeRdInterest(deposits: readonly RdDeposit[], maturityDate: string, terms: RdInterestTerms): RdInterestResult {
  parseIsoDate(maturityDate);
  nonNegative(terms.annualRatePercent, 'RD.INVALID_RATE', 'annualRatePercent');
  if (terms.method === 'COMPOUND_RUNNING_BALANCE') {
    check(terms.compoundingFrequency !== undefined, 'RD.COMPOUNDING_FREQUENCY_REQUIRED', 'compoundingFrequency required');
  } else if (terms.method !== 'SIMPLE_RUNNING_BALANCE') {
    fail('RD.INVALID_INTEREST_METHOD', 'unknown method', { method: terms.method });
  }
  const perDeposit = deposits.map((d) => {
    const amount = positive(d.amount, 'RD.INVALID_DEPOSIT', 'amount');
    check(compareDates(d.date, maturityDate) <= 0, 'RD.DEPOSIT_AFTER_MATURITY', 'deposit after maturity date', { date: d.date });
    const interest =
      terms.method === 'SIMPLE_RUNNING_BALANCE'
        ? simpleInterest(amount, terms.annualRatePercent, d.date, maturityDate, terms.basis)
        : compoundAmount({
            principal: amount,
            annualRatePercent: terms.annualRatePercent,
            from: d.date,
            to: maturityDate,
            frequency: terms.compoundingFrequency as CompoundingFrequency,
            basis: terms.basis,
            brokenPeriod: terms.brokenPeriod,
          }).interest;
    return { date: d.date, amount, interest };
  });
  const totalDeposits = sum(perDeposit.map((p) => p.amount));
  const interest = roundTo(sum(perDeposit.map((p) => p.interest)), terms.rounding);
  return { totalDeposits, interest, maturityAmount: totalDeposits.plus(interest), perDeposit };
}

/** Projected maturity assuming every scheduled installment is paid on its due date. */
export function projectRdMaturity(
  schedule: readonly RdInstallment[],
  maturityDate: string,
  terms: RdInterestTerms,
): RdInterestResult {
  return computeRdInterest(
    schedule.map((s) => ({ date: s.dueDate, amount: s.amount })),
    maturityDate,
    terms,
  );
}

export interface RdPrematureClosureConfig {
  /** Closure not permitted before this many days / months from opening. */
  lockInDays?: number;
  lockInMonths?: number;
  /** Explicit rate (% p.a.) applied on premature closure. Mutually exclusive with rateReductionPercent. */
  prematureRatePercent?: DecimalInput;
  /** Percentage points deducted from the contracted rate (floored at 0). */
  rateReductionPercent?: DecimalInput;
  /** No interest at all if closed before this many days / months from opening. */
  noInterestIfBeforeDays?: number;
  noInterestIfBeforeMonths?: number;
  /** Penalty % charged on the penalty base. */
  penaltyPercent?: DecimalInput;
  /** Default DEPOSITS. */
  penaltyBase?: 'DEPOSITS' | 'DEPOSITS_PLUS_INTEREST';
}

export interface RdPrematureClosureInput {
  openingDate: string;
  closureDate: string;
  /** Actual deposits (e.g. `appliedPayments` of applyRdPayments). Deposits after closureDate are rejected. */
  deposits: readonly RdDeposit[];
  /** Contracted terms; `annualRatePercent` is the contracted rate. */
  terms: RdInterestTerms;
  config: RdPrematureClosureConfig;
  /** Rounding of the penalty (interest uses terms.rounding). */
  penaltyRounding: RoundingConfig;
}

export interface RdPrematureClosureResult {
  allowed: boolean;
  /** Error-style code when not allowed (e.g. RD.LOCK_IN_NOT_COMPLETED). */
  reasonCode?: string;
  applicableRatePercent: Decimal;
  totalDeposits: Decimal;
  interest: Decimal;
  penalty: Decimal;
  payable: Decimal;
}

/** Premature closure: interest recomputed to the closure date at the reduced/explicit rate, minus penalty. */
export function computeRdPrematureClosure(input: RdPrematureClosureInput): RdPrematureClosureResult {
  const { config } = input;
  check(daysBetween(input.openingDate, input.closureDate) >= 0, 'RD.INVALID_CLOSURE_DATE', 'closure before opening');
  check(
    config.prematureRatePercent === undefined || config.rateReductionPercent === undefined,
    'RD.INVALID_PREMATURE_CONFIG',
    'use either prematureRatePercent or rateReductionPercent',
  );
  const totalDeposits = sum(input.deposits.map((d) => positive(d.amount, 'RD.INVALID_DEPOSIT', 'amount')));
  const reachedDays = (days?: number): boolean => {
    if (days === undefined) return true;
    checkInt(days, 0, 'RD.INVALID_PREMATURE_CONFIG', 'days');
    return daysBetween(input.openingDate, input.closureDate) >= days;
  };
  const reachedMonths = (months?: number): boolean => {
    if (months === undefined) return true;
    checkInt(months, 0, 'RD.INVALID_PREMATURE_CONFIG', 'months');
    return compareDates(addMonths(input.openingDate, months), input.closureDate) <= 0;
  };
  if (!reachedDays(config.lockInDays) || !reachedMonths(config.lockInMonths)) {
    return {
      allowed: false,
      reasonCode: 'RD.LOCK_IN_NOT_COMPLETED',
      applicableRatePercent: ZERO,
      totalDeposits,
      interest: ZERO,
      penalty: ZERO,
      payable: ZERO,
    };
  }
  const contracted = nonNegative(input.terms.annualRatePercent, 'RD.INVALID_RATE', 'annualRatePercent');
  let rate = contracted;
  if (config.prematureRatePercent !== undefined) rate = nonNegative(config.prematureRatePercent, 'RD.INVALID_PREMATURE_CONFIG', 'prematureRatePercent');
  if (config.rateReductionPercent !== undefined) {
    rate = maxD(contracted.minus(nonNegative(config.rateReductionPercent, 'RD.INVALID_PREMATURE_CONFIG', 'rateReductionPercent')), ZERO);
  }
  const noInterest = !reachedDays(config.noInterestIfBeforeDays) || !reachedMonths(config.noInterestIfBeforeMonths);
  if (noInterest) rate = ZERO;
  const interest = computeRdInterest(input.deposits, input.closureDate, { ...input.terms, annualRatePercent: rate }).interest;
  const base = (config.penaltyBase ?? 'DEPOSITS') === 'DEPOSITS' ? totalDeposits : totalDeposits.plus(interest);
  const penalty =
    config.penaltyPercent === undefined
      ? ZERO
      : roundTo(percentOf(base, nonNegative(config.penaltyPercent, 'RD.INVALID_PREMATURE_CONFIG', 'penaltyPercent')), input.penaltyRounding);
  return {
    allowed: true,
    applicableRatePercent: rate,
    totalDeposits,
    interest,
    penalty,
    payable: totalDeposits.plus(interest).minus(penalty),
  };
}
