import {
  FinancialEngineError,
  SavingsInterestInput,
  checkMinimumBalance,
  checkWithdrawal,
  computeSavingsInterest,
  dailyClosingBalances,
} from '../src';

const code = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    return (e as FinancialEngineError).code;
  }
  throw new Error('expected throw');
};
const R2 = { mode: 'HALF_UP' as const, unit: '0.01' };
// Opening 10000; +5000 on 11 Jan; -3000 on 21 Jan.
const txns = [
  { date: '2025-01-11', amount: '5000' },
  { date: '2025-01-21', amount: '-3000' },
];
const base: SavingsInterestInput = {
  openingBalance: '10000',
  transactions: txns,
  fromDate: '2025-01-01',
  toDate: '2025-01-31',
  annualRatePercent: '4',
  method: 'DAILY_PRODUCT',
  basis: 'ACT_365F',
  rounding: R2,
};

describe('savings interest - daily product', () => {
  it('sum of daily closing balances x rate / 365', () => {
    // 10000 x 10 days + 15000 x 10 days + 12000 x 11 days = 382000; 382000 x 4% / 365 = 41.8630 -> 41.86
    const r = computeSavingsInterest(base);
    expect(r.product.toFixed(2)).toBe('382000.00');
    expect(r.interest.toFixed(2)).toBe('41.86');
    expect(r.interestToPost.toFixed(2)).toBe('41.86');
    expect(r.belowPostingThreshold).toBe(false);
  });
  it('minimum posting threshold', () => {
    const r = computeSavingsInterest({ ...base, minimumPostingAmount: '50' });
    expect(r.belowPostingThreshold).toBe(true);
    expect(r.interestToPost.toFixed(2)).toBe('0.00');
  });
  it('overdrawn days earn nothing; transactions after the period are ignored', () => {
    const r = computeSavingsInterest({
      ...base,
      openingBalance: '-100',
      transactions: [{ date: '2025-01-31', amount: '36600' }, { date: '2025-02-05', amount: '1' }],
    });
    // only 31 Jan with 36500: 36500 x 4% / 365 = 4.00
    expect(r.interest.toFixed(2)).toBe('4.00');
  });
  it('validation', () => {
    expect(code(() => computeSavingsInterest({ ...base, basis: undefined }))).toBe('SAVINGS.BASIS_REQUIRED');
    expect(code(() => computeSavingsInterest({ ...base, transactions: [{ date: '2024-12-31', amount: '1' }] }))).toBe('SAVINGS.TRANSACTION_BEFORE_PERIOD');
    expect(code(() => computeSavingsInterest({ ...base, toDate: '2024-12-01' }))).toBe('SAVINGS.INVALID_PERIOD');
    expect(code(() => computeSavingsInterest({ ...base, method: 'X' as 'DAILY_PRODUCT' }))).toBe('SAVINGS.INVALID_METHOD');
  });
});

describe('savings interest - minimum balance 10th to month end', () => {
  const mb: SavingsInterestInput = { ...base, method: 'MIN_BALANCE_MONTHLY', basis: undefined, minBalanceFromDay: 10 };
  it('ignores dips before the 10th', () => {
    // dip to 1000 on 5-8 Jan is before the 10th; lowest from 10 Jan to 31 Jan = 10000 -> 10000 x 4% / 12 = 33.33
    const r = computeSavingsInterest({
      ...mb,
      transactions: [{ date: '2025-01-05', amount: '-9000' }, { date: '2025-01-09', amount: '9000' }],
    });
    expect(r.months).toHaveLength(1);
    expect(r.months[0].minBalance.toFixed(2)).toBe('10000.00');
    expect(r.interest.toFixed(2)).toBe('33.33');
  });
  it('two months; Feb lowest after a withdrawal on the 20th', () => {
    // Jan min 10000 -> 33.333..; Feb: 12000 until 19th then 2000 -> 2000 x 4%/12 = 6.666.. ; total 40.00
    const r = computeSavingsInterest({
      ...mb,
      openingBalance: '10000',
      transactions: [{ date: '2025-02-01', amount: '2000' }, { date: '2025-02-20', amount: '-10000' }],
      toDate: '2025-02-28',
    });
    expect(r.months.map((m) => [m.month, m.minBalance.toFixed(0)])).toEqual([
      ['2025-01', '10000'],
      ['2025-02', '2000'],
    ]);
    expect(r.interest.toFixed(2)).toBe('40.00');
  });
  it('from-day clamps to month length; period ending before the window gives no month', () => {
    expect(computeSavingsInterest({ ...mb, minBalanceFromDay: 31, fromDate: '2025-02-01', toDate: '2025-02-28', transactions: [] }).months).toHaveLength(1);
    expect(computeSavingsInterest({ ...mb, toDate: '2025-01-05', transactions: [] }).interest.toFixed(2)).toBe('0.00');
    expect(code(() => computeSavingsInterest({ ...mb, minBalanceFromDay: 32 }))).toBe('SAVINGS.INVALID_MIN_BALANCE_DAY');
    expect(code(() => computeSavingsInterest({ ...mb, minBalanceFromDay: undefined }))).toBe('SAVINGS.INVALID_MIN_BALANCE_DAY');
  });
});

describe('minimum balance checks', () => {
  it('ANY_DAY vs AVERAGE', () => {
    const input = { openingBalance: '10000', transactions: txns, fromDate: '2025-01-01', toDate: '2025-01-31', minimumBalance: '11000' };
    const any = checkMinimumBalance({ ...input, mode: 'ANY_DAY' });
    expect(any.breached).toBe(true);
    expect(any.breachDates).toHaveLength(10);
    expect(any.lowestBalance.toFixed(0)).toBe('10000');
    // average = 382000 / 31 = 12322.58
    const avg = checkMinimumBalance({ ...input, mode: 'AVERAGE' });
    expect(avg.averageBalance.toFixed(2)).toBe('12322.58');
    expect(avg.breached).toBe(false);
    expect(code(() => checkMinimumBalance({ ...input, mode: 'X' as 'AVERAGE' }))).toBe('SAVINGS.INVALID_MODE');
  });
  it('withdrawal check', () => {
    const r = checkWithdrawal('5000', '4500', '1000');
    expect(r.allowed).toBe(false);
    expect(r.shortfall.toFixed(0)).toBe('500');
    expect(checkWithdrawal('5000', '4000', '1000').allowed).toBe(true);
  });
  it('daily closing balances include same-day netting', () => {
    const d = dailyClosingBalances('0', [{ date: '2025-01-02', amount: '5' }, { date: '2025-01-02', amount: '-2' }], '2025-01-01', '2025-01-03');
    expect(d.map((x) => x.balance.toString())).toEqual(['0', '3', '3']);
  });
});
