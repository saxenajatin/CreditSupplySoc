import {
  BusinessCalendar,
  FinancialEngineError,
  adjustDate,
  isWorkingDay,
  nextWorkingDay,
  previousWorkingDay,
  workingDaysBetween,
} from '../src';

const code = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    return (e as FinancialEngineError).code;
  }
  throw new Error('expected throw');
};

// 2025-03-14 is a Friday (Holi), 2025-03-16 a Sunday, 2025-03-22 a Saturday.
const cal: BusinessCalendar = { weeklyOffDays: [0], holidays: ['2025-03-14'], extraWorkingDays: ['2025-03-23'] };

describe('calendar', () => {
  it('isWorkingDay honours weekly offs, holidays and extra working days', () => {
    expect(isWorkingDay('2025-03-13', cal)).toBe(true);
    expect(isWorkingDay('2025-03-14', cal)).toBe(false);
    expect(isWorkingDay('2025-03-16', cal)).toBe(false);
    expect(isWorkingDay('2025-03-23', cal)).toBe(true); // Sunday made working
  });
  it('next / previous working day', () => {
    expect(nextWorkingDay('2025-03-14', cal)).toBe('2025-03-15');
    expect(previousWorkingDay('2025-03-16', cal)).toBe('2025-03-15');
    expect(nextWorkingDay('2025-03-13', cal)).toBe('2025-03-13');
  });
  it('adjustDate rules incl. MODIFIED_FOLLOWING across month end', () => {
    const satSun: BusinessCalendar = { weeklyOffDays: [0, 6], holidays: [] };
    // 2025-05-31 is a Saturday; next working day is Mon 2025-06-02 (next month) -> previous Fri 2025-05-30.
    expect(adjustDate('2025-05-31', 'MODIFIED_FOLLOWING', satSun)).toBe('2025-05-30');
    // 2025-05-17 Saturday -> Monday 19th (same month).
    expect(adjustDate('2025-05-17', 'MODIFIED_FOLLOWING', satSun)).toBe('2025-05-19');
    expect(adjustDate('2025-05-31', 'NEXT', satSun)).toBe('2025-06-02');
    expect(adjustDate('2025-05-31', 'PREVIOUS', satSun)).toBe('2025-05-30');
    expect(adjustDate('2025-05-31', 'NONE', satSun)).toBe('2025-05-31');
    expect(code(() => adjustDate('2025-05-31', 'X' as 'NONE', satSun))).toBe('CALENDAR.INVALID_RULE');
  });
  it('workingDaysBetween counts (from, to]', () => {
    // Tue 11 .. Mon 17 March 2025: 14 holiday, 16 Sunday -> 11,12,13,15,17 = 5
    expect(workingDaysBetween('2025-03-10', '2025-03-17', cal)).toBe(5);
    expect(workingDaysBetween('2025-03-17', '2025-03-10', cal)).toBe(-5);
    expect(workingDaysBetween('2025-03-10', '2025-03-10', cal)).toBe(0);
  });
  it('validates the calendar and fails when no working day exists', () => {
    expect(code(() => isWorkingDay('2025-01-01', { weeklyOffDays: [7], holidays: [] }))).toBe('CALENDAR.INVALID');
    expect(code(() => isWorkingDay('2025-01-01', { weeklyOffDays: [], holidays: ['bad'] }))).toBe('DATE.INVALID');
    expect(code(() => isWorkingDay('2025-01-01', null as unknown as BusinessCalendar))).toBe('CALENDAR.INVALID');
    const never: BusinessCalendar = { weeklyOffDays: [0, 1, 2, 3, 4, 5, 6], holidays: [] };
    expect(code(() => nextWorkingDay('2025-01-01', never))).toBe('CALENDAR.NO_WORKING_DAY');
  });
});
