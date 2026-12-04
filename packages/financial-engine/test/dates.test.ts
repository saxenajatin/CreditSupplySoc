import fc from 'fast-check';
import {
  FinancialEngineError,
  addDays,
  addMonths,
  addWeeks,
  addYears,
  compareDates,
  daysBetween,
  daysInMonth,
  daysInYear,
  endOfMonth,
  formatIsoDate,
  fromEpochDay,
  isAfter,
  isBefore,
  isEndOfMonth,
  isLeapYear,
  isSameOrAfter,
  isSameOrBefore,
  isValidIsoDate,
  maxDate,
  minDate,
  monthsBetween,
  parseIsoDate,
  startOfMonth,
  toEpochDay,
  weekday,
} from '../src';

const code = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    return (e as FinancialEngineError).code;
  }
  throw new Error('expected throw');
};

describe('dates', () => {
  it('parses and validates ISO dates', () => {
    expect(parseIsoDate('2024-02-29')).toEqual({ year: 2024, month: 2, day: 29 });
    expect(isValidIsoDate('2023-02-29')).toBe(false);
    expect(isValidIsoDate('2024-13-01')).toBe(false);
    expect(isValidIsoDate('2024-1-01')).toBe(false);
    expect(isValidIsoDate('2024-01-01T00:00:00Z')).toBe(false);
    expect(code(() => parseIsoDate(20240101 as unknown as string))).toBe('DATE.INVALID');
    expect(formatIsoDate({ year: 2025, month: 3, day: 7 })).toBe('2025-03-07');
  });
  it('leap years', () => {
    expect(isLeapYear(2024)).toBe(true);
    expect(isLeapYear(2023)).toBe(false);
    expect(isLeapYear(1900)).toBe(false);
    expect(isLeapYear(2000)).toBe(true);
    expect(daysInMonth(2024, 2)).toBe(29);
    expect(daysInYear(2024)).toBe(366);
  });
  it('addDays / addWeeks across month, year and leap day', () => {
    expect(addDays('2024-02-28', 1)).toBe('2024-02-29');
    expect(addDays('2023-02-28', 1)).toBe('2023-03-01');
    expect(addDays('2024-12-31', 1)).toBe('2025-01-01');
    expect(addDays('2025-01-01', -1)).toBe('2024-12-31');
    expect(addWeeks('2025-01-01', 2)).toBe('2025-01-15');
    expect(code(() => addDays('2025-01-01', 1.5))).toBe('DATE.INVALID_OFFSET');
    expect(code(() => addWeeks('2025-01-01', 0.5))).toBe('DATE.INVALID_OFFSET');
    expect(code(() => addYears('2025-01-01', 0.5))).toBe('DATE.INVALID_OFFSET');
    expect(code(() => addMonths('2025-01-01', 0.5))).toBe('DATE.INVALID_OFFSET');
    expect(code(() => fromEpochDay(0.5))).toBe('DATE.INVALID');
  });
  it('addMonths clamps to month end, optionally sticks to month end', () => {
    expect(addMonths('2024-01-31', 1)).toBe('2024-02-29');
    expect(addMonths('2023-01-31', 1)).toBe('2023-02-28');
    expect(addMonths('2024-03-31', -1)).toBe('2024-02-29');
    expect(addMonths('2024-04-30', 1)).toBe('2024-05-30');
    expect(addMonths('2024-04-30', 1, { stickToMonthEnd: true })).toBe('2024-05-31');
    expect(addMonths('2024-02-29', 1, { stickToMonthEnd: true })).toBe('2024-03-31');
    expect(addMonths('2024-02-28', 1, { stickToMonthEnd: true })).toBe('2024-03-28');
    expect(addYears('2024-02-29', 1)).toBe('2025-02-28');
    expect(addMonths('2025-11-15', 3)).toBe('2026-02-15');
  });
  it('daysBetween and monthsBetween (complete months)', () => {
    expect(daysBetween('2024-02-01', '2024-03-01')).toBe(29);
    expect(daysBetween('2024-03-01', '2024-02-01')).toBe(-29);
    expect(monthsBetween('2024-01-31', '2024-02-29')).toBe(1);
    expect(monthsBetween('2024-01-15', '2024-03-14')).toBe(1);
    expect(monthsBetween('2024-01-15', '2024-03-15')).toBe(2);
    expect(monthsBetween('2024-03-15', '2024-01-15')).toBe(-2);
    expect(monthsBetween('2025-01-10', '2026-01-10')).toBe(12);
  });
  it('month helpers, comparisons and weekday', () => {
    expect(endOfMonth('2024-02-10')).toBe('2024-02-29');
    expect(startOfMonth('2024-02-10')).toBe('2024-02-01');
    expect(isEndOfMonth('2024-02-29')).toBe(true);
    expect(isEndOfMonth('2023-02-27')).toBe(false);
    expect(compareDates('2025-01-01', '2025-01-02')).toBe(-1);
    expect(compareDates('2025-01-02', '2025-01-02')).toBe(0);
    expect(compareDates('2025-01-03', '2025-01-02')).toBe(1);
    expect(isBefore('2025-01-01', '2025-01-02')).toBe(true);
    expect(isAfter('2025-01-01', '2025-01-02')).toBe(false);
    expect(isSameOrBefore('2025-01-02', '2025-01-02')).toBe(true);
    expect(isSameOrAfter('2025-01-01', '2025-01-02')).toBe(false);
    expect(minDate('2025-01-01', '2024-01-01')).toBe('2024-01-01');
    expect(maxDate('2025-01-01', '2024-01-01')).toBe('2025-01-01');
    expect(weekday('2025-01-01')).toBe(3); // Wednesday
    expect(weekday('1969-12-28')).toBe(0); // Sunday before epoch
    expect(weekday('2024-02-29')).toBe(4); // Thursday
  });
  it('property: epoch day round-trip and addDays/daysBetween inverse', () => {
    fc.assert(
      fc.property(fc.integer({ min: -100_000, max: 100_000 }), fc.integer({ min: -2000, max: 2000 }), (n, k) => {
        const d = fromEpochDay(n);
        expect(toEpochDay(d)).toBe(n);
        expect(daysBetween(d, addDays(d, k))).toBe(k);
      }),
    );
  });
});
