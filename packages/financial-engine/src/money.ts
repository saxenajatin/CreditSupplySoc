import Decimal from 'decimal.js';
import { check, fail } from './errors';

/**
 * Private Decimal constructor: 40 significant digits, ROUND_HALF_UP for intermediate
 * operations. Cloned so the global `Decimal` configuration of the host app is untouched.
 */
export const Dec: Decimal.Constructor = Decimal.clone({
  precision: 40,
  rounding: Decimal.ROUND_HALF_UP,
  toExpNeg: -40,
  toExpPos: 40,
});

export type { Decimal };

/** Money, rate or amount input: a numeric string (e.g. "1234.50") or a Decimal instance. Never a JS number. */
export type DecimalInput = string | Decimal;

export type RoundingMode = 'HALF_UP' | 'HALF_EVEN' | 'HALF_DOWN' | 'UP' | 'DOWN' | 'CEIL' | 'FLOOR';

/** Rounding: mode + unit, e.g. { mode: 'HALF_UP', unit: '0.01' } (paise) or { mode: 'UP', unit: '1' } (rupee). */
export interface RoundingConfig {
  mode: RoundingMode;
  /** Positive rounding step: '0.01', '1', '0.05', '10', ... */
  unit: string;
}

const NUMERIC = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;

/** Converts a DecimalInput to an engine Decimal. Throws MONEY.INVALID_DECIMAL on anything else (including JS numbers). */
export function D(value: DecimalInput): Decimal {
  if (typeof value === 'string') {
    const t = value.trim();
    if (!NUMERIC.test(t)) fail('MONEY.INVALID_DECIMAL', 'value is not a numeric string', { value });
    return new Dec(t);
  }
  if (Decimal.isDecimal(value)) {
    if (!value.isFinite()) fail('MONEY.INVALID_DECIMAL', 'value is not finite', { value: value.toString() });
    return new Dec(value);
  }
  return fail('MONEY.INVALID_DECIMAL', 'value must be a numeric string or Decimal', { type: typeof value });
}

export const ZERO: Decimal = new Dec(0);
export const ONE: Decimal = new Dec(1);
export const HUNDRED: Decimal = new Dec(100);

const MODES: Record<RoundingMode, Decimal.Rounding> = {
  UP: Decimal.ROUND_UP,
  DOWN: Decimal.ROUND_DOWN,
  CEIL: Decimal.ROUND_CEIL,
  FLOOR: Decimal.ROUND_FLOOR,
  HALF_UP: Decimal.ROUND_HALF_UP,
  HALF_DOWN: Decimal.ROUND_HALF_DOWN,
  HALF_EVEN: Decimal.ROUND_HALF_EVEN,
};

/** Validates a rounding config and returns its unit as Decimal. */
export function roundingUnit(cfg: RoundingConfig): Decimal {
  check(cfg && MODES[cfg.mode] !== undefined, 'MONEY.INVALID_ROUNDING', 'unknown rounding mode', { cfg });
  const unit = D(cfg.unit);
  check(unit.gt(0), 'MONEY.INVALID_ROUNDING', 'rounding unit must be > 0', { unit: cfg.unit });
  return unit;
}

/**
 * Rounds `value` to a multiple of `cfg.unit` using `cfg.mode`.
 * UP = away from zero, DOWN = towards zero, CEIL = towards +inf, FLOOR = towards -inf, HALF_* = nearest with tie rule.
 */
export function roundTo(value: DecimalInput, cfg: RoundingConfig): Decimal {
  const unit = roundingUnit(cfg);
  return D(value).div(unit).toDecimalPlaces(0, MODES[cfg.mode]).mul(unit);
}

/** Exact sum of values (0 for an empty list). */
export function sum(values: readonly DecimalInput[]): Decimal {
  return values.reduce<Decimal>((acc, v) => acc.plus(D(v)), ZERO);
}

export function maxD(a: DecimalInput, b: DecimalInput): Decimal {
  return Dec.max(D(a), D(b));
}

export function minD(a: DecimalInput, b: DecimalInput): Decimal {
  return Dec.min(D(a), D(b));
}

/** `amount * percent / 100` (unrounded). */
export function percentOf(amount: DecimalInput, percent: DecimalInput): Decimal {
  return D(amount).mul(D(percent)).div(HUNDRED);
}

/** Validates value >= 0 and returns it as Decimal. */
export function nonNegative(value: DecimalInput, code: string, field: string): Decimal {
  const d = D(value);
  check(d.gte(0), code, `${field} must be >= 0`, { field, value: d.toString() });
  return d;
}

/** Validates value > 0 and returns it as Decimal. */
export function positive(value: DecimalInput, code: string, field: string): Decimal {
  const d = D(value);
  check(d.gt(0), code, `${field} must be > 0`, { field, value: d.toString() });
  return d;
}

/**
 * Splits `total` into parts proportional to `weights`, each rounded per `rounding`,
 * so that the parts sum EXACTLY to `total`. The rounding residue goes to the last part
 * (`residueTo: 'LAST'`) or to the part with the largest weight (`'LARGEST'`, first one on ties).
 * `total` should itself be a multiple of the rounding unit for all parts to stay on-unit.
 */
export function allocateProportionally(
  total: DecimalInput,
  weights: readonly DecimalInput[],
  rounding: RoundingConfig,
  residueTo: 'LAST' | 'LARGEST' = 'LAST',
): Decimal[] {
  const t = D(total);
  check(weights.length > 0, 'MONEY.INVALID_ALLOCATION', 'weights must not be empty');
  const w = weights.map((x) => nonNegative(x, 'MONEY.INVALID_ALLOCATION', 'weight'));
  const totalWeight = sum(w);
  check(totalWeight.gt(0), 'MONEY.INVALID_ALLOCATION', 'sum of weights must be > 0');
  const parts = w.map((x) => roundTo(t.mul(x).div(totalWeight), rounding));
  const residue = t.minus(sum(parts));
  let target = w.length - 1;
  if (residueTo === 'LARGEST') {
    target = 0;
    w.forEach((x, i) => {
      if (x.gt(w[target])) target = i;
    });
  }
  parts[target] = parts[target].plus(residue);
  return parts;
}
