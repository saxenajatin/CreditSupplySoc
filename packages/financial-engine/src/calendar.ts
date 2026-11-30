import { addDays, compareDates, parseIsoDate, toEpochDay, weekday } from './dates';
import { check, fail } from './errors';

/** Business calendar supplied by the caller (from calendar tables). */
export interface BusinessCalendar {
  /** Weekly off days, 0 = Sunday ... 6 = Saturday. */
  weeklyOffDays: number[];
  /** Holiday dates (YYYY-MM-DD). */
  holidays: string[];
  /** Dates that are working days even if they fall on a weekly off / holiday (e.g. a working Saturday). */
  extraWorkingDays?: string[];
}

export type AdjustRule = 'NONE' | 'NEXT' | 'PREVIOUS' | 'MODIFIED_FOLLOWING';

/** A calendar in which every day is a working day. */
export const ALL_DAYS_WORKING: BusinessCalendar = Object.freeze({ weeklyOffDays: [], holidays: [] }) as BusinessCalendar;

interface Compiled {
  off: Set<number>;
  holidays: Set<string>;
  extra: Set<string>;
}

const cache = new WeakMap<BusinessCalendar, Compiled>();

function compile(cal: BusinessCalendar): Compiled {
  let c = cache.get(cal);
  if (!c) {
    check(cal && Array.isArray(cal.weeklyOffDays) && Array.isArray(cal.holidays), 'CALENDAR.INVALID', 'invalid calendar');
    cal.weeklyOffDays.forEach((d) =>
      check(Number.isInteger(d) && d >= 0 && d <= 6, 'CALENDAR.INVALID', 'weekday must be 0..6', { d }),
    );
    cal.holidays.forEach((h) => parseIsoDate(h));
    (cal.extraWorkingDays ?? []).forEach((h) => parseIsoDate(h));
    c = { off: new Set(cal.weeklyOffDays), holidays: new Set(cal.holidays), extra: new Set(cal.extraWorkingDays ?? []) };
    cache.set(cal, c);
  }
  return c;
}

export function isWorkingDay(date: string, calendar: BusinessCalendar): boolean {
  const c = compile(calendar);
  parseIsoDate(date);
  if (c.extra.has(date)) return true;
  if (c.holidays.has(date)) return false;
  return !c.off.has(weekday(date));
}

/** Safety bound: no realistic calendar has a run of 400 non-working days. */
const MAX_SCAN = 400;

function scan(date: string, step: 1 | -1, calendar: BusinessCalendar): string {
  let d = date;
  for (let i = 0; i < MAX_SCAN; i++) {
    if (isWorkingDay(d, calendar)) return d;
    d = addDays(d, step);
  }
  return fail('CALENDAR.NO_WORKING_DAY', 'no working day found within scan window', { date });
}

/** First working day on or after `date`. */
export function nextWorkingDay(date: string, calendar: BusinessCalendar): string {
  return scan(date, 1, calendar);
}

/** Last working day on or before `date`. */
export function previousWorkingDay(date: string, calendar: BusinessCalendar): string {
  return scan(date, -1, calendar);
}

/**
 * Moves a non-working date per rule. NEXT = following working day, PREVIOUS = preceding working day,
 * MODIFIED_FOLLOWING = following unless that crosses into the next month, then preceding. Working dates are unchanged.
 */
export function adjustDate(date: string, rule: AdjustRule, calendar: BusinessCalendar): string {
  switch (rule) {
    case 'NONE':
      parseIsoDate(date);
      return date;
    case 'NEXT':
      return nextWorkingDay(date, calendar);
    case 'PREVIOUS':
      return previousWorkingDay(date, calendar);
    case 'MODIFIED_FOLLOWING': {
      const next = nextWorkingDay(date, calendar);
      return next.slice(0, 7) === date.slice(0, 7) ? next : previousWorkingDay(date, calendar);
    }
    default:
      return fail('CALENDAR.INVALID_RULE', 'unknown adjust rule', { rule });
  }
}

/**
 * Number of working days in the half-open interval (from, to]: `from` excluded, `to` included.
 * Negative when to < from.
 */
export function workingDaysBetween(from: string, to: string, calendar: BusinessCalendar): number {
  if (compareDates(to, from) < 0) return -workingDaysBetween(to, from, calendar);
  const n = toEpochDay(to) - toEpochDay(from);
  let count = 0;
  for (let i = 1; i <= n; i++) if (isWorkingDay(addDays(from, i), calendar)) count++;
  return count;
}
