import {
  CompoundingFrequency,
  FinancialEngineError,
  compoundAmount,
  monthsPerPeriod,
  periodicRate,
  periodsPerYear,
  simpleInterest,
  simpleInterestForYears,
} from '../src';

const code = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    return (e as FinancialEngineError).code;
  }
  throw new Error('expected throw');
};

describe('interest', () => {
  it('periodic helpers', () => {
    expect(periodsPerYear('QUARTERLY')).toBe(4);
    expect(monthsPerPeriod('HALF_YEARLY')).toBe(6);
    expect(periodicRate('12', 12).toString()).toBe('0.01');
    expect(code(() => monthsPerPeriod('WEEKLY' as CompoundingFrequency))).toBe('INTEREST.INVALID_FREQUENCY');
    expect(code(() => periodicRate('-1', 12))).toBe('INTEREST.INVALID_RATE');
    expect(code(() => periodicRate('1', 0))).toBe('INTEREST.INVALID_PERIODS');
  });
  it('simple interest', () => {
    // 10000 x 10% x 181/365 = 495.8904109...
    expect(simpleInterest('10000', '10', '2025-01-01', '2025-07-01', 'ACT_365F').toFixed(6)).toBe('495.890411');
    expect(simpleInterestForYears('1000', '6', '0.5').toString()).toBe('30');
  });
  it('compound: FD 100000 @ 7% quarterly for 1 year = 107185.90', () => {
    // 100000 x (1 + 0.07/4)^4 = 100000 x 1.0175^4 = 107185.903128906...
    const r = compoundAmount({ principal: '100000', annualRatePercent: '7', from: '2025-04-01', to: '2026-04-01', frequency: 'QUARTERLY', basis: 'ACT_365F' });
    expect(r.amount.toFixed(2)).toBe('107185.90');
    expect(r.wholePeriods).toBe(4);
    expect(r.brokenPeriodStart).toBe('2026-04-01');
  });
  it('compound with broken period (SIMPLE vs FRACTIONAL_COMPOUND)', () => {
    // 2025-04-01 -> 2026-05-16: 4 whole quarters to 2026-04-01, then 45 days.
    // SIMPLE: 107185.9031289 x (1 + 0.07 x 45/365) = 108110.932156
    const base = { principal: '100000', annualRatePercent: '7', from: '2025-04-01', to: '2026-05-16', frequency: 'QUARTERLY' as const, basis: 'ACT_365F' as const };
    expect(compoundAmount(base).amount.toFixed(6)).toBe('108110.932156');
    // FRACTIONAL: 100000 x 1.0175^(4 + 1/3 + (15/365) x 4) = 108115.429683
    const f = compoundAmount({ ...base, brokenPeriod: 'FRACTIONAL_COMPOUND' });
    expect(f.amount.toFixed(6)).toBe('108115.429683');
    expect(code(() => compoundAmount({ ...base, brokenPeriod: 'X' as 'SIMPLE' }))).toBe('INTEREST.INVALID_BROKEN_PERIOD');
    expect(code(() => compoundAmount({ ...base, from: '2026-06-01' }))).toBe('INTEREST.INVALID_RANGE');
  });
  it('zero-length compounding returns principal', () => {
    const r = compoundAmount({ principal: '500', annualRatePercent: '9', from: '2025-01-01', to: '2025-01-01', frequency: 'MONTHLY', basis: 'ACT_365F', brokenPeriod: 'FRACTIONAL_COMPOUND' });
    expect(r.interest.isZero()).toBe(true);
  });
});
