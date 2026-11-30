import { describe, expect, it } from 'vitest';
import { addAmounts, fromPaise, multiplyAmount, toPaise } from './money';

describe('exact money helpers', () => {
  it('adds without floating point error', () => {
    expect(addAmounts('0.10', '0.20')).toBe('0.30');
    expect(addAmounts('99999999999999.99', '0.01')).toBe('100000000000000.00');
  });
  it('multiplies share face value by count', () => {
    expect(multiplyAmount('100.00', 5)).toBe('500.00');
    expect(multiplyAmount('10.5', 3)).toBe('31.50');
  });
  it('round-trips paise', () => {
    expect(fromPaise(toPaise('-12.3'))).toBe('-12.30');
    expect(() => toPaise('1.234')).toThrow();
  });
});
