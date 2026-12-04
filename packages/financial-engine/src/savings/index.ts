import { addDays, compareDates, daysInMonth, parseIsoDate } from '../dates';
import { DayCountBasis, yearFraction } from '../day-count';
import { check, checkInt, fail } from '../errors';
import {
  D,
  Decimal,
  DecimalInput,
  HUNDRED,
  RoundingConfig,
  ZERO,
  maxD,
  minD,
  nonNegative,
  roundTo,
  sum,
} from '../money';

/** Balance-changing transaction: positive amount = credit, negative = debit. */
export interface SavingsTransaction {
  date: string;
  amount: DecimalInput;
}

export interface DailyBalance {
  date: string;
  /** Closing balance of the day (after that day's transactions). */
  balance: Decimal;
}

/**
 * Closing balance for every day in [fromDate, toDate] (inclusive). `openingBalance` is the balance at the START of
 * fromDate. Transactions before fromDate throw SAVINGS.TRANSACTION_BEFORE_PERIOD; transactions after toDate are ignored.
 */
export function dailyClosingBalances(
  openingBalance: DecimalInput,
  transactions: readonly SavingsTransaction[],
  fromDate: string,
  toDate: string,
): DailyBalance[] {
  check(compareDates(fromDate, toDate) <= 0, 'SAVINGS.INVALID_PERIOD', 'fromDate must be <= toDate');
  const byDate = new Map<string, Decimal>();
  for (const t of transactions) {
    check(compareDates(t.date, fromDate) >= 0, 'SAVINGS.TRANSACTION_BEFORE_PERIOD', 'transaction before period', { date: t.date });
    if (compareDates(t.date, toDate) > 0) continue;
    byDate.set(t.date, (byDate.get(t.date) ?? ZERO).plus(D(t.amount)));
  }
  const out: DailyBalance[] = [];
  let bal = D(openingBalance);
  for (let d = fromDate; compareDates(d, toDate) <= 0; d = addDays(d, 1)) {
    const delta = byDate.get(d);
    if (delta) bal = bal.plus(delta);
    out.push({ date: d, balance: bal });
  }
  return out;
}

export interface SavingsInterestInput {
  openingBalance: DecimalInput;
  transactions: readonly SavingsTransaction[];
  /** Interest period, both ends inclusive. */
  fromDate: string;
  toDate: string;
  annualRatePercent: DecimalInput;
  /**
   * DAILY_PRODUCT: sum over days of closing balance x rate x (1 day year fraction under `basis`).
   * MIN_BALANCE_MONTHLY: for each calendar month, lowest closing balance between day `minBalanceFromDay` and month end
   * (clipped to the period) x rate / 12.
   */
  method: 'DAILY_PRODUCT' | 'MIN_BALANCE_MONTHLY';
  /** Required for DAILY_PRODUCT. */
  basis?: DayCountBasis;
  /** Required for MIN_BALANCE_MONTHLY, 1..31 (clamped to month length). */
  minBalanceFromDay?: number;
  rounding: RoundingConfig;
  /** If the rounded interest is below this, nothing is posted. */
  minimumPostingAmount?: DecimalInput;
}

export interface SavingsInterestResult {
  /** Rounded interest earned. */
  interest: Decimal;
  /** Interest to post (0 if below the posting threshold). */
  interestToPost: Decimal;
  belowPostingThreshold: boolean;
  /** Sum of daily closing balances (negative balances counted as 0). DAILY_PRODUCT only, else 0. */
  product: Decimal;
  /** Per-month breakdown for MIN_BALANCE_MONTHLY (empty otherwise). */
  months: { month: string; minBalance: Decimal; interest: Decimal }[];
}

