import { D, DayCountBasis, FinancialEngineError, dayCount, yearFraction } from '../src';

const code = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    return (e as FinancialEngineError).code;
  }
  throw new Error('expected throw');
};

describe('day count', () => {
  it('ACT_365F and ACT_360', () => {
    // 2024 is leap: 366 actual days
    expect(yearFraction('2024-01-01', '2025-01-01', 'ACT_365F').eq(D('366').div(365))).toBe(true);
    expect(yearFraction('2025-01-01', '2025-07-01', 'ACT_360').eq(D('181').div(360))).toBe(true);
  });
  it('ACT_ACT (ISDA) splits by calendar year', () => {
    // 2023-07-01 -> 2024-01-01 = 184 days of a 365 year; 2024-01-01 -> 2024-07-01 = 182 days of a 366 year
    const expected = D('184').div(365).plus(D('182').div(366));
    expect(yearFraction('2023-07-01', '2024-07-01', 'ACT_ACT').eq(expected)).toBe(true);
    expect(yearFraction('2024-01-01', '2025-01-01', 'ACT_ACT').toString()).toBe('1');
  });
  it('30/360 bond basis', () => {
    expect(dayCount('2024-01-31', '2024-03-31', '30_360')).toBe(60); // D1 31->30, D2 31->30
    expect(dayCount('2024-01-30', '2024-02-29', '30_360')).toBe(29);
    expect(dayCount('2024-01-15', '2024-03-31', '30_360')).toBe(76); // D2 stays 31 since D1 < 30
    expect(yearFraction('2025-01-10', '2026-01-10', '30_360').toString()).toBe('1');
  });
  it('validates', () => {
    expect(code(() => yearFraction('2025-02-01', '2025-01-01', 'ACT_365F'))).toBe('DAYCOUNT.INVALID_RANGE');
    expect(code(() => yearFraction('2025-01-01', '2025-02-01', 'ACT_999' as DayCountBasis))).toBe('DAYCOUNT.INVALID_BASIS');
  });
});
