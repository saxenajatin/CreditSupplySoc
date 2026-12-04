import { compareDates, daysBetween, daysInYear, formatIsoDate, parseIsoDate } from './dates';
import { check } from './errors';
import { D, Decimal, ZERO } from './money';

/**
 * Day-count bases:
 * - ACT_365F: actual days / 365 (also in leap years).
 * - ACT_360: actual days / 360.
 * - ACT_ACT: ISDA actual/actual - days falling in each calendar year divided by that year's length (365 or 366).
 * - 30_360: 30/360 bond basis (US): D1=31 -> 30; D2=31 -> 30 only if D1 >= 30. Fraction = days / 360.
 */
export type DayCountBasis = 'ACT_365F' | 'ACT_360' | 'ACT_ACT' | '30_360';

export const DAY_COUNT_BASES: readonly DayCountBasis[] = ['ACT_365F', 'ACT_360', 'ACT_ACT', '30_360'];

/** Day-count numerator for the basis (actual days, or 30/360 days). Requires from <= to. */
export function dayCount(from: string, to: string, basis: DayCountBasis): number {
  check(DAY_COUNT_BASES.includes(basis), 'DAYCOUNT.INVALID_BASIS', 'unknown basis', { basis });
  check(compareDates(from, to) <= 0, 'DAYCOUNT.INVALID_RANGE', 'from must be <= to', { from, to });
  if (basis === '30_360') {
    const a = parseIsoDate(from);
    const b = parseIsoDate(to);
    let d1 = a.day;
    let d2 = b.day;
    if (d1 === 31) d1 = 30;
    if (d2 === 31 && d1 >= 30) d2 = 30;
    return 360 * (b.year - a.year) + 30 * (b.month - a.month) + (d2 - d1);
  }
  return daysBetween(from, to);
}

/** Year fraction between two dates under the basis (exact Decimal). Requires from <= to. */
export function yearFraction(from: string, to: string, basis: DayCountBasis): Decimal {
  const days = dayCount(from, to, basis);
  if (basis === 'ACT_365F') return D(String(days)).div(365);
  if (basis === 'ACT_360' || basis === '30_360') return D(String(days)).div(360);
  // ACT_ACT (ISDA)
  let total = ZERO;
  const y1 = parseIsoDate(from).year;
  const y2 = parseIsoDate(to).year;
  for (let y = y1; y <= y2; y++) {
    const start = y === y1 ? from : formatIsoDate({ year: y, month: 1, day: 1 });
    const end = y === y2 ? to : formatIsoDate({ year: y + 1, month: 1, day: 1 });
    total = total.plus(D(String(daysBetween(start, end))).div(daysInYear(y)));
  }
  return total;
}
