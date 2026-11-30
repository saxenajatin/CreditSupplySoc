import { ALL_DAYS_WORKING, AdjustRule, BusinessCalendar, adjustDate, isWorkingDay } from './calendar';
import { addDays, compareDates, daysInMonth, formatIsoDate, parseIsoDate, weekday } from './dates';
import { check, checkInt, fail } from './errors';

/**
 * Due-date generation rules shared by RD and loan schedules.
 * - DAILY: every calendar day from the start. nonWorkingDayRule SKIP = non-working days are simply not due dates;
 *   NEXT/PREVIOUS = the installment of a non-working day moves to the next/previous working day (several
 *   installments can then share a date); NONE = ignore the calendar.
 * - WEEKLY: every date whose weekday is in collectionWeekdays is a due date (one installment per listed weekday per week).
 *   holidayRule SKIP = a holiday collection day is not a due date; NEXT/PREVIOUS = move it; NONE = ignore.
 * - FORTNIGHTLY: start + 14k days, adjusted by holidayRule.
 * - MONTHLY: dueDayOfMonth (1..31) each month. If the month is shorter, CLAMP = last day of month,
 *   NEXT_MONTH_FIRST = 1st of the following month. Then adjusted by holidayRule. The first due date is the first
 *   such (unadjusted) date on or after the start date.
 */
export type DueDateRule =
  | { frequency: 'DAILY'; nonWorkingDayRule: 'SKIP' | 'NEXT' | 'PREVIOUS' | 'NONE' }
  | { frequency: 'WEEKLY'; collectionWeekdays: number[]; holidayRule: 'SKIP' | 'NONE' | 'NEXT' | 'PREVIOUS' }
  | { frequency: 'FORTNIGHTLY'; holidayRule: AdjustRule }
  | { frequency: 'MONTHLY'; dueDayOfMonth: number; monthEndRule: 'CLAMP' | 'NEXT_MONTH_FIRST'; holidayRule: AdjustRule };

export interface GeneratedDueDate {
  /** Date before holiday adjustment. */
  scheduledDate: string;
  /** Date after holiday adjustment (the actual due date). */
  dueDate: string;
}

const MAX_GAP_DAYS = 400;
const SKIP_RULES = ['SKIP', 'NEXT', 'PREVIOUS', 'NONE'];

/** Generates `count` due dates starting on or after `startDate`. */
export function generateDueDates(
  startDate: string,
  count: number,
  rule: DueDateRule,
  calendar: BusinessCalendar = ALL_DAYS_WORKING,
): GeneratedDueDate[] {
  parseIsoDate(startDate);
  checkInt(count, 1, 'SCHEDULE.INVALID_COUNT', 'count');
  const out: GeneratedDueDate[] = [];
  switch (rule?.frequency) {
    case 'DAILY':
    case 'WEEKLY': {
      let wanted: Set<number> | null = null;
      let skipRule: string;
      if (rule.frequency === 'WEEKLY') {
        const days = rule.collectionWeekdays;
        check(Array.isArray(days) && days.length > 0, 'SCHEDULE.INVALID_WEEKDAYS', 'collectionWeekdays required');
        days.forEach((d) =>
          check(Number.isInteger(d) && d >= 0 && d <= 6, 'SCHEDULE.INVALID_WEEKDAYS', 'weekday must be 0..6', { d }),
        );
        wanted = new Set(days);
        skipRule = rule.holidayRule;
      } else {
        skipRule = rule.nonWorkingDayRule;
      }
      check(SKIP_RULES.includes(skipRule), 'SCHEDULE.INVALID_RULE', 'unknown holiday rule', { skipRule });
      let d = startDate;
      let gap = 0;
      while (out.length < count) {
        const candidate = wanted === null || wanted.has(weekday(d));
        if (candidate && !(skipRule === 'SKIP' && !isWorkingDay(d, calendar))) {
          out.push({ scheduledDate: d, dueDate: skipRule === 'SKIP' ? d : adjustDate(d, skipRule as AdjustRule, calendar) });
          gap = 0;
        } else {
          gap++;
          if (gap > MAX_GAP_DAYS) fail('SCHEDULE.NO_WORKING_DAY', 'no eligible due date found', { date: d });
        }
        d = addDays(d, 1);
      }
      return out;
    }
    case 'FORTNIGHTLY':
      for (let k = 0; k < count; k++) {
        const s = addDays(startDate, 14 * k);
        out.push({ scheduledDate: s, dueDate: adjustDate(s, rule.holidayRule, calendar) });
      }
      return out;
    case 'MONTHLY': {
      checkInt(rule.dueDayOfMonth, 1, 'SCHEDULE.INVALID_DUE_DAY', 'dueDayOfMonth');
      check(rule.dueDayOfMonth <= 31, 'SCHEDULE.INVALID_DUE_DAY', 'dueDayOfMonth must be <= 31');
      check(['CLAMP', 'NEXT_MONTH_FIRST'].includes(rule.monthEndRule), 'SCHEDULE.INVALID_RULE', 'unknown monthEndRule');
      const s = parseIsoDate(startDate);
      const base = s.year * 12 + (s.month - 1);
      const monthDate = (k: number): string => {
        const total = base + k;
        const year = Math.floor(total / 12);
        const month = (total % 12) + 1;
        const dim = daysInMonth(year, month);
        if (rule.dueDayOfMonth <= dim) return formatIsoDate({ year, month, day: rule.dueDayOfMonth });
        if (rule.monthEndRule === 'CLAMP') return formatIsoDate({ year, month, day: dim });
        return addDays(formatIsoDate({ year, month, day: dim }), 1);
      };
      const offset = compareDates(monthDate(0), startDate) < 0 ? 1 : 0;
      for (let k = 0; k < count; k++) {
        const sd = monthDate(k + offset);
        out.push({ scheduledDate: sd, dueDate: adjustDate(sd, rule.holidayRule, calendar) });
      }
      return out;
    }
    default:
      return fail('SCHEDULE.INVALID_FREQUENCY', 'unknown frequency', { rule });
  }
}
