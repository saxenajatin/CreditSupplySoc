import { addDays, compareDates, daysBetween, parseIsoDate } from '../dates';
import { DayCountBasis, yearFraction } from '../day-count';
import { check, checkInt, fail } from '../errors';
import { D, Decimal, DecimalInput, HUNDRED, RoundingConfig, ZERO, minD, nonNegative, positive, roundTo, sum } from '../money';
import { LoanScheduleRow } from './schedule';

export type LoanComponent = 'PENAL' | 'CHARGES' | 'INTEREST' | 'PRINCIPAL';
export const LOAN_COMPONENTS: readonly LoanComponent[] = ['PENAL', 'CHARGES', 'INTEREST', 'PRINCIPAL'];

export interface AllocationResult {
  allocation: Record<LoanComponent, Decimal>;
  /** Amount left after all listed components are fully paid. */
  remaining: Decimal;
}

/**
 * Allocates `amount` to outstanding components in `order` (each component paid in full before the next).
 * Components missing from `order` receive nothing.
 */
export function allocateByOrder(
  amount: DecimalInput,
  outstanding: Partial<Record<LoanComponent, DecimalInput>>,
  order: readonly LoanComponent[],
): AllocationResult {
  validateOrder(order);
  let remaining = nonNegative(amount, 'LOAN.INVALID_AMOUNT', 'amount');
  const allocation: Record<LoanComponent, Decimal> = { PENAL: ZERO, CHARGES: ZERO, INTEREST: ZERO, PRINCIPAL: ZERO };
  for (const c of order) {
    const due = nonNegative(outstanding[c] ?? '0', 'LOAN.INVALID_AMOUNT', c);
    const pay = minD(due, remaining);
    allocation[c] = pay;
    remaining = remaining.minus(pay);
  }
  return { allocation, remaining };
}

function validateOrder(order: readonly LoanComponent[]): void {
  check(Array.isArray(order) && order.length > 0, 'LOAN.INVALID_ALLOCATION_ORDER', 'allocation order required');
  check(new Set(order).size === order.length, 'LOAN.INVALID_ALLOCATION_ORDER', 'duplicate component', { order });
  order.forEach((c) => check(LOAN_COMPONENTS.includes(c), 'LOAN.INVALID_ALLOCATION_ORDER', 'unknown component', { c }));
}

/**
 * Penal interest / charge on overdue installments. An installment attracts penal only if it is still unpaid after
 * dueDate + graceDays. Rate-based penal then accrues from `accrueFrom` (DUE_DATE = retrospectively from the due date,
 * GRACE_END = from the end of grace) until the day it is settled, on the unpaid principal
 * (RATE_ON_OVERDUE_PRINCIPAL) or unpaid principal + interest (RATE_ON_OVERDUE_INSTALLMENT).
 * FLAT_PER_INSTALLMENT charges `amount` once per such installment.
 */
export type PenalConfig =
  | { type: 'NONE' }
  | {
      type: 'RATE_ON_OVERDUE_PRINCIPAL' | 'RATE_ON_OVERDUE_INSTALLMENT';
      ratePercentPa: DecimalInput;
      basis: DayCountBasis;
      accrueFrom: 'DUE_DATE' | 'GRACE_END';
    }
  | { type: 'FLAT_PER_INSTALLMENT'; amount: DecimalInput };

export interface LoanOverdueConfig {
  graceDays: number;
  penal: PenalConfig;
  /** Component order for allocating payments, e.g. ['CHARGES','PENAL','INTEREST','PRINCIPAL']. */
  allocationOrder: LoanComponent[];
  /** Rounding of penal amounts. */
  rounding: RoundingConfig;
}

export interface LoanPayment {
  date: string;
  amount: DecimalInput;
}

export interface LoanCharge {
  date: string;
  amount: DecimalInput;
}

export interface LoanOverdueInput {
  schedule: readonly LoanScheduleRow[];
  payments: readonly LoanPayment[];
  /** Other charges (e.g. cheque bounce) levied on a date. */
  charges?: readonly LoanCharge[];
  asOfDate: string;
  config: LoanOverdueConfig;
}

