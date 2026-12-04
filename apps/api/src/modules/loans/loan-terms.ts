import Decimal from 'decimal.js';
import {
  addDays,
  addMonths,
  weekday,
  type AdjustRule,
  type BusinessCalendar,
  type DueDateRule,
  type ForeclosureConfig,
  type LoanOverdueConfig,
  type LoanScheduleInput,
  type PenalConfig,
  type RoundingConfig,
} from '@cssl/financial-engine';
import type { LoanTerms } from '@cssl/shared-validation';

/**
 * Pure translation of validated loan product terms (loanTermsSchema) into financial-engine inputs.
 * No I/O: the business calendar is passed in.
 */

type Frequency = LoanTerms['repaymentFrequency'];

export const PERIODS_PER_YEAR: Record<Frequency, number> = { DAILY: 365, WEEKLY: 52, FORTNIGHTLY: 26, MONTHLY: 12 };

/** Default first due date: one period after the disbursement date. */
export function defaultFirstDueDate(frequency: Frequency, disbursementDate: string): string {
  switch (frequency) {
    case 'DAILY':
      return addDays(disbursementDate, 1);
    case 'WEEKLY':
      return addDays(disbursementDate, 7);
    case 'FORTNIGHTLY':
      return addDays(disbursementDate, 14);
    default:
      return addMonths(disbursementDate, 1);
  }
}

/**
 * Due-date rule anchored on the first due date: weekly loans fall due on its weekday, monthly loans on its day of
 * the month (shorter months follow monthEndRule). Non-working due dates follow holidayRule.
 */
export function dueDateRule(t: LoanTerms, firstDueDate: string): DueDateRule {
  switch (t.repaymentFrequency) {
    case 'DAILY':
      return { frequency: 'DAILY', nonWorkingDayRule: t.holidayRule };
    case 'WEEKLY':
      return { frequency: 'WEEKLY', collectionWeekdays: [weekday(firstDueDate)], holidayRule: t.holidayRule };
    case 'FORTNIGHTLY':
      return { frequency: 'FORTNIGHTLY', holidayRule: t.holidayRule as AdjustRule };
    default:
      return { frequency: 'MONTHLY', dueDayOfMonth: Number(firstDueDate.slice(8, 10)), monthEndRule: t.monthEndRule, holidayRule: t.holidayRule as AdjustRule };
  }
}

export const rounding = (t: LoanTerms): RoundingConfig => ({ mode: t.roundingMode, unit: t.roundingUnit });
export const emiRounding = (t: LoanTerms): RoundingConfig => ({ mode: t.emiRoundingMode, unit: t.emiRoundingUnit });

export interface ScheduleParams {
  principal: string;
  ratePercent: string;
  installmentCount: number;
  disbursementDate: string;
  firstDueDate: string;
  calendar: BusinessCalendar;
}

export function scheduleInput(t: LoanTerms, s: ScheduleParams): LoanScheduleInput {
  return {
    principal: s.principal,
    annualRatePercent: s.ratePercent,
    installmentCount: s.installmentCount,
    method: t.method,
    disbursementDate: s.disbursementDate,
    firstDueDate: s.firstDueDate,
    dueDateRule: dueDateRule(t, s.firstDueDate),
    calendar: s.calendar,
    periodsPerYear: PERIODS_PER_YEAR[t.repaymentFrequency],
    interestComputation: t.interestComputation,
    basis: t.dayCountBasis,
    rounding: rounding(t),
    emiRounding: emiRounding(t),
  };
}

export function penalConfig(t: LoanTerms): PenalConfig {
  switch (t.penalType) {
    case 'RATE_ON_OVERDUE_PRINCIPAL':
    case 'RATE_ON_OVERDUE_INSTALLMENT':
      return { type: t.penalType, ratePercentPa: t.penalRatePercent ?? '0', basis: t.dayCountBasis, accrueFrom: t.penalAccrueFrom };
    case 'FLAT_PER_INSTALLMENT':
      return { type: 'FLAT_PER_INSTALLMENT', amount: t.penalFlatAmount ?? '0' };
    default:
      return { type: 'NONE' };
  }
}

export function overdueConfig(t: LoanTerms): LoanOverdueConfig {
  return { graceDays: t.graceDays, penal: penalConfig(t), allocationOrder: [...t.allocationOrder], rounding: rounding(t) };
}

export function foreclosureConfig(t: LoanTerms): ForeclosureConfig {
  return {
    ...(t.foreclosureChargePercent !== null ? { chargePercentOfOutstanding: t.foreclosureChargePercent } : {}),
    ...(t.foreclosureChargeFlat !== null ? { chargeFlat: t.foreclosureChargeFlat } : {}),
    ...(t.feeTaxPercent !== null ? { taxPercentOnCharge: t.feeTaxPercent } : {}),
    rounding: rounding(t),
  };
}

const round2 = (d: Decimal) => d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

/** Processing fee (amount × percent + flat, kept within min / max) and the tax on it; both deducted at disbursement. */
export function processingFee(t: LoanTerms, amount: string): { fee: string; tax: string } {
  let fee = new Decimal(amount).mul(t.processingFeePercent).div(100).plus(t.processingFeeFlat);
  if (t.processingFeeMin !== null) fee = Decimal.max(fee, t.processingFeeMin);
  if (t.processingFeeMax !== null) fee = Decimal.min(fee, t.processingFeeMax);
  fee = round2(fee);
  const tax = t.feeTaxPercent !== null ? round2(fee.mul(t.feeTaxPercent).div(100)) : new Decimal(0);
  return { fee: fee.toFixed(2), tax: tax.toFixed(2) };
}

/** Whole years between two ISO dates (age on a date). */
export function ageOn(birthDate: string, date: string): number {
  const [by, bm, bd] = birthDate.split('-').map(Number);
  const [y, m, d] = date.split('-').map(Number);
  return y - by - (m < bm || (m === bm && d < bd) ? 1 : 0);
}

/** Installment converted to a monthly figure (for the repayment-capacity check). */
export function monthlyEquivalent(frequency: Frequency, installment: Decimal): Decimal {
  return installment.mul(PERIODS_PER_YEAR[frequency]).div(12);
}
