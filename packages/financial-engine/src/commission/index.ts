import { check, fail } from '../errors';
import { Decimal, DecimalInput, RoundingConfig, ZERO, maxD, minD, nonNegative, percentOf, roundTo, sum } from '../money';

export interface Collection {
  amount: DecimalInput;
  productCode?: string;
  /** Number of transactions this entry represents (default 1). */
  transactionCount?: number;
}

interface Caps {
  /** Minimum commission (applied only when the collection base is > 0). */
  min?: DecimalInput;
  max?: DecimalInput;
}

export interface CommissionSlab {
  /** Upper bound of the slab (inclusive); omit for the open-ended top slab. Slabs must be ascending. */
  upTo?: DecimalInput;
  ratePercent: DecimalInput;
}

/**
 * Commission rules:
 * - FIXED_PER_TRANSACTION: `amount` x number of transactions.
 * - PERCENT_OF_COLLECTION: `ratePercent` % of the total collection.
 * - PRODUCT_WISE: collections grouped by productCode, each group computed with `rules[code]` (or `defaultRule`).
 * - SLAB: FLAT = the whole amount at the rate of the slab the total falls in;
 *         INCREMENTAL = each slice of the amount at its own slab's rate (tax-bracket style).
 * All support optional min / max caps on the rule's result.
 */
export type CommissionRule =
  | (Caps & { type: 'FIXED_PER_TRANSACTION'; amount: DecimalInput })
  | (Caps & { type: 'PERCENT_OF_COLLECTION'; ratePercent: DecimalInput })
  | (Caps & { type: 'PRODUCT_WISE'; rules: Record<string, CommissionRule>; defaultRule?: CommissionRule })
  | (Caps & { type: 'SLAB'; mode: 'FLAT' | 'INCREMENTAL'; slabs: CommissionSlab[] });

export interface CommissionResult {
  /** Rounded commission. */
  commission: Decimal;
  totalCollection: Decimal;
  transactionCount: number;
  /** PRODUCT_WISE breakdown (unrounded per product). */
  byProduct: { productCode: string; collection: Decimal; commission: Decimal }[];
}

/** Computes agent/collector commission on a list of collections. */
export function computeCommission(
  collections: readonly Collection[],
  rule: CommissionRule,
  rounding: RoundingConfig,
): CommissionResult {
  const byProduct: CommissionResult['byProduct'] = [];
  const raw = evaluate(collections, rule, byProduct);
  return {
    commission: roundTo(raw, rounding),
    totalCollection: sum(collections.map((c) => nonNegative(c.amount, 'COMMISSION.INVALID_AMOUNT', 'amount'))),
    transactionCount: countTx(collections),
    byProduct,
  };
}

function countTx(collections: readonly Collection[]): number {
  return collections.reduce((n, c) => {
    const k = c.transactionCount ?? 1;
    check(Number.isInteger(k) && k >= 0, 'COMMISSION.INVALID_COUNT', 'transactionCount must be an integer >= 0');
    return n + k;
  }, 0);
}

function evaluate(collections: readonly Collection[], rule: CommissionRule, byProduct: CommissionResult['byProduct'] | null): Decimal {
  const base = sum(collections.map((c) => nonNegative(c.amount, 'COMMISSION.INVALID_AMOUNT', 'amount')));
  let value: Decimal;
  switch (rule.type) {
    case 'FIXED_PER_TRANSACTION':
      value = nonNegative(rule.amount, 'COMMISSION.INVALID_RULE', 'amount').mul(countTx(collections));
      break;
    case 'PERCENT_OF_COLLECTION':
      value = percentOf(base, nonNegative(rule.ratePercent, 'COMMISSION.INVALID_RULE', 'ratePercent'));
      break;
    case 'PRODUCT_WISE': {
      const groups = new Map<string, Collection[]>();
      for (const c of collections) {
        check(typeof c.productCode === 'string', 'COMMISSION.PRODUCT_CODE_REQUIRED', 'productCode required');
        groups.set(c.productCode, [...(groups.get(c.productCode) ?? []), c]);
      }
      value = ZERO;
      for (const [code, list] of groups) {
        const sub = rule.rules[code] ?? rule.defaultRule;
        if (!sub) return fail('COMMISSION.NO_RULE_FOR_PRODUCT', 'no rule for product', { code });
        const v = evaluate(list, sub, null);
        byProduct?.push({ productCode: code, collection: sum(list.map((c) => c.amount)), commission: v });
        value = value.plus(v);
      }
      break;
    }
    case 'SLAB':
      value = slabCommission(base, rule.slabs, rule.mode);
      break;
    default:
      return fail('COMMISSION.INVALID_RULE', 'unknown rule type', { rule });
  }
  if (base.gt(0) && rule.min !== undefined) value = maxD(value, nonNegative(rule.min, 'COMMISSION.INVALID_RULE', 'min'));
  if (rule.max !== undefined) value = minD(value, nonNegative(rule.max, 'COMMISSION.INVALID_RULE', 'max'));
  return value;
}

/** Slab commission on `amount` (unrounded). */
export function slabCommission(amount: DecimalInput, slabs: readonly CommissionSlab[], mode: 'FLAT' | 'INCREMENTAL'): Decimal {
  const a = nonNegative(amount, 'COMMISSION.INVALID_AMOUNT', 'amount');
  check(slabs.length > 0, 'COMMISSION.INVALID_SLABS', 'slabs required');
  const bounds = slabs.map((s, i) => {
    const last = i === slabs.length - 1;
    check(last || s.upTo !== undefined, 'COMMISSION.INVALID_SLABS', 'only the last slab may be open-ended');
    return {
      upTo: s.upTo === undefined ? null : nonNegative(s.upTo, 'COMMISSION.INVALID_SLABS', 'upTo'),
      rate: nonNegative(s.ratePercent, 'COMMISSION.INVALID_SLABS', 'ratePercent'),
    };
  });
  for (let i = 1; i < bounds.length; i++) {
    const prev = bounds[i - 1].upTo as Decimal;
    const cur = bounds[i].upTo;
    check(cur === null || cur.gt(prev), 'COMMISSION.INVALID_SLABS', 'slabs must be ascending');
  }
  if (mode === 'FLAT') {
    const slab = bounds.find((b) => b.upTo === null || a.lte(b.upTo));
    if (!slab) return fail('COMMISSION.AMOUNT_ABOVE_SLABS', 'amount exceeds the top slab', { amount: a.toString() });
    return percentOf(a, slab.rate);
  }
  if (mode !== 'INCREMENTAL') return fail('COMMISSION.INVALID_SLABS', 'unknown slab mode', { mode });
  let total = ZERO;
  let lower = ZERO;
  for (const b of bounds) {
    if (a.lte(lower)) break;
    const upper = b.upTo === null ? a : minD(a, b.upTo);
    total = total.plus(percentOf(upper.minus(lower), b.rate));
    lower = upper;
  }
  check(a.lte(lower), 'COMMISSION.AMOUNT_ABOVE_SLABS', 'amount exceeds the top slab');
  return total;
}