export type LoanInstallmentStatus = 'PAID' | 'PARTIALLY_PAID' | 'UNPAID' | 'NOT_DUE';

export interface LoanInstallmentState {
  installmentNo: number;
  dueDate: string;
  principalDue: Decimal;
  interestDue: Decimal;
  principalPaid: Decimal;
  interestPaid: Decimal;
  principalUnpaid: Decimal;
  interestUnpaid: Decimal;
  status: LoanInstallmentStatus;
  /** Date on which principal and interest were fully paid. */
  settledDate: string | null;
  /** asOfDate - dueDate when unpaid and past due, else 0. */
  daysPastDue: number;
  /** Penal attributable to this installment up to asOfDate (rounded individually, for display). */
  penalAccrued: Decimal;
}

export interface LoanOverdueResult {
  asOfDate: string;
  /** Days past due of the oldest installment unpaid (fully or partly) with dueDate < asOfDate; 0 if none. */
  dpd: number;
  /** Unpaid principal / interest of installments with dueDate < asOfDate. */
  overduePrincipal: Decimal;
  overdueInterest: Decimal;
  /** Total penal accrued to asOfDate (rounded once on the total). */
  penalAccrued: Decimal;
  penalPaid: Decimal;
  penalDue: Decimal;
  chargesTotal: Decimal;
  chargesPaid: Decimal;
  chargesDue: Decimal;
  /** Excess money held, applied automatically to later installments on their due dates. */
  advanceBalance: Decimal;
  totalPaid: Decimal;
  installments: LoanInstallmentState[];
}

interface InstState {
  row: LoanScheduleRow;
  pPaid: Decimal;
  iPaid: Decimal;
  settled: string | null;
  /** (date, unpaid principal, unpaid total) after each change; first entry at due date. */
  history: { date: string; principal: Decimal; total: Decimal }[];
}

/**
 * Overdue position of a loan as of `asOfDate`. Payments (<= asOfDate) are processed chronologically; each payment
 * is allocated component-wise per `allocationOrder` against what is due on the payment date (penal accrued so far,
 * charges levied so far, interest and principal of installments due on or before the payment date, oldest first).
 * Any excess is held as advance and applied to subsequent installments on their due dates (interest/principal in
 * the configured relative order). DPD counts from the due date (grace affects only penal).
 */
