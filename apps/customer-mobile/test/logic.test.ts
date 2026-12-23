import {
  daysBetween, digitsOnly, evenShares, minusMonths, nomineeShareTotal, parseDisplayDate, periodRange, requestTone, toDisplayDate, upcomingMaturities,
} from '../src/lib/logic';

describe('dates', () => {
  it('counts whole days across months and leap years', () => {
    expect(daysBetween('2026-12-04', '2026-12-04')).toBe(0);
    expect(daysBetween('2026-12-04', '2027-01-03')).toBe(30);
    expect(daysBetween('2028-02-28', '2028-03-01')).toBe(2);
    expect(daysBetween('2026-12-04', '2026-12-01')).toBe(-3);
  });

  it('steps back months clamped to the month end', () => {
    expect(minusMonths('2026-03-31', 1)).toBe('2026-02-28');
    expect(minusMonths('2028-03-31', 1)).toBe('2028-02-29');
    expect(minusMonths('2026-01-15', 3)).toBe('2025-10-15');
  });

  it('builds statement periods ending today', () => {
    expect(periodRange('month', '2026-12-04')).toEqual({ from: '2026-12-01', to: '2026-12-04' });
    expect(periodRange('3m', '2026-12-04')).toEqual({ from: '2026-09-05', to: '2026-12-04' });
    expect(periodRange('6m', '2026-12-04')).toEqual({ from: '2026-06-05', to: '2026-12-04' });
    // The financial year runs April to March.
    expect(periodRange('fy', '2026-12-04')).toEqual({ from: '2026-04-01', to: '2026-12-04' });
    expect(periodRange('fy', '2027-02-10')).toEqual({ from: '2026-04-01', to: '2027-02-10' });
    expect(periodRange('fy', '2026-04-01')).toEqual({ from: '2026-04-01', to: '2026-04-01' });
    // The whole previous financial year, whatever the day.
    expect(periodRange('lastFy', '2026-12-04')).toEqual({ from: '2025-04-01', to: '2026-03-31' });
    expect(periodRange('lastFy', '2027-03-31')).toEqual({ from: '2025-04-01', to: '2026-03-31' });
    expect(periodRange('lastFy', '2027-04-01')).toEqual({ from: '2026-04-01', to: '2027-03-31' });
  });

  it('reads DD/MM/YYYY input and rejects impossible dates', () => {
    expect(parseDisplayDate('05/03/1990')).toBe('1990-03-05');
    expect(parseDisplayDate('5-3-1990')).toBe('1990-03-05');
    expect(parseDisplayDate('૦૫/૦૩/૧૯૯૦')).toBe('1990-03-05');
    expect(parseDisplayDate('31/02/1990')).toBeNull();
    expect(parseDisplayDate('1990-03-05')).toBeNull();
    expect(toDisplayDate('1990-03-05')).toBe('05/03/1990');
    expect(toDisplayDate(null)).toBe('');
  });
});

describe('maturities', () => {
  const rd = [
    { id: 'r1', accountNo: 'RD1', status: 'ACTIVE', maturityDate: '2027-01-10', amount: '12345.67' },
    { id: 'r2', accountNo: 'RD2', status: 'ACTIVE', maturityDate: '2028-01-10', amount: '1.00' },
    { id: 'r3', accountNo: 'RD3', status: 'CLOSED', maturityDate: '2026-12-10', amount: '1.00' },
  ];
  const fd = [
    { id: 'f1', accountNo: 'FD1', status: 'MATURED', maturityDate: '2026-11-30', amount: '50000.00' },
    { id: 'f2', accountNo: 'FD2', status: 'ACTIVE', maturityDate: '2026-12-20', amount: '20000.00' },
  ];

  it('lists matured and soon-maturing deposits, earliest first, without closed ones', () => {
    const list = upcomingMaturities(rd, fd, '2026-12-04', 90);
    expect(list.map((m) => [m.id, m.type, m.daysLeft])).toEqual([['f1', 'FD', -4], ['f2', 'FD', 16], ['r1', 'RD', 37]]);
    // The amounts stay decimal strings.
    expect(list[2].amount).toBe('12345.67');
  });

  it('a wide window shows every open deposit', () => {
    expect(upcomingMaturities(rd, fd, '2026-12-04', 36500).map((m) => m.id)).toEqual(['f1', 'f2', 'r1', 'r2']);
  });
});

describe('nominee shares', () => {
  it('must total exactly 100 with decimal arithmetic', () => {
    expect(nomineeShareTotal(['33.34', '33.33', '33.33'])).toEqual({ total: '100.00', ok: true });
    // 0.1 + 0.2 style float errors cannot creep in.
    expect(nomineeShareTotal(['0.10', '0.20', '99.70'])).toEqual({ total: '100.00', ok: true });
    expect(nomineeShareTotal(['50', '40'])).toEqual({ total: '90.00', ok: false });
    expect(nomineeShareTotal(['50', 'abc', '50'])).toEqual({ total: '100.00', ok: true });
  });

  it('splits evenly with the remainder on the first nominee', () => {
    expect(evenShares(1)).toEqual(['100.00']);
    expect(evenShares(3)).toEqual(['33.34', '33.33', '33.33']);
    expect(evenShares(4)).toEqual(['25.00', '25.00', '25.00', '25.00']);
    expect(nomineeShareTotal(evenShares(7)).ok).toBe(true);
    expect(evenShares(0)).toEqual([]);
  });
});

describe('input and display helpers', () => {
  it('normalises Gujarati digits and strips other characters', () => {
    expect(digitsOnly('૯૮૭૬૫ ૪૩૨૧૦')).toBe('9876543210');
    expect(digitsOnly('+91-98765')).toBe('9198765');
  });

  it('colours request statuses', () => {
    expect(requestTone('OPEN')).toBe('amber');
    expect(requestTone('IN_PROGRESS')).toBe('blue');
    expect(requestTone('RESOLVED')).toBe('green');
    expect(requestTone('REJECTED')).toBe('red');
    expect(requestTone('CANCELLED')).toBe('slate');
  });
});
