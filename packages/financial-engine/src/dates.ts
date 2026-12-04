import { check, fail } from './errors';

/**
 * Business-date helpers. Dates are ISO `YYYY-MM-DD` strings without timezone.
 * All arithmetic is done on UTC epoch days so the host timezone never matters.
 */
export interface DateParts {
  year: number;
  /** 1..12 */
  month: number;
  /** 1..31 */
  day: number;
}

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 86_400_000;

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function daysInMonth(year: number, month: number): number {
  return [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
}

export function daysInYear(year: number): number {
  return isLeapYear(year) ? 366 : 365;
}

/** Parses and validates `YYYY-MM-DD` (years 1000..9999). Throws DATE.INVALID. */
export function parseIsoDate(date: string): DateParts {
  const m = typeof date === 'string' ? ISO.exec(date) : null;
  if (!m) return fail('DATE.INVALID', 'expected YYYY-MM-DD', { date });
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  check(
    year >= 1000 && month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month),
    'DATE.INVALID',
    'date out of range',
    { date },
  );
  return { year, month, day };
}

export function isValidIsoDate(date: string): boolean {
  try {
    parseIsoDate(date);
    return true;
  } catch {
    return false;
  }
}

/** Formats date parts as `YYYY-MM-DD` (validates the result). */
export function formatIsoDate(parts: DateParts): string {
  const s = `${String(parts.year).padStart(4, '0')}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`;
  parseIsoDate(s);
  return s;
}

/** Days since 1970-01-01 (UTC). */
export function toEpochDay(date: string): number {
  const p = parseIsoDate(date);
  return Date.UTC(p.year, p.month - 1, p.day) / MS_PER_DAY;
}

/** Inverse of toEpochDay. */
export function fromEpochDay(epochDay: number): string {
  check(Number.isInteger(epochDay), 'DATE.INVALID', 'epoch day must be an integer', { epochDay });
  const d = new Date(epochDay * MS_PER_DAY);
  return formatIsoDate({ year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() });
}

export function addDays(date: string, days: number): string {
  check(Number.isInteger(days), 'DATE.INVALID_OFFSET', 'days must be an integer', { days });
  return fromEpochDay(toEpochDay(date) + days);
}

export function addWeeks(date: string, weeks: number): string {
  check(Number.isInteger(weeks), 'DATE.INVALID_OFFSET', 'weeks must be an integer', { weeks });
  return addDays(date, weeks * 7);
}

export interface AddMonthsOptions {
  /** If the start date is the last day of its month, the result is the last day of the target month. */
  stickToMonthEnd?: boolean;
}

/**
 * Adds calendar months. The day is clamped to the target month's length
 * (31 Jan + 1 month = 28/29 Feb). With `stickToMonthEnd`, a month-end start stays on month end
 * (30 Apr + 1 month = 31 May).
 */
export function addMonths(date: string, months: number, options: AddMonthsOptions = {}): string {
  check(Number.isInteger(months), 'DATE.INVALID_OFFSET', 'months must be an integer', { months });
  const p = parseIsoDate(date);
  const total = p.year * 12 + (p.month - 1) + months;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  const dim = daysInMonth(year, month);
  const day = options.stickToMonthEnd && p.day === daysInMonth(p.year, p.month) ? dim : Math.min(p.day, dim);
  return formatIsoDate({ year, month, day });
}

export function addYears(date: string, years: number, options: AddMonthsOptions = {}): string {
  check(Number.isInteger(years), 'DATE.INVALID_OFFSET', 'years must be an integer', { years });
  return addMonths(date, years * 12, options);
}

/** Signed number of days from `from` to `to` (to - from). */
export function daysBetween(from: string, to: string): number {
  return toEpochDay(to) - toEpochDay(from);
}

/**
 * Number of COMPLETE months from `from` to `to`: the largest n with addMonths(from, n) <= to
 * (month-end clamping applies, so 31 Jan -> 28 Feb is one complete month). Negative if to < from.
 */
export function monthsBetween(from: string, to: string): number {
  if (compareDates(to, from) < 0) return -monthsBetween(to, from);
  const a = parseIsoDate(from);
  const b = parseIsoDate(to);
  let n = (b.year - a.year) * 12 + (b.month - a.month);
  if (compareDates(addMonths(from, n), to) > 0) n -= 1;
  return n;
}

export function endOfMonth(date: string): string {
  const p = parseIsoDate(date);
  return formatIsoDate({ ...p, day: daysInMonth(p.year, p.month) });
}

export function startOfMonth(date: string): string {
  return formatIsoDate({ ...parseIsoDate(date), day: 1 });
}

export function isEndOfMonth(date: string): boolean {
  return endOfMonth(date) === date;
}

/** -1, 0 or 1. Validates both dates. */
export function compareDates(a: string, b: string): number {
  const x = toEpochDay(a);
  const y = toEpochDay(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

export function isBefore(a: string, b: string): boolean {
  return compareDates(a, b) < 0;
}

export function isAfter(a: string, b: string): boolean {
  return compareDates(a, b) > 0;
}

export function isSameOrBefore(a: string, b: string): boolean {
  return compareDates(a, b) <= 0;
}

export function isSameOrAfter(a: string, b: string): boolean {
  return compareDates(a, b) >= 0;
}

export function minDate(a: string, b: string): string {
  return compareDates(a, b) <= 0 ? a : b;
}

export function maxDate(a: string, b: string): string {
  return compareDates(a, b) >= 0 ? a : b;
}

/** Day of week, 0 = Sunday ... 6 = Saturday. */
export function weekday(date: string): number {
  // 1970-01-01 was a Thursday (4).
  return (((toEpochDay(date) + 4) % 7) + 7) % 7;
}