export function computeLoanOverdue(input: LoanOverdueInput): LoanOverdueResult {
  const { config, asOfDate } = input;
  parseIsoDate(asOfDate);
  checkInt(config.graceDays, 0, 'LOAN.INVALID_OVERDUE_CONFIG', 'graceDays');
  validateOrder(config.allocationOrder);
  check(input.schedule.length > 0, 'LOAN.INVALID_SCHEDULE', 'schedule must not be empty');
  const penal = config.penal;
  let penalRate = ZERO;
  if (penal.type === 'RATE_ON_OVERDUE_PRINCIPAL' || penal.type === 'RATE_ON_OVERDUE_INSTALLMENT') {
    penalRate = nonNegative(penal.ratePercentPa, 'LOAN.INVALID_PENAL', 'ratePercentPa');
  } else if (penal.type === 'FLAT_PER_INSTALLMENT') {
    nonNegative(penal.amount, 'LOAN.INVALID_PENAL', 'amount');
  } else if (penal.type !== 'NONE') {
    fail('LOAN.INVALID_PENAL', 'unknown penal type', { penal });
  }

  const insts: InstState[] = input.schedule.map((row) => ({
    row,
    pPaid: ZERO,
    iPaid: ZERO,
    settled: null,
    history: [{ date: row.dueDate, principal: row.principal, total: row.principal.plus(row.interest) }],
  }));
  const charges = (input.charges ?? []).map((c) => ({ date: c.date, amount: positive(c.amount, 'LOAN.INVALID_CHARGE', 'amount') }));
  charges.forEach((c) => parseIsoDate(c.date));

  const penalFor = (s: InstState, at: string): Decimal => {
    const graceEnd = addDays(s.row.dueDate, config.graceDays);
    if (compareDates(at, graceEnd) <= 0) return ZERO;
    if (s.settled !== null && compareDates(s.settled, graceEnd) <= 0) return ZERO;
    if (penal.type === 'FLAT_PER_INSTALLMENT') return D(penal.amount);
    if (penal.type === 'NONE') return ZERO;
    const start = penal.accrueFrom === 'DUE_DATE' ? s.row.dueDate : graceEnd;
    const end = s.settled !== null && compareDates(s.settled, at) < 0 ? s.settled : at;
    let total = ZERO;
    for (let k = 0; k < s.history.length; k++) {
      const h = s.history[k];
      const segStart = compareDates(h.date, start) > 0 ? h.date : start;
      const next = k + 1 < s.history.length ? s.history[k + 1].date : end;
      const segEnd = compareDates(next, end) < 0 ? next : end;
      if (compareDates(segStart, segEnd) >= 0) continue;
      const base = penal.type === 'RATE_ON_OVERDUE_PRINCIPAL' ? h.principal : h.total;
      total = total.plus(base.mul(penalRate).div(HUNDRED).mul(yearFraction(segStart, segEnd, penal.basis)));
    }
    return total;
  };
  const totalPenal = (at: string): Decimal => roundTo(sum(insts.map((s) => penalFor(s, at))), config.rounding);

  const record = (s: InstState, date: string): void => {
    const pu = s.row.principal.minus(s.pPaid);
    const iu = s.row.interest.minus(s.iPaid);
    s.history.push({ date, principal: pu, total: pu.plus(iu) });
    if (pu.isZero() && iu.isZero() && s.settled === null) s.settled = date;
  };

  /** Pays interest or principal of the given installments oldest first; returns amount used. */
  const payComponent = (list: InstState[], component: 'INTEREST' | 'PRINCIPAL', amount: Decimal, touched: Set<InstState>): Decimal => {
    let left = amount;
    for (const s of list) {
      if (left.isZero()) break;
      const unpaid = component === 'INTEREST' ? s.row.interest.minus(s.iPaid) : s.row.principal.minus(s.pPaid);
      const pay = minD(unpaid, left);
      if (pay.isZero()) continue;
      if (component === 'INTEREST') s.iPaid = s.iPaid.plus(pay);
      else s.pPaid = s.pPaid.plus(pay);
      left = left.minus(pay);
      touched.add(s);
    }
    return amount.minus(left);
  };

  let penalPaid = ZERO;
  let chargesPaid = ZERO;
  let advance = ZERO;
  let totalPaid = ZERO;

  type Ev = { date: string; kind: 0 | 1; inst?: InstState; amount?: Decimal; seq: number };
  const events: Ev[] = [];
  insts.forEach((s, i) => {
    if (compareDates(s.row.dueDate, asOfDate) <= 0) events.push({ date: s.row.dueDate, kind: 0, inst: s, seq: i });
  });
  input.payments.forEach((p, i) => {
    const amount = positive(p.amount, 'LOAN.INVALID_PAYMENT', 'amount');
    if (compareDates(p.date, asOfDate) <= 0) events.push({ date: p.date, kind: 1, amount, seq: i });
  });
  events.sort((a, b) => compareDates(a.date, b.date) || a.kind - b.kind || a.seq - b.seq);
  const ipOrder = config.allocationOrder.filter((c): c is 'INTEREST' | 'PRINCIPAL' => c === 'INTEREST' || c === 'PRINCIPAL');

  for (const ev of events) {
    const touched = new Set<InstState>();
    if (ev.kind === 0) {
      if (advance.isZero()) continue;
      const s = ev.inst as InstState;
      for (const c of ipOrder) advance = advance.minus(payComponent([s], c, advance, touched));
    } else {
      const amount = ev.amount as Decimal;
      totalPaid = totalPaid.plus(amount);
      const due = insts.filter((s) => compareDates(s.row.dueDate, ev.date) <= 0);
      const outstanding: Record<LoanComponent, Decimal> = {
        PENAL: max0(totalPenal(ev.date).minus(penalPaid)),
        CHARGES: max0(sum(charges.filter((c) => compareDates(c.date, ev.date) <= 0).map((c) => c.amount)).minus(chargesPaid)),
        INTEREST: sum(due.map((s) => s.row.interest.minus(s.iPaid))),
        PRINCIPAL: sum(due.map((s) => s.row.principal.minus(s.pPaid))),
      };
      const { allocation, remaining } = allocateByOrder(amount, outstanding, config.allocationOrder);
      penalPaid = penalPaid.plus(allocation.PENAL);
      chargesPaid = chargesPaid.plus(allocation.CHARGES);
      for (const c of ipOrder) payComponent(due, c, allocation[c], touched);
      advance = advance.plus(remaining);
    }
    touched.forEach((s) => record(s, ev.date));
  }

  let dpd = 0;
  const installments: LoanInstallmentState[] = insts.map((s) => {
    const pu = s.row.principal.minus(s.pPaid);
    const iu = s.row.interest.minus(s.iPaid);
    const unpaid = pu.gt(0) || iu.gt(0);
    const pastDue = compareDates(s.row.dueDate, asOfDate) < 0;
    const dueYet = compareDates(s.row.dueDate, asOfDate) <= 0;
    let status: LoanInstallmentStatus;
    if (!unpaid) status = 'PAID';
    else if (s.pPaid.gt(0) || s.iPaid.gt(0)) status = 'PARTIALLY_PAID';
    else status = dueYet ? 'UNPAID' : 'NOT_DUE';
    const daysPastDue = unpaid && pastDue ? daysBetween(s.row.dueDate, asOfDate) : 0;
    dpd = Math.max(dpd, daysPastDue);
    return {
      installmentNo: s.row.installmentNo,
      dueDate: s.row.dueDate,
      principalDue: s.row.principal,
      interestDue: s.row.interest,
      principalPaid: s.pPaid,
      interestPaid: s.iPaid,
      principalUnpaid: pu,
      interestUnpaid: iu,
      status,
      settledDate: s.settled,
      daysPastDue,
      penalAccrued: roundTo(penalFor(s, asOfDate), config.rounding),
    };
  });
  const overdue = installments.filter((i) => compareDates(i.dueDate, asOfDate) < 0);
  const penalAccrued = totalPenal(asOfDate);
  const chargesTotal = sum(charges.filter((c) => compareDates(c.date, asOfDate) <= 0).map((c) => c.amount));
  return {
    asOfDate,
    dpd,
    overduePrincipal: sum(overdue.map((i) => i.principalUnpaid)),
    overdueInterest: sum(overdue.map((i) => i.interestUnpaid)),
    penalAccrued,
    penalPaid,
    penalDue: max0(penalAccrued.minus(penalPaid)),
    chargesTotal,
    chargesPaid,
    chargesDue: chargesTotal.minus(chargesPaid),
    advanceBalance: advance,
    totalPaid,
    installments,
  };
}

function max0(d: Decimal): Decimal {
  return d.isNegative() ? ZERO : d;
}

export interface AssetBucket {
  /** Caller-defined code, e.g. STANDARD / SUB_STANDARD / DOUBTFUL / LOSS. */
  code: string;
  /** Bucket applies when dpd >= minDpd (the bucket with the highest qualifying minDpd wins). */
  minDpd: number;
}

/** Config-driven asset classification by DPD. Throws LOAN.NO_ASSET_BUCKET if no bucket qualifies. */
export function classifyAsset(dpd: number, buckets: readonly AssetBucket[]): string {
  checkInt(dpd, 0, 'LOAN.INVALID_DPD', 'dpd');
  check(buckets.length > 0, 'LOAN.NO_ASSET_BUCKET', 'buckets required');
  let best: AssetBucket | undefined;
  for (const b of buckets) {
    checkInt(b.minDpd, 0, 'LOAN.INVALID_ASSET_BUCKET', 'minDpd');
    if (b.minDpd <= dpd && (best === undefined || b.minDpd > best.minDpd)) best = b;
  }
  if (!best) return fail('LOAN.NO_ASSET_BUCKET', 'no bucket for dpd', { dpd });
  return best.code;
}
