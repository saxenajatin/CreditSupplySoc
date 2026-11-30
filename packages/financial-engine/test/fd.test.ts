import fc from 'fast-check';
import {
  FdInput,
  FdPrematureClosureInput,
  FinancialEngineError,
  computeFd,
  computeFdPrematureClosure,
  computeFdRenewal,
  computeTds,
  fdMaturityDate,
  generateFdPayoutSchedule,
  sum,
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
const base: FdInput = {
  principal: '100000',
  annualRatePercent: '7',
  startDate: '2025-04-01',
  tenure: { months: 12, days: 0 },
  interestType: 'CUMULATIVE',
  method: 'COMPOUND',
  compoundingFrequency: 'QUARTERLY',
  basis: 'ACT_365F',
  rounding: R2,
};

describe('FD tenure', () => {
  it('months + days with month-end clamping, or explicit date', () => {
    expect(fdMaturityDate('2025-01-31', { months: 1, days: 10 })).toBe('2025-03-10'); // 28 Feb + 10 days
    expect(fdMaturityDate('2025-01-01', { maturityDate: '2025-06-30' })).toBe('2025-06-30');
    expect(code(() => fdMaturityDate('2025-01-01', { months: 0, days: 0 }))).toBe('FD.INVALID_TENURE');
    expect(code(() => fdMaturityDate('2025-01-01', { months: -1, days: 0 }))).toBe('FD.INVALID_TENURE');
  });
});

describe('FD cumulative', () => {
  it('100000 @ 7% quarterly compounding, 1 year = 107185.90', () => {
    // 100000 x 1.0175^4 = 107185.903128906...
    const r = computeFd(base);
    expect(r.maturityDate).toBe('2026-04-01');
    expect(r.totalInterest.toFixed(2)).toBe('7185.90');
    expect(r.maturityAmount.toFixed(2)).toBe('107185.90');
    expect(r.payouts).toEqual([]);
  });
  it('simple interest, non-leap and leap periods, ACT_365F vs ACT_ACT', () => {
    expect(computeFd({ ...base, method: 'SIMPLE' }).totalInterest.toFixed(2)).toBe('7000.00');
    // 2023-04-01 -> 2024-04-01 = 366 days: 7000 x 366/365 = 7019.178 -> 7019.18
    const leap = { ...base, method: 'SIMPLE' as const, startDate: '2023-04-01' };
    expect(computeFd(leap).totalInterest.toFixed(2)).toBe('7019.18');
    // ACT_ACT: 7000 x (275/365 + 91/366) = 7014.4098 -> 7014.41
    expect(computeFd({ ...leap, basis: 'ACT_ACT' }).totalInterest.toFixed(2)).toBe('7014.41');
  });
  it('validation', () => {
    expect(code(() => computeFd({ ...base, method: undefined }))).toBe('FD.INVALID_INTEREST_METHOD');
    expect(code(() => computeFd({ ...base, compoundingFrequency: undefined }))).toBe('FD.COMPOUNDING_FREQUENCY_REQUIRED');
    expect(code(() => computeFd({ ...base, principal: '0' }))).toBe('FD.INVALID_PRINCIPAL');
    expect(code(() => computeFd({ ...base, interestType: 'X' as 'CUMULATIVE' }))).toBe('FD.INVALID_INTEREST_TYPE');
  });
});

describe('FD non-cumulative payouts', () => {
  const nc: FdInput = { ...base, interestType: 'NON_CUMULATIVE', method: undefined, payoutFrequency: 'QUARTERLY' };
  it('quarterly, day-count: 91/92/92/90 days of 365', () => {
    // 100000 x 7% x 91/365 = 1745.205 -> 1745.21; 92 days -> 1764.38 (x2); 90 days -> 1726.03. Total 7000.00
    const r = computeFd(nc);
    expect(r.payouts.map((p) => [p.date, p.interest.toFixed(2)])).toEqual([
      ['2025-07-01', '1745.21'],
      ['2025-10-01', '1764.38'],
      ['2026-01-01', '1764.38'],
      ['2026-04-01', '1726.03'],
    ]);
    expect(r.totalInterest.toFixed(2)).toBe('7000.00');
    expect(r.maturityAmount.toFixed(2)).toBe('101726.03');
  });
  it('monthly PERIODIC: last payout absorbs rounding', () => {
    // 100000 x 7% / 12 = 583.333.. -> 583.33 x 11 = 6416.63; total 7000.00 -> last = 583.37
    const r = computeFd({ ...nc, payoutFrequency: 'MONTHLY', payoutInterestMethod: 'PERIODIC' });
    expect(r.payouts).toHaveLength(12);
    expect(r.payouts[0].interest.toFixed(2)).toBe('583.33');
    expect(r.payouts[11].interest.toFixed(2)).toBe('583.37');
    expect(sum(r.payouts.map((p) => p.interest)).toFixed(2)).toBe('7000.00');
  });
  it('broken final period and AT_MATURITY', () => {
    // 7 months, quarterly PERIODIC: 1750, 1750, then 1 Oct -> 1 Nov 31 days: 100000 x 7% x 31/365 = 594.52
    const r = computeFd({ ...nc, tenure: { months: 7, days: 0 }, payoutInterestMethod: 'PERIODIC' });
    expect(r.payouts.map((p) => p.interest.toFixed(2))).toEqual(['1750.00', '1750.00', '594.52']);
    expect(r.totalInterest.toFixed(2)).toBe('4094.52');
    const m = computeFd({ ...nc, payoutFrequency: 'AT_MATURITY' });
    expect(m.payouts).toHaveLength(1);
    expect(m.payouts[0].interest.toFixed(2)).toBe('7000.00');
  });
  it('validation', () => {
    expect(code(() => computeFd({ ...nc, payoutFrequency: undefined }))).toBe('FD.PAYOUT_FREQUENCY_REQUIRED');
    expect(
      code(() => generateFdPayoutSchedule({ principal: '1', annualRatePercent: '1', startDate: '2025-01-01', maturityDate: '2025-01-01', payoutFrequency: 'MONTHLY', basis: 'ACT_365F', rounding: R2 })),
    ).toBe('FD.INVALID_TENURE');
    expect(
      code(() => generateFdPayoutSchedule({ principal: '1', annualRatePercent: '1', startDate: '2025-01-01', maturityDate: '2025-03-01', payoutFrequency: 'MONTHLY', payoutInterestMethod: 'X' as 'PERIODIC', basis: 'ACT_365F', rounding: R2 })),
    ).toBe('FD.INVALID_PAYOUT_METHOD');
  });
  it('property: payouts always sum exactly to total interest', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1000, max: 100_000_000 }),
        fc.integer({ min: 0, max: 1500 }),
        fc.integer({ min: 1, max: 120 }),
        fc.integer({ min: 0, max: 30 }),
        fc.constantFrom('MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'YEARLY', 'AT_MATURITY') as fc.Arbitrary<'MONTHLY'>,
        fc.constantFrom('DAY_COUNT', 'PERIODIC') as fc.Arbitrary<'PERIODIC'>,
        fc.constantFrom('ACT_365F', 'ACT_ACT', '30_360', 'ACT_360') as fc.Arbitrary<'ACT_365F'>,
        (p, bp, months, days, freq, method, basis) => {
          const { payouts, totalInterest } = generateFdPayoutSchedule({
            principal: String(p),
            annualRatePercent: (bp / 100).toFixed(2),
            startDate: '2025-01-31',
            maturityDate: fdMaturityDate('2025-01-31', { months, days }),
            payoutFrequency: freq,
            payoutInterestMethod: method,
            basis,
            rounding: R2,
          });
          expect(sum(payouts.map((x) => x.interest)).eq(totalInterest)).toBe(true);
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe('FD premature closure', () => {
  const pc: FdPrematureClosureInput = {
    principal: '100000',
    startDate: '2025-01-01',
    closureDate: '2025-07-01', // 181 days
    contractedRatePercent: '7.5',
    method: 'SIMPLE',
    basis: 'ACT_365F',
    rounding: R2,
    rateForCompletedTenure: {
      type: 'SLABS',
      slabs: [
        { minDays: 7, ratePercent: '3.5' },
        { minDays: 46, ratePercent: '4.5' },
        { minDays: 180, ratePercent: '6' },
        { minDays: 365, ratePercent: '7.5' },
      ],
    },
    capAtContractedRate: true,
    penaltyPercent: '1',
    interestAlreadyPaid: '1849.32',
  };
  it('slab rate for 181 days (6%) - 1% penalty = 5%; net of interest already paid', () => {
    // 100000 x 5% x 181/365 = 2479.452 -> 2479.45; already paid 1849.32 -> net 630.13
    const r = computeFdPrematureClosure(pc);
    expect(r.completedDays).toBe(181);
    expect(r.completedMonths).toBe(6);
    expect(r.slabRatePercent.toString()).toBe('6');
    expect(r.applicableRatePercent.toString()).toBe('5');
    expect(r.interest.toFixed(2)).toBe('2479.45');
    expect(r.netInterestPayable.toFixed(2)).toBe('630.13');
    expect(r.excessInterestRecovery.toFixed(2)).toBe('0.00');
    expect(r.payable.toFixed(2)).toBe('100630.13');
  });
  it('recovers excess interest already paid out', () => {
    const r = computeFdPrematureClosure({ ...pc, interestAlreadyPaid: '3000' });
    expect(r.excessInterestRecovery.toFixed(2)).toBe('520.55');
    expect(r.payable.toFixed(2)).toBe('99479.45');
  });
  it('cap at contracted rate, floor at zero, minimum days, below first slab, lookup function, compound', () => {
    const slab8 = { type: 'SLABS' as const, slabs: [{ minDays: 0, ratePercent: '8' }] };
    expect(computeFdPrematureClosure({ ...pc, rateForCompletedTenure: slab8 }).applicableRatePercent.toString()).toBe('6.5');
    expect(computeFdPrematureClosure({ ...pc, rateForCompletedTenure: slab8, capAtContractedRate: false }).applicableRatePercent.toString()).toBe('7');
    expect(computeFdPrematureClosure({ ...pc, penaltyPercent: '9' }).applicableRatePercent.toString()).toBe('0');
    expect(computeFdPrematureClosure({ ...pc, closureDate: '2025-01-05', interestAlreadyPaid: '0' }).interest.toFixed(2)).toBe('0.00');
    expect(computeFdPrematureClosure({ ...pc, closureDate: '2025-01-20', minimumDaysForInterest: 30 }).applicableRatePercent.toString()).toBe('0');
    const lookup = computeFdPrematureClosure({
      ...pc,
      rateForCompletedTenure: { type: 'LOOKUP', lookup: ({ months }) => (months >= 6 ? '6.25' : '4') },
    });
    expect(lookup.applicableRatePercent.toString()).toBe('5.25');
    // Cumulative FD closed after exactly 2 quarters at 5% quarterly: 100000 x (1.0125^2 - 1) = 2515.625 -> 2515.63
    const comp = computeFdPrematureClosure({ ...pc, method: 'COMPOUND', compoundingFrequency: 'QUARTERLY', interestAlreadyPaid: '0' });
    expect(comp.interest.toFixed(2)).toBe('2515.63');
  });
  it('validation', () => {
    expect(code(() => computeFdPrematureClosure({ ...pc, closureDate: '2024-12-31' }))).toBe('FD.INVALID_CLOSURE_DATE');
    expect(code(() => computeFdPrematureClosure({ ...pc, rateForCompletedTenure: { type: 'X' } as never }))).toBe('FD.INVALID_SLAB');
    expect(code(() => computeFdPrematureClosure({ ...pc, rateForCompletedTenure: { type: 'SLABS', slabs: [{ minDays: -1, ratePercent: '1' }] } }))).toBe('FD.INVALID_SLAB');
  });
});

describe('TDS', () => {
  const t = {
    interestThisFy: '45000',
    alreadyDeductedThisFy: '0',
    thresholdAmount: '40000',
    ratePercent: '10',
    noPanRatePercent: '20',
    panAvailable: true,
    exemptionDeclared: false,
    rounding: { mode: 'HALF_UP' as const, unit: '1' },
  };
  it('below / at threshold -> no TDS (threshold must be EXCEEDED)', () => {
    expect(computeTds({ ...t, interestThisFy: '39000' }).tdsAmount.toString()).toBe('0');
    const at = computeTds({ ...t, interestThisFy: '40000' });
    expect(at.thresholdExceeded).toBe(false);
    expect(at.tdsAmount.toString()).toBe('0');
  });
  it('above threshold: tax on the whole FY interest minus already deducted', () => {
    expect(computeTds(t).tdsAmount.toString()).toBe('4500');
    expect(computeTds({ ...t, alreadyDeductedThisFy: '1000' }).tdsAmount.toString()).toBe('3500');
    expect(computeTds({ ...t, alreadyDeductedThisFy: '5000' }).tdsAmount.toString()).toBe('0');
  });
  it('no PAN -> higher rate; exemption (15G/15H) -> zero; rupee rounding', () => {
    expect(computeTds({ ...t, panAvailable: false }).tdsAmount.toString()).toBe('9000');
    const ex = computeTds({ ...t, exemptionDeclared: true });
    expect(ex.tdsAmount.toString()).toBe('0');
    expect(ex.applicableRatePercent.toString()).toBe('0');
    expect(ex.thresholdExceeded).toBe(true);
    // 45005.50 x 10% = 4500.55 -> 4501
    expect(computeTds({ ...t, interestThisFy: '45005.50' }).tdsAmount.toString()).toBe('4501');
    expect(code(() => computeTds({ ...t, interestThisFy: '-1' }))).toBe('FD.INVALID_TDS');
  });
});

describe('FD renewal', () => {
  it('principal only vs principal + interest (net of TDS)', () => {
    const a = computeFdRenewal({ maturedPrincipal: '100000', interest: '7185.90', tds: '718.59', mode: 'PRINCIPAL_ONLY' });
    expect([a.renewalPrincipal.toFixed(2), a.payoutAmount.toFixed(2)]).toEqual(['100000.00', '6467.31']);
    const b = computeFdRenewal({ maturedPrincipal: '100000', interest: '7185.90', tds: '718.59', mode: 'PRINCIPAL_PLUS_INTEREST' });
    expect([b.renewalPrincipal.toFixed(2), b.payoutAmount.toFixed(2)]).toEqual(['106467.31', '0.00']);
    expect(computeFdRenewal({ maturedPrincipal: '1000', interest: '10', mode: 'PRINCIPAL_PLUS_INTEREST' }).renewalPrincipal.toString()).toBe('1010');
    expect(code(() => computeFdRenewal({ maturedPrincipal: '1000', interest: '10', tds: '11', mode: 'PRINCIPAL_ONLY' }))).toBe('FD.INVALID_RENEWAL');
    expect(code(() => computeFdRenewal({ maturedPrincipal: '1000', interest: '10', mode: 'X' as 'PRINCIPAL_ONLY' }))).toBe('FD.INVALID_RENEWAL');
  });
});
