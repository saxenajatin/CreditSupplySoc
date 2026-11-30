import { CommissionRule, FinancialEngineError, computeCommission, slabCommission } from '../src';

const code = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    return (e as FinancialEngineError).code;
  }
  throw new Error('expected throw');
};
const R2 = { mode: 'HALF_UP' as const, unit: '0.01' };
const slabs = [
  { upTo: '10000', ratePercent: '1' },
  { upTo: '50000', ratePercent: '1.5' },
  { ratePercent: '2' },
];

describe('commission', () => {
  it('fixed per transaction', () => {
    const r = computeCommission([{ amount: '100' }, { amount: '200', transactionCount: 2 }, { amount: '50' }], { type: 'FIXED_PER_TRANSACTION', amount: '5' }, R2);
    expect(r.commission.toFixed(2)).toBe('20.00');
    expect(r.transactionCount).toBe(4);
    expect(r.totalCollection.toFixed(2)).toBe('350.00');
  });
  it('percent of collection with min / max caps', () => {
    const c = [{ amount: '15000' }];
    expect(computeCommission(c, { type: 'PERCENT_OF_COLLECTION', ratePercent: '2' }, R2).commission.toFixed(2)).toBe('300.00');
    expect(computeCommission(c, { type: 'PERCENT_OF_COLLECTION', ratePercent: '2', max: '250' }, R2).commission.toFixed(2)).toBe('250.00');
    expect(computeCommission(c, { type: 'PERCENT_OF_COLLECTION', ratePercent: '2', min: '500' }, R2).commission.toFixed(2)).toBe('500.00');
    // min not applied when nothing was collected
    expect(computeCommission([], { type: 'PERCENT_OF_COLLECTION', ratePercent: '2', min: '500' }, R2).commission.toFixed(2)).toBe('0.00');
  });
  it('product-wise with nested rules and default', () => {
    const rule: CommissionRule = {
      type: 'PRODUCT_WISE',
      rules: { RD: { type: 'PERCENT_OF_COLLECTION', ratePercent: '2' }, LOAN: { type: 'FIXED_PER_TRANSACTION', amount: '10' } },
    };
    const col = [
      { amount: '1000', productCode: 'RD' },
      { amount: '2000', productCode: 'RD' },
      { amount: '5000', productCode: 'LOAN' },
    ];
    // RD: 3000 x 2% = 60; LOAN: 1 x 10 = 10
    const r = computeCommission(col, rule, R2);
    expect(r.commission.toFixed(2)).toBe('70.00');
    expect(r.byProduct.map((p) => [p.productCode, p.commission.toFixed(2)])).toEqual([
      ['RD', '60.00'],
      ['LOAN', '10.00'],
    ]);
    expect(code(() => computeCommission([{ amount: '1', productCode: 'SB' }], rule, R2))).toBe('COMMISSION.NO_RULE_FOR_PRODUCT');
    expect(computeCommission([{ amount: '1000', productCode: 'SB' }], { ...rule, defaultRule: { type: 'PERCENT_OF_COLLECTION', ratePercent: '0.5' } }, R2).commission.toFixed(2)).toBe('5.00');
    expect(code(() => computeCommission([{ amount: '1' }], rule, R2))).toBe('COMMISSION.PRODUCT_CODE_REQUIRED');
  });
  it('slabs: FLAT vs INCREMENTAL', () => {
    // 60000 FLAT: falls in top slab -> 60000 x 2% = 1200
    // 60000 INCREMENTAL: 10000 x 1% + 40000 x 1.5% + 10000 x 2% = 100 + 600 + 200 = 900
    expect(computeCommission([{ amount: '60000' }], { type: 'SLAB', mode: 'FLAT', slabs }, R2).commission.toFixed(2)).toBe('1200.00');
    expect(computeCommission([{ amount: '60000' }], { type: 'SLAB', mode: 'INCREMENTAL', slabs }, R2).commission.toFixed(2)).toBe('900.00');
    // Boundary is inclusive: 10000 is in the first slab
    expect(slabCommission('10000', slabs, 'FLAT').toString()).toBe('100');
    expect(slabCommission('10000', slabs, 'INCREMENTAL').toString()).toBe('100');
    // 30000: FLAT 450; INCREMENTAL 100 + 300 = 400
    expect(slabCommission('30000', slabs, 'FLAT').toString()).toBe('450');
    expect(slabCommission('30000', slabs, 'INCREMENTAL').toString()).toBe('400');
    expect(slabCommission('0', slabs, 'INCREMENTAL').toString()).toBe('0');
    expect(computeCommission([{ amount: '60000' }], { type: 'SLAB', mode: 'INCREMENTAL', slabs, max: '800' }, R2).commission.toFixed(2)).toBe('800.00');
  });
  it('slab validation', () => {
    const bounded = [{ upTo: '1000', ratePercent: '1' }];
    expect(code(() => slabCommission('2000', bounded, 'FLAT'))).toBe('COMMISSION.AMOUNT_ABOVE_SLABS');
    expect(code(() => slabCommission('2000', bounded, 'INCREMENTAL'))).toBe('COMMISSION.AMOUNT_ABOVE_SLABS');
    expect(code(() => slabCommission('1', [], 'FLAT'))).toBe('COMMISSION.INVALID_SLABS');
    expect(code(() => slabCommission('1', [{ ratePercent: '1' }, { upTo: '5', ratePercent: '1' }], 'FLAT'))).toBe('COMMISSION.INVALID_SLABS');
    expect(code(() => slabCommission('1', [{ upTo: '5', ratePercent: '1' }, { upTo: '5', ratePercent: '1' }], 'FLAT'))).toBe('COMMISSION.INVALID_SLABS');
    expect(code(() => slabCommission('1', slabs, 'X' as 'FLAT'))).toBe('COMMISSION.INVALID_SLABS');
    expect(code(() => computeCommission([{ amount: '1' }], { type: 'X' } as unknown as CommissionRule, R2))).toBe('COMMISSION.INVALID_RULE');
    expect(code(() => computeCommission([{ amount: '-1' }], { type: 'FIXED_PER_TRANSACTION', amount: '1' }, R2))).toBe('COMMISSION.INVALID_AMOUNT');
    expect(code(() => computeCommission([{ amount: '1', transactionCount: -1 }], { type: 'FIXED_PER_TRANSACTION', amount: '1' }, R2))).toBe('COMMISSION.INVALID_COUNT');
  });
});