/** Savings interest for a period. Negative (overdrawn) balances earn no interest. */
export function computeSavingsInterest(input: SavingsInterestInput): SavingsInterestResult {
  const rate = nonNegative(input.annualRatePercent, 'SAVINGS.INVALID_RATE', 'annualRatePercent');
  const days = dailyClosingBalances(input.openingBalance, input.transactions, input.fromDate, input.toDate);
  let raw = ZERO;
  let product = ZERO;
  const months: SavingsInterestResult['months'] = [];
  if (input.method === 'DAILY_PRODUCT') {
    check(input.basis !== undefined, 'SAVINGS.BASIS_REQUIRED', 'basis required for DAILY_PRODUCT');
    for (const d of days) {
      const b = maxD(d.balance, ZERO);
      product = product.plus(b);
      if (!b.isZero()) raw = raw.plus(b.mul(rate).div(HUNDRED).mul(yearFraction(d.date, addDays(d.date, 1), input.basis)));
    }
  } else if (input.method === 'MIN_BALANCE_MONTHLY') {
    checkInt(input.minBalanceFromDay, 1, 'SAVINGS.INVALID_MIN_BALANCE_DAY', 'minBalanceFromDay');
    check(input.minBalanceFromDay <= 31, 'SAVINGS.INVALID_MIN_BALANCE_DAY', 'minBalanceFromDay must be <= 31');
    const groups = new Map<string, DailyBalance[]>();
    for (const d of days) {
      const key = d.date.slice(0, 7);
      const p = parseIsoDate(d.date);
      if (p.day < Math.min(input.minBalanceFromDay, daysInMonth(p.year, p.month))) continue;
      const g = groups.get(key) ?? [];
      g.push(d);
      groups.set(key, g);
    }
    for (const [month, list] of groups) {
      const minBal = list.reduce<Decimal>((m, d) => minD(m, d.balance), list[0].balance);
      const interest = maxD(minBal, ZERO).mul(rate).div(HUNDRED).div(12);
      months.push({ month, minBalance: minBal, interest });
      raw = raw.plus(interest);
    }
  } else {
    return fail('SAVINGS.INVALID_METHOD', 'unknown method', { method: input.method });
  }
  const interest = roundTo(raw, input.rounding);
  const threshold =
    input.minimumPostingAmount === undefined ? ZERO : nonNegative(input.minimumPostingAmount, 'SAVINGS.INVALID_THRESHOLD', 'minimumPostingAmount');
  const below = interest.lt(threshold);
  return { interest, interestToPost: below ? ZERO : interest, belowPostingThreshold: below, product, months };
}

export interface MinimumBalanceCheckInput {
  openingBalance: DecimalInput;
  transactions: readonly SavingsTransaction[];
  fromDate: string;
  toDate: string;
  minimumBalance: DecimalInput;
  /** ANY_DAY: breached if any closing balance < minimum. AVERAGE: breached if the average daily balance < minimum. */
  mode: 'ANY_DAY' | 'AVERAGE';
}

export interface MinimumBalanceCheckResult {
  breached: boolean;
  lowestBalance: Decimal;
  /** Average daily closing balance (unrounded). */
  averageBalance: Decimal;
  /** Days whose closing balance was below the minimum. */
  breachDates: string[];
}

/** Minimum-balance breach check for a period. */
export function checkMinimumBalance(input: MinimumBalanceCheckInput): MinimumBalanceCheckResult {
  const min = nonNegative(input.minimumBalance, 'SAVINGS.INVALID_MIN_BALANCE', 'minimumBalance');
  const days = dailyClosingBalances(input.openingBalance, input.transactions, input.fromDate, input.toDate);
  const lowest = days.reduce<Decimal>((m, d) => minD(m, d.balance), days[0].balance);
  const average = sum(days.map((d) => d.balance)).div(days.length);
  const breachDates = days.filter((d) => d.balance.lt(min)).map((d) => d.date);
  let breached: boolean;
  if (input.mode === 'ANY_DAY') breached = breachDates.length > 0;
  else if (input.mode === 'AVERAGE') breached = average.lt(min);
  else return fail('SAVINGS.INVALID_MODE', 'unknown mode', { mode: input.mode });
  return { breached, lowestBalance: lowest, averageBalance: average, breachDates };
}

/** Whether a withdrawal keeps the balance at or above the minimum; `shortfall` is how much it would go below. */
export function checkWithdrawal(
  currentBalance: DecimalInput,
  withdrawalAmount: DecimalInput,
  minimumBalance: DecimalInput,
): { allowed: boolean; balanceAfter: Decimal; shortfall: Decimal } {
  const after = D(currentBalance).minus(nonNegative(withdrawalAmount, 'SAVINGS.INVALID_AMOUNT', 'withdrawalAmount'));
  const shortfall = maxD(D(minimumBalance).minus(after), ZERO);
  return { allowed: shortfall.isZero(), balanceAfter: after, shortfall };
}
