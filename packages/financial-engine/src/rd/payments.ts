import { addDays, compareDates, daysBetween, parseIsoDate } from '../dates';
import { check, checkInt } from '../errors';
import { D, Decimal, DecimalInput, RoundingConfig, ZERO, positive, sum } from '../money';
import { LateFeeRule, computeLateFee } from './late-fee';
import { RdInstallment } from './schedule';

export interface RdPayment {
  date: string;
  amount: DecimalInput;
}

export interface RdPaymentPolicy {
  /** Allow paying installments whose due date is after the payment date. */
  allowAdvance: boolean;
  /** Max number of future installments (due after the payment date) that may carry money. Omit = unlimited. */
  maxAdvanceInstallments?: number;
  /** Allow an installment to be paid in parts. If false, only whole installments are accepted. */
  allowPartial: boolean;
  /** Days after due date an unpaid installment is still DUE (not OVERDUE). */
  graceDays: number;
  lateFee: LateFeeRule;
  /** Rounding of late-fee amounts. */
  lateFeeRounding: RoundingConfig;
}

export type RdInstallmentStatus = 'PAID' | 'PARTIAL' | 'DUE' | 'OVERDUE' | 'UPCOMING';

export type RdRejectionReason =
  | 'ADVANCE_NOT_ALLOWED'
  | 'ADVANCE_LIMIT_EXCEEDED'
  | 'PARTIAL_NOT_ALLOWED'
  | 'SCHEDULE_COMPLETE';

export interface RdInstallmentState {
  installmentNo: number;
  dueDate: string;
  amount: Decimal;
  paidAmount: Decimal;
  balance: Decimal;
  status: RdInstallmentStatus;
  /** Date of the payment that completed the installment (null if not fully paid). */
  paidDate: string | null;
  /** True when it received money before its due date. */
  paidInAdvance: boolean;
  /** Not fully paid and asOfDate > dueDate + graceDays. */
  isOverdue: boolean;
  /** Days from due date to paidDate (or to asOfDate if unpaid and past due); 0 otherwise. */
  delayDays: number;
  /** Late fee per policy (already rounded). For unpaid installments it is the fee accrued up to asOfDate. */
  lateFee: Decimal;
}

export interface RdRejectedAmount {
  paymentIndex: number;
  date: string;
  amount: Decimal;
  reason: RdRejectionReason;
}

export interface RdPaymentApplicationResult {
  installments: RdInstallmentState[];
  /** Amounts actually applied, per payment (date, applied amount) - the "actual deposits" for interest. */
  appliedPayments: { date: string; amount: Decimal }[];
  totalPaid: Decimal;
  totalLateFee: Decimal;
  /** Installments due after asOfDate that have received money. */
  advanceInstallmentCount: number;
  rejected: RdRejectedAmount[];
  /** Sum of rejected amounts (to be refunded / held as excess). */
  excessAmount: Decimal;
}

/**
 * Applies payments (in date order; payments after `asOfDate` are ignored) to the schedule, oldest unpaid installment
 * first. Late fees are computed and reported separately - payments are never used to pay late fees here.
 */
