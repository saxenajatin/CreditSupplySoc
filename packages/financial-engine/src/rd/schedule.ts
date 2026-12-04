import { ALL_DAYS_WORKING, AdjustRule, BusinessCalendar, adjustDate } from '../calendar';
import { check, checkInt } from '../errors';
import { Decimal, DecimalInput, positive } from '../money';
import { DueDateRule, generateDueDates } from '../schedule-dates';

export interface RdScheduleInput {
  /** Account opening / first collection date. The first due date is on or after it. */
  startDate: string;
  installmentCount: number;
  installmentAmount: DecimalInput;
  /** Frequency + holiday rules (DAILY / WEEKLY / MONTHLY; FORTNIGHTLY also accepted). */
  rule: DueDateRule;
  /** Optional business calendar; omitted = every day is a working day. */
  calendar?: BusinessCalendar;
}

export interface RdInstallment {
  installmentNo: number;
  /** Due date after holiday adjustment. */
  dueDate: string;
  /** Due date before holiday adjustment. */
  scheduledDate: string;
  amount: Decimal;
}

/** Generates the RD installment schedule (installmentNo starts at 1). */
export function generateRdSchedule(input: RdScheduleInput): RdInstallment[] {
  checkInt(input.installmentCount, 1, 'RD.INVALID_SCHEDULE', 'installmentCount');
  const amount = positive(input.installmentAmount, 'RD.INVALID_SCHEDULE', 'installmentAmount');
  return generateDueDates(input.startDate, input.installmentCount, input.rule, input.calendar).map((d, i) => ({
    installmentNo: i + 1,
    dueDate: d.dueDate,
    scheduledDate: d.scheduledDate,
    amount,
  }));
}

export interface RdMaturityDateOptions {
  /**
   * LAST_DUE_DATE: maturity = last installment's due date.
   * ONE_PERIOD_AFTER_LAST_DUE: maturity = the (unadjusted) date the next installment would have been due
   * (monthly: one month after the last due date on the due day; daily: next eligible day; weekly: next collection day).
   */
  rule: 'LAST_DUE_DATE' | 'ONE_PERIOD_AFTER_LAST_DUE';
  /** Optional holiday adjustment of the maturity date (default NONE). */
  holidayRule?: AdjustRule;
}

/** Derives the RD maturity date from the schedule definition. */
export function deriveRdMaturityDate(input: RdScheduleInput, options: RdMaturityDateOptions): string {
  checkInt(input.installmentCount, 1, 'RD.INVALID_SCHEDULE', 'installmentCount');
  check(
    options.rule === 'LAST_DUE_DATE' || options.rule === 'ONE_PERIOD_AFTER_LAST_DUE',
    'RD.INVALID_MATURITY_RULE',
    'unknown maturity rule',
  );
  const calendar = input.calendar ?? ALL_DAYS_WORKING;
  let date: string;
  if (options.rule === 'LAST_DUE_DATE') {
    const dates = generateDueDates(input.startDate, input.installmentCount, input.rule, calendar);
    date = dates[dates.length - 1].dueDate;
  } else {
    const dates = generateDueDates(input.startDate, input.installmentCount + 1, input.rule, calendar);
    date = dates[dates.length - 1].scheduledDate;
  }
  return adjustDate(date, options.holidayRule ?? 'NONE', calendar);
}
