import {
  deriveRdMaturityDate,
  generateRdSchedule,
  projectRdMaturity,
  sum,
  type AdjustRule,
  type BusinessCalendar,
  type DueDateRule,
  type LateFeeRule,
  type RdDefaultConfig,
  type RdInstallment,
  type RdInstallmentState,
  type RdInterestTerms,
  type RdPaymentPolicy,
  type RdPrematureClosureConfig,
  type RoundingConfig,
} from '@cssl/financial-engine';
import type { RdTerms } from '@cssl/shared-validation';

/**
 * Pure translation of validated RD scheme terms (rdTermsSchema) into financial-engine inputs.
 * No I/O: the business calendar is passed in (see buildCalendar).
 */

type DayRule = 'SKIP' | 'NEXT' | 'PREVIOUS' | 'NONE';

export function dueDateRule(t: RdTerms, openingDate: string): DueDateRule {
  switch (t.frequency) {
    case 'DAILY':
      return { frequency: 'DAILY', nonWorkingDayRule: t.holidayRule as DayRule };
    case 'WEEKLY':
      return { frequency: 'WEEKLY', collectionWeekdays: [...new Set(t.collectionWeekdays)].sort((a, b) => a - b), holidayRule: t.holidayRule as DayRule };
    default:
      return {
        frequency: 'MONTHLY',
        // Blank due day = the day of the month the account was opened on.
        dueDayOfMonth: t.dueDayOfMonth ?? Number(openingDate.slice(8, 10)),
        monthEndRule: t.monthEndRule,
        holidayRule: t.holidayRule as AdjustRule,
      };
  }
}

export const rounding = (t: RdTerms): RoundingConfig => ({ mode: t.roundingMode, unit: t.roundingUnit });

export function lateFeeRule(t: RdTerms): LateFeeRule {
  const base = { graceDays: t.graceDays, ...(t.lateFeeMax !== null ? { maxAmount: t.lateFeeMax } : {}) };
  const value = t.lateFeeValue ?? '0';
  switch (t.lateFeeType) {
    case 'FLAT_PER_INSTALLMENT':
      return { ...base, type: 'FLAT_PER_INSTALLMENT', amount: value };
    case 'PERCENT_OF_INSTALLMENT':
      return { ...base, type: 'PERCENT_OF_INSTALLMENT', percent: value };
    case 'PER_DAY':
      return { ...base, type: 'PER_DAY', amountPerDay: value, countFrom: t.lateFeeCountFrom };
    case 'PER_HUNDRED_PER_MONTH':
      return { ...base, type: 'PER_HUNDRED_PER_MONTH', amountPerHundred: value, countFrom: t.lateFeeCountFrom, monthCounting: t.lateFeeMonthCounting };
    default:
      return { type: 'NONE' };
  }
}

export function paymentPolicy(t: RdTerms): RdPaymentPolicy {
  return {
    allowAdvance: t.allowAdvance,
    ...(t.maxAdvanceInstallments !== null ? { maxAdvanceInstallments: t.maxAdvanceInstallments } : {}),
    allowPartial: t.allowPartial,
    graceDays: t.graceDays,
    lateFee: lateFeeRule(t),
    lateFeeRounding: rounding(t),
  };
}

export function interestTerms(t: RdTerms): RdInterestTerms {
  return {
    annualRatePercent: t.interestRate,
    method: t.interestMethod,
    ...(t.interestMethod === 'COMPOUND_RUNNING_BALANCE' ? { compoundingFrequency: t.compoundingFrequency, brokenPeriod: t.brokenPeriod } : {}),
    basis: t.dayCountBasis,
    rounding: rounding(t),
  };
}

export function defaultConfig(t: RdTerms): RdDefaultConfig {
  return { graceDays: t.graceDays, missedThreshold: t.missedThreshold, thresholdMode: t.defaultMode, countLatePaidAsMissed: t.countLatePaidAsMissed };
}

export function prematureConfig(t: RdTerms): RdPrematureClosureConfig {
  return {
    lockInMonths: t.lockInMonths,
    ...(t.prematureRateMode === 'FIXED' && t.prematureRateValue !== null ? { prematureRatePercent: t.prematureRateValue } : {}),
    ...(t.prematureRateMode === 'REDUCTION' && t.prematureRateValue !== null ? { rateReductionPercent: t.prematureRateValue } : {}),
    noInterestIfBeforeMonths: t.noInterestBeforeMonths,
    ...(t.prematurePenaltyPercent !== null ? { penaltyPercent: t.prematurePenaltyPercent } : {}),
    penaltyBase: t.penaltyBase,
  };
}

export interface HolidayRow {
  /** '*' = all branches, otherwise a branch id. */
  scopeKey: string;
  date: string;
  isWorking: boolean;
}

/**
 * Business calendar of one branch: its weekly off days plus the holiday register. A branch-specific entry overrides
 * a society-wide ('*') entry for the same date; `isWorking` entries make a weekly off / holiday a working day.
 */
export function buildCalendar(weeklyOffDays: number[], rows: HolidayRow[], branchId: string): BusinessCalendar {
  const byDate = new Map<string, HolidayRow>();
  for (const r of rows) {
    if (r.scopeKey !== '*' && r.scopeKey !== branchId) continue;
    const prev = byDate.get(r.date);
    if (!prev || (prev.scopeKey === '*' && r.scopeKey !== '*')) byDate.set(r.date, r);
  }
  const holidays: string[] = [];
  const extraWorkingDays: string[] = [];
  for (const r of byDate.values()) (r.isWorking ? extraWorkingDays : holidays).push(r.date);
  return { weeklyOffDays: [...weeklyOffDays], holidays: holidays.sort(), extraWorkingDays: extraWorkingDays.sort() };
}

export interface RdPlan {
  installments: RdInstallment[];
  firstDueDate: string;
  maturityDate: string;
  /** Maturity amount if every installment is paid on its due date. */
  projectedMaturity: string;
  projectedInterest: string;
}

/** Schedule, maturity date and projected maturity for a new account. */
export function planRd(t: RdTerms, input: { openingDate: string; installmentCount: number; installmentAmount: string; calendar: BusinessCalendar }): RdPlan {
  const scheduleInput = {
    startDate: input.openingDate,
    installmentCount: input.installmentCount,
    installmentAmount: input.installmentAmount,
    rule: dueDateRule(t, input.openingDate),
    calendar: input.calendar,
  };
  const installments = generateRdSchedule(scheduleInput);
  const maturityDate = deriveRdMaturityDate(scheduleInput, { rule: t.maturityRule, holidayRule: t.maturityHolidayRule });
  const projection = projectRdMaturity(installments, maturityDate, interestTerms(t));
  return {
    installments,
    firstDueDate: installments[0].dueDate,
    maturityDate,
    projectedMaturity: projection.maturityAmount.toFixed(2),
    projectedInterest: projection.interest.toFixed(2),
  };
}

/**
 * A late fee becomes payable when the late installment is paid. Fees still accruing on unpaid installments are shown
 * but never charged: money that was never deposited carries no fee at closure either.
 */
export function lateFeeSplit(installments: readonly RdInstallmentState[]) {
  return {
    payable: sum(installments.filter((i) => i.paidDate !== null).map((i) => i.lateFee)).toFixed(2),
    accruing: sum(installments.filter((i) => i.paidDate === null).map((i) => i.lateFee)).toFixed(2),
  };
}