export function applyRdPayments(
  schedule: readonly RdInstallment[],
  payments: readonly RdPayment[],
  asOfDate: string,
  policy: RdPaymentPolicy,
): RdPaymentApplicationResult {
  check(schedule.length > 0, 'RD.INVALID_SCHEDULE', 'schedule must not be empty');
  parseIsoDate(asOfDate);
  checkInt(policy.graceDays, 0, 'RD.INVALID_POLICY', 'graceDays');
  if (policy.maxAdvanceInstallments !== undefined) {
    checkInt(policy.maxAdvanceInstallments, 0, 'RD.INVALID_POLICY', 'maxAdvanceInstallments');
  }
  const rows = schedule.map((r) => ({ row: r, amount: D(r.amount), paid: ZERO, paidDate: null as string | null, advance: false }));
  const ordered = payments
    .map((p, index) => ({ index, date: p.date, amount: positive(p.amount, 'RD.INVALID_PAYMENT', 'amount') }))
    .filter((p) => compareDates(p.date, asOfDate) <= 0)
    .sort((a, b) => compareDates(a.date, b.date) || a.index - b.index);

  const rejected: RdRejectedAmount[] = [];
  const appliedPayments: { date: string; amount: Decimal }[] = [];

  for (const p of ordered) {
    let remaining = p.amount;
    let reason: RdRejectionReason = 'SCHEDULE_COMPLETE';
    for (const r of rows) {
      if (remaining.isZero()) break;
      const need = r.amount.minus(r.paid);
      if (need.isZero()) continue;
      const isAdvance = compareDates(r.row.dueDate, p.date) > 0;
      if (isAdvance) {
        if (!policy.allowAdvance) {
          reason = 'ADVANCE_NOT_ALLOWED';
          break;
        }
        const carrying = rows.filter((x) => x.paid.gt(0) && compareDates(x.row.dueDate, p.date) > 0).length;
        if (r.paid.isZero() && policy.maxAdvanceInstallments !== undefined && carrying >= policy.maxAdvanceInstallments) {
          reason = 'ADVANCE_LIMIT_EXCEEDED';
          break;
        }
      }
      if (remaining.gte(need)) {
        r.paid = r.amount;
        r.paidDate = p.date;
        remaining = remaining.minus(need);
      } else {
        if (!policy.allowPartial) {
          reason = 'PARTIAL_NOT_ALLOWED';
          break;
        }
        r.paid = r.paid.plus(remaining);
        remaining = ZERO;
      }
      if (isAdvance) r.advance = true;
    }
    const applied = p.amount.minus(remaining);
    if (applied.gt(0)) appliedPayments.push({ date: p.date, amount: applied });
    if (remaining.gt(0)) rejected.push({ paymentIndex: p.index, date: p.date, amount: remaining, reason });
  }

  const installments: RdInstallmentState[] = rows.map((r) => {
    const due = r.row.dueDate;
    const fullyPaid = r.paid.eq(r.amount);
    const notYetDue = compareDates(due, asOfDate) > 0;
    const beyondGrace = compareDates(asOfDate, addDays(due, policy.graceDays)) > 0;
    let status: RdInstallmentStatus;
    if (fullyPaid) status = 'PAID';
    else if (r.paid.gt(0)) status = 'PARTIAL';
    else if (notYetDue) status = 'UPCOMING';
    else status = beyondGrace ? 'OVERDUE' : 'DUE';
    let endDate: string | null = null;
    if (fullyPaid) endDate = r.paidDate;
    else if (!notYetDue) endDate = asOfDate;
    const delayDays = endDate === null ? 0 : Math.max(0, daysBetween(due, endDate));
    const lateFee =
      endDate === null || delayDays === 0 ? ZERO : computeLateFee(r.amount, due, endDate, policy.lateFee, policy.lateFeeRounding);
    return {
      installmentNo: r.row.installmentNo,
      dueDate: due,
      amount: r.amount,
      paidAmount: r.paid,
      balance: r.amount.minus(r.paid),
      status,
      paidDate: fullyPaid ? r.paidDate : null,
      paidInAdvance: r.advance,
      isOverdue: !fullyPaid && beyondGrace,
      delayDays,
      lateFee,
    };
  });

  return {
    installments,
    appliedPayments,
    totalPaid: sum(installments.map((i) => i.paidAmount)),
    totalLateFee: sum(installments.map((i) => i.lateFee)),
    advanceInstallmentCount: installments.filter((i) => i.paidAmount.gt(0) && compareDates(i.dueDate, asOfDate) > 0).length,
    rejected,
    excessAmount: sum(rejected.map((r) => r.amount)),
  };
}

export interface RdDefaultConfig {
  /** Days after due date before an unpaid installment counts as missed. */
  graceDays: number;
  /** Number of missed installments that makes the account a defaulter. */
  missedThreshold: number;
  /** TOTAL = total missed >= threshold; CONSECUTIVE = longest run of consecutive missed >= threshold. */
  thresholdMode: 'TOTAL' | 'CONSECUTIVE';
  /** If true, an installment paid after due + grace still counts as missed; otherwise only unpaid ones count. */
  countLatePaidAsMissed: boolean;
}

export interface RdDefaultStatus {
  missedCount: number;
  /** Run of consecutive missed installments ending at the latest installment past grace. */
  currentConsecutiveMissed: number;
  maxConsecutiveMissed: number;
  isDefault: boolean;
  missedInstallmentNos: number[];
}

/** Missed-installment and default assessment as of `asOfDate` from the payment application result. */
export function assessRdDefault(
  application: RdPaymentApplicationResult,
  asOfDate: string,
  config: RdDefaultConfig,
): RdDefaultStatus {
  checkInt(config.graceDays, 0, 'RD.INVALID_DEFAULT_CONFIG', 'graceDays');
  checkInt(config.missedThreshold, 1, 'RD.INVALID_DEFAULT_CONFIG', 'missedThreshold');
  const missed: number[] = [];
  let current = 0;
  let max = 0;
  for (const i of application.installments) {
    const graceEnd = addDays(i.dueDate, config.graceDays);
    if (compareDates(asOfDate, graceEnd) <= 0) break;
    const unpaid = i.paidDate === null;
    const late = i.paidDate !== null && compareDates(i.paidDate, graceEnd) > 0;
    if (unpaid || (config.countLatePaidAsMissed && late)) {
      missed.push(i.installmentNo);
      current += 1;
      max = Math.max(max, current);
    } else {
      current = 0;
    }
  }
  const measure = config.thresholdMode === 'TOTAL' ? missed.length : max;
  return {
    missedCount: missed.length,
    currentConsecutiveMissed: current,
    maxConsecutiveMissed: max,
    isDefault: measure >= config.missedThreshold,
    missedInstallmentNos: missed,
  };
}
