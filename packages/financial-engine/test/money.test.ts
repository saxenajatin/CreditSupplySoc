import Decimal from 'decimal.js';
import fc from 'fast-check';
import {
  D,
  FinancialEngineError,
  allocateProportionally,
  check,
  checkInt,
  maxD,
  minD,
  nonNegative,
  percentOf,
  positive,
  roundTo,
  sum,
} from '../src';

const code = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    if (e instanceof FinancialEngineError) return e.code;
    throw e;
  }
  throw new Error('expected throw');
};

describe('D()', () => {
  it('accepts numeric strings and Decimals (including global Decimal instances)', () => {
    expect(D('1234.50').toFixed(2)).toBe('1234.50');
    expect(D(' -0.5 ').toString()).toBe('-0.5');
    expect(D('1e3').toString()).toBe('1000');
    expect(D(new Decimal('2.25')).toString()).toBe('2.25');
  });
  it('rejects numbers, garbage and non-finite values', () => {
    expect(code(() => D(12 as unknown as string))).toBe('MONEY.INVALID_DECIMAL');
    expect(code(() => D('abc'))).toBe('MONEY.INVALID_DECIMAL');
    expect(code(() => D(''))).toBe('MONEY.INVALID_DECIMAL');
    expect(code(() => D(new Decimal(Infinity)))).toBe('MONEY.INVALID_DECIMAL');
  });
  it('does not change global Decimal configuration', () => {
    expect(Decimal.precision).toBe(20);
    // 40 significant digits internally
    expect(D('1').div('3').toString().length).toBeGreaterThan(40);
  });
  it('FinancialEngineError carries code and details', () => {
    const e = new FinancialEngineError('X.Y', 'msg', { a: 1 });
    expect(e).toBeInstanceOf(Error);
    expect(e.code).toBe('X.Y');
    expect(e.details).toEqual({ a: 1 });
    expect(e.message).toBe('X.Y: msg');
    expect(code(() => check(false, 'A.B', 'm'))).toBe('A.B');
    expect(code(() => checkInt(1.5, 0, 'A.C', 'f'))).toBe('A.C');
  });
});

describe('roundTo', () => {
  const r = (v: string, mode: Parameters<typeof roundTo>[1]['mode'], unit: string) => roundTo(v, { mode, unit }).toString();
  it('rounds to paise with each mode', () => {
    expect(r('2.345', 'HALF_UP', '0.01')).toBe('2.35');
    expect(r('-2.345', 'HALF_UP', '0.01')).toBe('-2.35');
    expect(r('2.345', 'HALF_DOWN', '0.01')).toBe('2.34');
    expect(r('2.345', 'HALF_EVEN', '0.01')).toBe('2.34');
    expect(r('2.355', 'HALF_EVEN', '0.01')).toBe('2.36');
    expect(r('2.341', 'UP', '0.01')).toBe('2.35');
    expect(r('-2.341', 'UP', '0.01')).toBe('-2.35');
    expect(r('2.349', 'DOWN', '0.01')).toBe('2.34');
    expect(r('-2.341', 'CEIL', '0.01')).toBe('-2.34');
    expect(r('-2.341', 'FLOOR', '0.01')).toBe('-2.35');
  });
  it('rounds to rupee, 5 paise and 10 rupees', () => {
    expect(r('8884.01', 'UP', '1')).toBe('8885');
    expect(r('10.024', 'HALF_UP', '0.05')).toBe('10');
    expect(r('10.025', 'HALF_UP', '0.05')).toBe('10.05');
    expect(r('1234', 'HALF_UP', '10')).toBe('1230');
    expect(r('1235', 'HALF_UP', '10')).toBe('1240');
  });
  it('validates config', () => {
    expect(code(() => roundTo('1', { mode: 'HALF_UP', unit: '0' }))).toBe('MONEY.INVALID_ROUNDING');
    expect(code(() => roundTo('1', { mode: 'BANKER' as 'UP', unit: '1' }))).toBe('MONEY.INVALID_ROUNDING');
  });
});

describe('helpers', () => {
  it('sum / min / max / percentOf / validators', () => {
    expect(sum([]).toString()).toBe('0');
    expect(sum(['0.1', '0.2']).toString()).toBe('0.3');
    expect(maxD('1', '2').toString()).toBe('2');
    expect(minD('1', '2').toString()).toBe('1');
    expect(percentOf('2500', '18').toString()).toBe('450');
    expect(code(() => nonNegative('-1', 'X.NEG', 'f'))).toBe('X.NEG');
    expect(code(() => positive('0', 'X.POS', 'f'))).toBe('X.POS');
  });
});

describe('allocateProportionally', () => {
  const R = { mode: 'HALF_UP' as const, unit: '0.01' };
  it('100 split 1:1:1 -> 33.33, 33.33, 33.34 (residue to last)', () => {
    expect(allocateProportionally('100', ['1', '1', '1'], R).map((d) => d.toFixed(2))).toEqual(['33.33', '33.33', '33.34']);
  });
  it('residue to the largest weight', () => {
    // weights 1,2,1,1,1 (sum 6): 16.67, 33.33, 16.67, 16.67, 16.67 = 100.01 -> residue -0.01 goes to the largest (33.33 -> 33.32)
    expect(allocateProportionally('100', ['1', '2', '1', '1', '1'], R, 'LARGEST').map((d) => d.toFixed(2))).toEqual([
      '16.67',
      '33.32',
      '16.67',
      '16.67',
      '16.67',
    ]);
    expect(allocateProportionally('100', ['1', '1', '1'], R, 'LARGEST').map((d) => d.toFixed(2))).toEqual(['33.34', '33.33', '33.33']);
  });
  it('validates weights', () => {
    expect(code(() => allocateProportionally('1', [], R))).toBe('MONEY.INVALID_ALLOCATION');
    expect(code(() => allocateProportionally('1', ['0', '0'], R))).toBe('MONEY.INVALID_ALLOCATION');
    expect(code(() => allocateProportionally('1', ['-1', '2'], R))).toBe('MONEY.INVALID_ALLOCATION');
  });
  it('property: parts always sum exactly to the total', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 100_000_000 }),
        fc.array(fc.integer({ min: 0, max: 1_000_000 }), { minLength: 1, maxLength: 20 }).filter((w) => w.some((x) => x > 0)),
        fc.constantFrom<'LAST' | 'LARGEST'>('LAST', 'LARGEST'),
        (paise, weights, to) => {
          const total = D(String(paise)).div(100);
          const parts = allocateProportionally(total, weights.map(String), R, to);
          expect(sum(parts).eq(total)).toBe(true);
          expect(parts).toHaveLength(weights.length);
        },
      ),
    );
  });
});
