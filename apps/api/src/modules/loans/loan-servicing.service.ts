import { HttpStatus, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Prisma, type ApprovalRequest, type LoanAccount, type LoanInstallment } from '@prisma/client';
import Decimal from 'decimal.js';
import { randomUUID } from 'node:crypto';
import {
  D,
  FinancialEngineError,
  applyPartPayment,
  classifyAsset,
  computeForeclosureQuote,
  computeLoanOverdue,
  daysBetween,
  generateLoanSchedule,
  type BusinessCalendar,
  type LoanOverdueResult,
  type LoanScheduleRow,
} from '@cssl/financial-engine';
import {
  loanTermsSchema,
  type LoanChargeInput,
  type LoanForeclosureInput,
  type LoanPartPaymentInput,
  type LoanRepaymentInput,
  type LoanRunInput,
  type LoanTerms,
} from '@cssl/shared-validation';
import { fromDbDate, toDbDate } from '@cssl/database';
import { PrismaService, Tx } from '../../prisma/prisma.service';
import { AppError, notFound } from '../../common/errors';
import { Principal } from '../rbac/principal';
import { AccessService } from '../rbac/access.service';
import { ApprovalsService } from '../approvals/approvals.service';
import { AuditService } from '../audit/audit.service';
import { SettingsService } from '../settings/settings.service';
import { SocietyClock } from '../society/society-clock.service';
import { PaymentModeInput, PostingService } from '../accounting/posting.service';
import { QueueService } from '../jobs/queue.service';
import { buildCalendar } from '../rd/rd-terms';
import { foreclosureConfig, overdueConfig, processingFee, scheduleInput, type ScheduleParams } from './loan-terms';
import { nextUncoveredInstallment } from './next-due';

type Db = Tx | PrismaService;
/** `agentId` is set internally for cash collected by an agent (never taken from a request body). */
export type LoanPayment = { paymentMode: PaymentModeInput; bankAccountId?: string | null; paymentRef?: string | null; agentId?: string | null };
export interface RepaymentInput { amount: Decimal; valueDate: string; payment: LoanPayment; remarks?: string | null; createdBy: string }
interface Actor { createdBy: string; approvedBy?: string | null; approvalId?: string | null }
export interface DisbursementPayload { accountId: string; disbursementDate: string; firstDueDate: string; payment: LoanPayment; remarks: string | null }
interface ForeclosurePayload { accountId: string; foreclosureDate: string; reason: string; payment: LoanPayment }

/** Everything the engine replay needs: the account, its terms snapshot, the current schedule, payments and charges. */
export interface LoanCtx {
  a: LoanAccount;
  t: LoanTerms;
  rows: LoanInstallment[];
  payments: { date: string; amount: string }[];
  charges: { date: string; amount: string }[];
  lastPaymentDate: string | null;
}

interface Allocation {
  principal: Decimal;
  interest: Decimal;
  penal: Decimal;
  charges: Decimal;
  advance: Decimal;
  total: Decimal;
}

export const LOAN_RUN_JOB = 'loans.run';

const dec = (v: Prisma.Decimal | Decimal | string | null | undefined) => new Decimal(v === null || v === undefined ? 0 : v.toString());
/** Engine Decimal → API Decimal (the engine works to full precision; money is always 2 decimals here). */
const ed = (v: { toFixed(n: number): string }) => new Decimal(v.toFixed(2));
const money = (v: { toFixed(n: number): string }) => v.toFixed(2);
const iso = (d: Date | null | undefined) => (d ? fromDbDate(d) : null);
const later = (a: string | null, b: string) => (a && a > b ? a : b);
const ZERO = new Decimal(0);

/**
 * Loan servicing (rules Phase 8): disbursement, repayments, part payments, foreclosure, charges and the overdue job.
 *
 * The database stores what has been POSTED (paid amounts per installment, outstanding principal, receipts, advance
 * held). Every calculation replays the loan through the financial engine (computeLoanOverdue) and every posting is the
 * difference between the replay and the stored state, so the ledger, the summaries and the engine always agree; a
 * disagreement stops the transaction with LOAN_STATE_MISMATCH. Interest, penal and charges are income when received
 * (cash basis); period-end accrual is part of the closing phase.
 */
@Injectable()
export class LoanServicingService implements OnModuleInit {
  private readonly logger = new Logger('Loans');

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly approvals: ApprovalsService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly clock: SocietyClock,
    private readonly posting: PostingService,
    private readonly queue: QueueService,
  ) {}

  onModuleInit() {
    this.approvals.register('LOAN_DISBURSEMENT', { execute: (tx, req, checkerId) => this.executeDisbursement(tx, req, checkerId) });
    this.approvals.register('LOAN_FORECLOSURE', { execute: (tx, req, checkerId) => this.executeForeclosure(tx, req, checkerId) });
    this.queue.register(LOAN_RUN_JOB, (data) => this.processRun(String(data.runId)));
  }

  terms(a: { terms: Prisma.JsonValue }): LoanTerms {
    return loanTermsSchema.parse(a.terms);
  }

  /** Business calendar of a branch (weekly offs + holiday register) from `from` onwards. */
  async calendar(db: Db, branchId: string, from: string): Promise<BusinessCalendar> {
    const branch = await db.branch.findUniqueOrThrow({ where: { id: branchId }, select: { weekly_off_days: true } });
    const rows = await db.holiday.findMany({
      where: { scope_key: { in: ['*', branchId] }, holiday_date: { gte: toDbDate(from) } },
      select: { scope_key: true, holiday_date: true, is_working: true },
    });
    return buildCalendar(branch.weekly_off_days, rows.map((r) => ({ scopeKey: r.scope_key, date: fromDbDate(r.holiday_date), isWorking: r.is_working })), branchId);
  }

  /** Repayment schedule and deductions for a loan that is about to be disbursed (pure calculation). */
  plan(t: LoanTerms, s: ScheduleParams) {
    const schedule = generateLoanSchedule(scheduleInput(t, s));
    const fee = processingFee(t, s.principal);
    const net = new Decimal(s.principal).minus(fee.fee).minus(fee.tax);
    return {
      installmentAmount: money(schedule.installmentAmount),
      totalInterest: money(schedule.totalInterest),
      totalPayable: money(schedule.totalPayable),
      processingFee: fee.fee,
      feeTax: fee.tax,
      netDisbursed: money(net),
      firstDueDate: schedule.rows[0].dueDate,
      maturityDate: schedule.rows[schedule.rows.length - 1].dueDate,
      rows: schedule.rows.map((r) => ({
        installmentNo: r.installmentNo, dueDate: r.dueDate, opening: money(r.opening), principal: money(r.principal),
        interest: money(r.interest), amount: money(r.emi), closing: money(r.closing),
      })),
    };
  }

  // ── Replay ────────────────────────────────────────────────────────────────
  async context(db: Db, a: LoanAccount): Promise<LoanCtx> {
    const [rows, txns, charges] = await Promise.all([
      db.loanInstallment.findMany({ where: { account_id: a.id, revision: a.schedule_revision }, orderBy: { installment_no: 'asc' } }),
      db.loanTransaction.findMany({
        where: { account_id: a.id, replay_amount: { gt: 0 } },
        orderBy: [{ value_date: 'asc' }, { posted_at: 'asc' }],
        select: { value_date: true, replay_amount: true },
      }),
      db.loanCharge.findMany({ where: { account_id: a.id }, orderBy: { charge_date: 'asc' }, select: { charge_date: true, amount: true } }),
    ]);
    const payments = txns.map((x) => ({ date: fromDbDate(x.value_date), amount: money(x.replay_amount) }));
    return {
      a, t: this.terms(a), rows, payments,
      charges: charges.map((c) => ({ date: fromDbDate(c.charge_date), amount: money(c.amount) })),
      lastPaymentDate: payments.length ? payments[payments.length - 1].date : null,
    };
  }

  private async lockCtx(tx: Tx, id: string) {
    await tx.$queryRaw`SELECT id FROM cssl_loan_accounts WHERE id = ${id}::uuid FOR UPDATE`;
    return this.context(tx, await tx.loanAccount.findUniqueOrThrow({ where: { id } }));
  }

  engineRows(rows: LoanInstallment[]): LoanScheduleRow[] {
    return rows.map((r) => ({
      installmentNo: r.installment_no, dueDate: fromDbDate(r.due_date), opening: D(r.opening.toString()), principal: D(r.principal.toString()),
      interest: D(r.interest.toString()), emi: D(r.amount.toString()), closing: D(r.closing.toString()),
    }));
  }

  replay(ctx: LoanCtx, asOf: string, extra?: { date: string; amount: string }): LoanOverdueResult {
    return computeLoanOverdue({
      schedule: this.engineRows(ctx.rows),
      payments: extra ? [...ctx.payments, extra] : ctx.payments,
      charges: ctx.charges,
      asOfDate: asOf,
      config: overdueConfig(ctx.t),
    });
  }

  private mismatch(field: string, params: Record<string, unknown> = {}) {
    this.logger.error(`Loan state mismatch: ${field} ${JSON.stringify(params)}`);
    return new AppError('LOAN_STATE_MISMATCH', HttpStatus.CONFLICT, { field, ...params });
  }

  /** What a payment changed: replay after minus replay before. */
  private allocation(before: LoanOverdueResult, after: LoanOverdueResult): Allocation {
    let principal = ZERO;
    let interest = ZERO;
    after.installments.forEach((s, k) => {
      principal = principal.plus(ed(s.principalPaid).minus(ed(before.installments[k].principalPaid)));
      interest = interest.plus(ed(s.interestPaid).minus(ed(before.installments[k].interestPaid)));
    });
    const penal = ed(after.penalPaid).minus(ed(before.penalPaid));
    const charges = ed(after.chargesPaid).minus(ed(before.chargesPaid));
    const advance = ed(after.advanceBalance).minus(ed(before.advanceBalance));
    return { principal, interest, penal, charges, advance, total: principal.plus(interest).plus(penal).plus(charges).plus(advance) };
  }

  /** Write the replayed paid amounts into the stored rows (only rows that changed). */
  private async storeRows(tx: Tx, ctx: LoanCtx, r: LoanOverdueResult, fallbackSettled: string) {
    for (let k = 0; k < ctx.rows.length; k++) {
      const row = ctx.rows[k];
      const s = r.installments[k];
      const pPaid = ed(s.principalPaid);
      const iPaid = ed(s.interestPaid);
      if (pPaid.eq(dec(row.principal_paid)) && iPaid.eq(dec(row.interest_paid))) continue;
      if (pPaid.lt(dec(row.principal_paid)) || iPaid.lt(dec(row.interest_paid))) throw this.mismatch('installment', { installmentNo: row.installment_no });
      const full = pPaid.eq(dec(row.principal)) && iPaid.eq(dec(row.interest));
      ctx.rows[k] = await tx.loanInstallment.update({
        where: { id: row.id },
        data: { principal_paid: money(pPaid), interest_paid: money(iPaid), settled_date: full ? toDbDate(s.settledDate ?? fallbackSettled) : null },
      });
    }
  }

  /**
   * Post the money held in advance that the replay applies to installments falling due up to `upTo`: one
   * LOAN_ADVANCE_ADJUSTMENT journal per installment, dated on its due date (Dr repayment advance; Cr loan principal and
   * interest income). Unique per installment, so repeating it never posts twice. Then checks that the stored receipts and
   * advance agree with the replay.
   */
  async syncAdvance(tx: Tx, ctx: LoanCtx, upTo: string, actor: Actor): Promise<{ ctx: LoanCtx; posted: number }> {
    const r = this.replay(ctx, upTo);
    let a = ctx.a;
    let posted = 0;
    for (let k = 0; k < ctx.rows.length; k++) {
      const row = ctx.rows[k];
      const s = r.installments[k];
      const dP = ed(s.principalPaid).minus(dec(row.principal_paid));
      const dI = ed(s.interestPaid).minus(dec(row.interest_paid));
      if (dP.isNeg() || dI.isNeg()) throw this.mismatch('installment', { installmentNo: row.installment_no });
      if (dP.isZero() && dI.isZero()) continue;
      const total = dP.plus(dI);
      if (total.gt(dec(a.advance_balance))) throw this.mismatch('advance', { installmentNo: row.installment_no });
      const date = fromDbDate(row.due_date);
      const voucherId = await this.posting.post(tx, {
        eventCode: 'LOAN_ADVANCE_ADJUSTMENT', schemeKey: a.product_id, voucherType: 'JOURNAL', branchId: a.branch_id, valueDate: date,
        narration: `Advance applied to installment ${row.installment_no} of loan a/c ${a.account_no}`,
        source: { type: 'LOAN_INSTALLMENT', id: row.id, purpose: 'ADVANCE' },
        createdBy: actor.createdBy, approvedBy: actor.approvedBy ?? null, approvalId: actor.approvalId ?? null,
        lines: [
          { component: 'LOAN_ADVANCE', drCr: 'DR', amount: total, memberId: a.member_id, subLedgerType: 'LOAN_ADV', subLedgerId: a.id },
          { component: 'LOAN_PRINCIPAL', drCr: 'CR', amount: dP, memberId: a.member_id, subLedgerType: 'LOAN', subLedgerId: a.id },
          { component: 'LOAN_INTEREST', drCr: 'CR', amount: dI, memberId: a.member_id },
        ],
      });
      const principalAfter = dec(a.principal_outstanding).minus(dP);
      await tx.loanTransaction.create({
        data: {
          account_id: a.id, branch_id: a.branch_id, member_id: a.member_id, txn_type: 'ADVANCE_ADJUSTMENT', value_date: toDbDate(date), amount: '0',
          principal: money(dP), interest: money(dI), advance: money(total.neg()), principal_after: money(principalAfter), installment_id: row.id,
          remarks: `Installment ${row.installment_no}`, voucher_id: voucherId, approval_id: actor.approvalId ?? null, created_by: actor.createdBy,
        },
      });
      const full = ed(s.principalPaid).eq(dec(row.principal)) && ed(s.interestPaid).eq(dec(row.interest));
      ctx.rows[k] = await tx.loanInstallment.update({
        where: { id: row.id },
        data: { principal_paid: money(ed(s.principalPaid)), interest_paid: money(ed(s.interestPaid)), settled_date: full ? toDbDate(s.settledDate ?? date) : null },
      });
      a = await tx.loanAccount.update({
        where: { id: a.id },
        data: {
          principal_outstanding: money(principalAfter), interest_received: money(dec(a.interest_received).plus(dI)),
          advance_balance: money(dec(a.advance_balance).minus(total)), last_txn_date: toDbDate(later(iso(a.last_txn_date), date)),
        },
      });
      posted++;
    }
    // The stored receipts must now equal the replay exactly.
    if (!ed(r.advanceBalance).eq(dec(a.advance_balance))) throw this.mismatch('advance', { replay: money(r.advanceBalance), stored: money(a.advance_balance) });
    if (!ed(r.penalPaid).eq(dec(a.penal_received))) throw this.mismatch('penal', { replay: money(r.penalPaid), stored: money(a.penal_received) });
    if (!ed(r.chargesPaid).eq(dec(a.charges_received))) throw this.mismatch('charges', { replay: money(r.chargesPaid), stored: money(a.charges_received) });
    return { ctx: { ...ctx, a }, posted };
  }

  /** Overdue position as of a date from the replay (no posting). */
  summarize(ctx: LoanCtx, r: LoanOverdueResult, asOf: string) {
    let unpaid = ZERO;
    let dueNow = ZERO;
    for (const s of r.installments) {
      const u = ed(s.principalUnpaid).plus(ed(s.interestUnpaid));
      unpaid = unpaid.plus(u);
      if (s.dueDate <= asOf) dueNow = dueNow.plus(u);
    }
    const penal = ed(r.penalDue);
    const charges = ed(r.chargesDue);
    const advance = ed(r.advanceBalance);
    const next = nextUncoveredInstallment(
      r.installments.filter((s) => s.dueDate > asOf).map((s) => ({ dueDate: s.dueDate, unpaid: ed(s.principalUnpaid).plus(ed(s.interestUnpaid)) })),
      advance,
    );
    return {
      asOf,
      dpd: r.dpd,
      overduePrincipal: money(r.overduePrincipal),
      overdueInterest: money(r.overdueInterest),
      penalAccrued: money(r.penalAccrued),
      penalDue: money(penal),
      chargesDue: money(charges),
      advanceBalance: money(advance),
      /** Dues payable today: unpaid installments due on or before the date + penal + charges. */
      duesNow: money(dueNow.plus(penal).plus(charges)),
      /** Everything still to be repaid under the schedule, less the advance held. */
      totalOutstanding: money(unpaid.plus(penal).plus(charges).minus(advance)),
      /** First upcoming installment the advance does not fully cover, and the part still to pay. */
      nextDueDate: next ? next.dueDate : null,
      nextDueAmount: next ? money(next.amount) : null,
      installments: r.installments.map((s) => ({
        installmentNo: s.installmentNo, dueDate: s.dueDate, status: s.status, principalPaid: money(s.principalPaid), interestPaid: money(s.interestPaid),
        principalUnpaid: money(s.principalUnpaid), interestUnpaid: money(s.interestUnpaid), daysPastDue: s.daysPastDue, settledDate: s.settledDate,
        penalAccrued: money(s.penalAccrued),
      })),
    };
  }

  private async buckets(db: Db, asOf: string, branchId: string) {
    return (await this.settings.get('loan.classification', asOf, branchId, db === this.prisma ? undefined : (db as Tx))).buckets;
  }

  /**
   * Refresh the stored position (DPD, overdue, penal, charges due, asset class) of an active loan as of a date and
   * record a classification change when the bucket moves.
   */
  private async refreshPosition(tx: Tx, ctx: LoanCtx, asOf: string, runId: string | null) {
    const r = this.replay(ctx, asOf);
    const assetClass = classifyAsset(r.dpd, await this.buckets(tx, asOf, ctx.a.branch_id));
    const changed = ctx.a.asset_class !== assetClass;
    const a = await tx.loanAccount.update({
      where: { id: ctx.a.id },
      data: {
        dpd: r.dpd, overdue_principal: money(r.overduePrincipal), overdue_interest: money(r.overdueInterest), penal_due: money(r.penalDue),
        charges_due: money(r.chargesDue), asset_class: assetClass, position_as_of: toDbDate(asOf),
      },
    });
    if (changed) {
      await tx.loanClassificationChange.create({
        data: { account_id: a.id, as_of_date: toDbDate(asOf), from_class: ctx.a.asset_class, to_class: assetClass, dpd: r.dpd, run_id: runId },
      });
    }
    return { ctx: { ...ctx, a }, r, assetClass, changed };
  }

  /** Close as REPAID when every installment, penal and charge is paid and no advance is held. */
  private async closeIfRepaid(tx: Tx, ctx: LoanCtx, r: LoanOverdueResult, updatedBy: string) {
    const a = ctx.a;
    const allPaid = ctx.rows.every((row) => row.settled_date !== null);
    if (!allPaid || !ed(r.penalDue).isZero() || !ed(r.chargesDue).isZero() || !dec(a.advance_balance).isZero()) return false;
    if (!dec(a.principal_outstanding).isZero()) throw this.mismatch('principal', { stored: money(a.principal_outstanding) });
    const closedDate = iso(a.last_txn_date) ?? fromDbDate(a.disbursement_date!);
    await tx.loanAccount.update({
      where: { id: a.id },
      data: {
        status: 'CLOSED', closure_type: 'REPAID', closed_date: toDbDate(closedDate), dpd: 0, overdue_principal: '0', overdue_interest: '0',
        penal_due: '0', charges_due: '0', updated_by: updatedBy,
      },
    });
    await this.releaseLinks(tx, a.id, closedDate, updatedBy);
    return true;
  }

  /** Guarantors and securities are released when the loan closes. */
  async releaseLinks(tx: Tx, accountId: string, date: string, userId: string) {
    const data = { status: 'RELEASED' as const, released_date: toDbDate(date), updated_by: userId };
    await tx.loanGuarantor.updateMany({ where: { account_id: accountId, status: 'ACTIVE' }, data });
    await tx.loanCollateral.updateMany({ where: { account_id: accountId, status: 'ACTIVE' }, data });
  }

  /** After any posting: apply advance falling due up to today, refresh the position and close when fully repaid. */
  private async afterPosting(tx: Tx, id: string, today: string, actor: Actor) {
    let ctx = await this.context(tx, await tx.loanAccount.findUniqueOrThrow({ where: { id } }));
    ctx = (await this.syncAdvance(tx, ctx, today, actor)).ctx;
    const pos = await this.refreshPosition(tx, ctx, today, null);
    const closed = await this.closeIfRepaid(tx, pos.ctx, pos.r, actor.approvedBy ?? actor.createdBy);
    return { closed };
  }

  /** API view of a posted transaction: money as fixed 2-decimal strings. */
  private txnView(x: Prisma.LoanTransactionGetPayload<object>) {
    return {
      id: x.id, txnType: x.txn_type, valueDate: fromDbDate(x.value_date), amount: money(x.amount), principal: money(x.principal),
      interest: money(x.interest), penal: money(x.penal), charges: money(x.charges), advance: money(x.advance),
      prepaidPrincipal: money(x.prepaid_principal), principalAfter: money(x.principal_after), voucherId: x.voucher_id,
    };
  }

  // ── Guards ────────────────────────────────────────────────────────────────
  async load(id: string) {
    const a = await this.prisma.loanAccount.findUnique({ where: { id } });
    if (!a) throw notFound('loanAccount');
    return a;
  }

  private assertActive(a: LoanAccount) {
    if (a.status !== 'ACTIVE') throw new AppError('LOAN_ACCOUNT_NOT_ACTIVE', HttpStatus.CONFLICT, { status: a.status });
  }

  private assertValueDate(a: LoanAccount, date: string, today: string) {
    const bad = (reason: string) => new AppError('LOAN_VALUE_DATE_INVALID', HttpStatus.UNPROCESSABLE_ENTITY, { reason });
    if (date > today) throw bad('FUTURE');
    if (a.disbursement_date && date < fromDbDate(a.disbursement_date)) throw bad('BEFORE_DISBURSEMENT');
    const last = iso(a.last_txn_date);
    if (last && date < last) throw bad('BEFORE_LAST_TXN');
  }

  // ── Disbursement (maker-checker; request in LoansService) ─────────────────
  private async nextAccountNo(tx: Tx, branchId: string, date: string) {
    return (await tx.$queryRaw<{ n: string }[]>`SELECT cssl_fn_next_number('LOAN_ACCOUNT', ${branchId}::uuid, ${date}::date) AS n`)[0].n;
  }

  /**
   * Approval: generate the schedule with the engine on the branch calendar, allot the account number and post the
   * disbursement (Dr loans to members; Cr cash/bank with the net amount, processing fee income and tax on the fee).
   */
  private async executeDisbursement(tx: Tx, req: ApprovalRequest, checkerId: string | null) {
    const p = req.payload as unknown as DisbursementPayload;
    await tx.$queryRaw`SELECT id FROM cssl_loan_accounts WHERE id = ${p.accountId}::uuid FOR UPDATE`;
    const a = await tx.loanAccount.findUniqueOrThrow({ where: { id: p.accountId } });
    if (a.status !== 'SANCTIONED') throw new AppError('LOAN_INVALID_STATUS_TRANSITION', HttpStatus.CONFLICT, { from: a.status, to: 'ACTIVE' });
    if (!a.agreement_date) throw new AppError('LOAN_AGREEMENT_REQUIRED', HttpStatus.UNPROCESSABLE_ENTITY);
    const member = await tx.member.findUniqueOrThrow({ where: { id: a.member_id } });
    if (member.status !== 'ACTIVE') throw new AppError('MEMBER_NOT_ACTIVE', HttpStatus.CONFLICT);
    const t = this.terms(a);
    const amount = dec(a.loan_amount);
    const plan = this.plan(t, {
      principal: money(amount), ratePercent: a.interest_rate!.toString(), installmentCount: a.installment_count!,
      disbursementDate: p.disbursementDate, firstDueDate: p.firstDueDate, calendar: await this.calendar(tx, a.branch_id, p.disbursementDate),
    });
    const net = new Decimal(plan.netDisbursed);
    if (net.lte(0)) throw new AppError('LOAN_TERMS_VIOLATION', HttpStatus.UNPROCESSABLE_ENTITY, { field: 'processingFee' });
    const actor = checkerId ?? req.maker_id;
    const accountNo = await this.nextAccountNo(tx, a.branch_id, p.disbursementDate);
    const txnId = randomUUID();
    const settlement = await this.posting.settlementAccount(tx, p.payment.paymentMode, p.payment.bankAccountId, p.disbursementDate, a.branch_id);
    const ref = p.payment.paymentRef ? ` (ref ${p.payment.paymentRef})` : '';
    const voucherId = await this.posting.post(tx, {
      eventCode: 'LOAN_DISBURSEMENT', schemeKey: a.product_id, voucherType: 'PAYMENT', branchId: a.branch_id, valueDate: p.disbursementDate,
      narration: `Disbursement of loan a/c ${accountNo}${ref}`,
      source: { type: 'LOAN_TXN', id: txnId, purpose: 'DISBURSEMENT' },
      createdBy: req.maker_id, approvedBy: checkerId, approvalId: req.id,
      lines: [
        { component: 'LOAN_PRINCIPAL', drCr: 'DR', amount, memberId: a.member_id, subLedgerType: 'LOAN', subLedgerId: a.id },
        { accountId: settlement, drCr: 'CR', amount: net, memberId: a.member_id },
        { component: 'PROCESSING_FEE', drCr: 'CR', amount: plan.processingFee, memberId: a.member_id },
        { component: 'FEE_TAX', drCr: 'CR', amount: plan.feeTax, memberId: a.member_id },
      ],
    });
    await tx.loanTransaction.create({
      data: {
        id: txnId, account_id: a.id, branch_id: a.branch_id, member_id: a.member_id, txn_type: 'DISBURSEMENT', value_date: toDbDate(p.disbursementDate),
        amount: money(net), principal: money(amount), fee: plan.processingFee, fee_tax: plan.feeTax, principal_after: money(amount),
        payment_mode: p.payment.paymentMode, payment_ref: p.payment.paymentRef ?? null, bank_account_id: p.payment.bankAccountId ?? null,
        remarks: p.remarks, voucher_id: voucherId, approval_id: req.id, created_by: req.maker_id,
      },
    });
    await tx.loanInstallment.createMany({
      data: plan.rows.map((r) => ({
        account_id: a.id, revision: 1, installment_no: r.installmentNo, due_date: toDbDate(r.dueDate), opening: r.opening, principal: r.principal,
        interest: r.interest, amount: r.amount, closing: r.closing,
      })),
    });
    await tx.loanAccount.update({
      where: { id: a.id },
      data: {
        account_no: accountNo, status: 'ACTIVE', disbursement_date: toDbDate(p.disbursementDate), first_due_date: toDbDate(plan.firstDueDate),
        maturity_date: toDbDate(plan.maturityDate), installment_amount: plan.installmentAmount, scheduled_interest: plan.totalInterest,
        processing_fee: plan.processingFee, fee_tax: plan.feeTax, net_disbursed: money(net), schedule_revision: 1,
        principal_outstanding: money(amount), last_txn_date: toDbDate(p.disbursementDate), updated_by: actor,
      },
    });
    await this.afterPosting(tx, a.id, await this.clock.today(), { createdBy: req.maker_id, approvedBy: checkerId, approvalId: req.id });
    return { accountNo, voucherId, netDisbursed: money(net) };
  }

  // ── Repayment ─────────────────────────────────────────────────────────────
  /** Dues payable on a date: unpaid installments due on or before it + penal + charges. */
  private duesOn(r: LoanOverdueResult, date: string) {
    let dues = ZERO;
    let all = ZERO;
    for (const s of r.installments) {
      const u = ed(s.principalUnpaid).plus(ed(s.interestUnpaid));
      all = all.plus(u);
      if (s.dueDate <= date) dues = dues.plus(u);
    }
    const extra = ed(r.penalDue).plus(ed(r.chargesDue));
    return { dues: dues.plus(extra), outstanding: all.plus(extra).minus(ed(r.advanceBalance)) };
  }

  private settlementLines(alloc: Allocation, a: LoanAccount, extraPrincipal: Decimal = ZERO) {
    return [
      { component: 'LOAN_PENAL', drCr: 'CR' as const, amount: alloc.penal, memberId: a.member_id },
      { component: 'LOAN_CHARGES', drCr: 'CR' as const, amount: alloc.charges, memberId: a.member_id },
      { component: 'LOAN_INTEREST', drCr: 'CR' as const, amount: alloc.interest, memberId: a.member_id },
      { component: 'LOAN_PRINCIPAL', drCr: 'CR' as const, amount: alloc.principal.plus(extraPrincipal), memberId: a.member_id, subLedgerType: 'LOAN', subLedgerId: a.id },
    ];
  }

  /**
   * Repayment on a value date. The engine allocates it in the product's order (e.g. penal → charges → interest →
   * principal) against what is due on that date, oldest installment first; any excess is held as advance (when the
   * product allows) and applied to later installments on their due dates.
   */
  async repay(p: Principal, id: string, dto: LoanRepaymentInput) {
    const a0 = await this.load(id);
    const amount = new Decimal(dto.amount);
    this.access.assert(p, 'loans.repay', { branchId: a0.branch_id, amount: money(amount) });
    const today = await this.clock.today();
    return this.prisma.tx(async (tx) => {
      const { txn, closed } = await this.repayInTx(tx, id, { amount, valueDate: dto.valueDate, payment: dto.payment, remarks: dto.remarks, createdBy: p.userId }, today);
      return { ...this.txnView(txn), closed };
    });
  }

  /** Repayment inside the caller's transaction (also used for agent collections). */
  async repayInTx(tx: Tx, id: string, input: RepaymentInput, today: string) {
    const amount = input.amount;
    let ctx = await this.lockCtx(tx, id);
    this.assertActive(ctx.a);
    this.assertValueDate(ctx.a, input.valueDate, today);
    const actor: Actor = { createdBy: input.createdBy };
    ctx = (await this.syncAdvance(tx, ctx, input.valueDate, actor)).ctx;
    const a = ctx.a;
    const before = this.replay(ctx, input.valueDate);
    const { dues, outstanding } = this.duesOn(before, input.valueDate);
    const max = ctx.t.allowAdvance ? outstanding : dues;
    if (amount.gt(max)) throw new AppError('LOAN_PAYMENT_EXCEEDS_OUTSTANDING', HttpStatus.UNPROCESSABLE_ENTITY, { max: money(Decimal.max(max, 0)) });
    const after = this.replay(ctx, input.valueDate, { date: input.valueDate, amount: money(amount) });
    const alloc = this.allocation(before, after);
    if (!alloc.total.eq(amount) || alloc.advance.isNeg()) throw this.mismatch('allocation', { total: money(alloc.total) });
    const txnId = randomUUID();
    const settlement = await this.posting.settlementSide(tx, input.payment, input.valueDate, a.branch_id);
    const ref = input.payment.paymentRef ? ` (ref ${input.payment.paymentRef})` : '';
    const voucherId = await this.posting.post(tx, {
      eventCode: 'LOAN_REPAYMENT', schemeKey: a.product_id, voucherType: 'RECEIPT', branchId: a.branch_id, valueDate: input.valueDate,
      narration: `Repayment of loan a/c ${a.account_no}${ref}`,
      source: { type: 'LOAN_TXN', id: txnId, purpose: 'REPAYMENT' },
      createdBy: input.createdBy,
      lines: [
        { ...settlement, drCr: 'DR', amount, memberId: a.member_id },
        ...this.settlementLines(alloc, a),
        { component: 'LOAN_ADVANCE', drCr: 'CR', amount: alloc.advance, memberId: a.member_id, subLedgerType: 'LOAN_ADV', subLedgerId: a.id },
      ],
    });
    const principalAfter = dec(a.principal_outstanding).minus(alloc.principal);
    const txn = await tx.loanTransaction.create({
      data: {
        id: txnId, account_id: a.id, branch_id: a.branch_id, member_id: a.member_id, txn_type: 'REPAYMENT', value_date: toDbDate(input.valueDate),
        amount: money(amount), principal: money(alloc.principal), interest: money(alloc.interest), penal: money(alloc.penal), charges: money(alloc.charges),
        advance: money(alloc.advance), replay_amount: money(amount), principal_after: money(principalAfter), payment_mode: input.payment.paymentMode,
        payment_ref: input.payment.paymentRef ?? null, bank_account_id: input.payment.bankAccountId ?? null, remarks: input.remarks ?? null,
        voucher_id: voucherId, created_by: input.createdBy,
      },
    });
    await this.storeRows(tx, ctx, after, input.valueDate);
    await tx.loanAccount.update({
      where: { id: a.id },
      data: {
        principal_outstanding: money(principalAfter), interest_received: money(dec(a.interest_received).plus(alloc.interest)),
        penal_received: money(dec(a.penal_received).plus(alloc.penal)), charges_received: money(dec(a.charges_received).plus(alloc.charges)),
        advance_balance: money(dec(a.advance_balance).plus(alloc.advance)), last_txn_date: toDbDate(later(iso(a.last_txn_date), input.valueDate)),
        updated_by: input.createdBy,
      },
    });
    const { closed } = await this.afterPosting(tx, id, today, actor);
    return { txn, closed };
  }

  // ── Part payment ──────────────────────────────────────────────────────────
  /**
   * Part (pre-)payment: settles everything due on the date first, then the rest reduces the principal and the
   * engine recomputes the remaining schedule (REDUCE_TENURE keeps the installment, REDUCE_EMI keeps the count). The
   * new schedule is stored as the next revision; earlier revisions stay as history.
   */
  async partPayment(p: Principal, id: string, dto: LoanPartPaymentInput) {
    const a0 = await this.load(id);
    const amount = new Decimal(dto.amount);
    this.access.assert(p, 'loans.repay', { branchId: a0.branch_id, amount: money(amount) });
    const today = await this.clock.today();
    const notAllowed = (reason: string, params: Record<string, unknown> = {}) =>
      new AppError('LOAN_PART_PAYMENT_NOT_ALLOWED', HttpStatus.UNPROCESSABLE_ENTITY, { reason, ...params });
    return this.prisma.tx(async (tx) => {
      let ctx = await this.lockCtx(tx, id);
      this.assertActive(ctx.a);
      this.assertValueDate(ctx.a, dto.valueDate, today);
      const t = ctx.t;
      if (!t.partPaymentAllowed || t.method === 'FLAT') throw notAllowed('PRODUCT');
      if (!t.partPaymentModes.includes(dto.mode)) throw notAllowed('MODE');
      const actor: Actor = { createdBy: p.userId };
      ctx = (await this.syncAdvance(tx, ctx, dto.valueDate, actor)).ctx;
      const a = ctx.a;
      if (dec(a.advance_balance).gt(0)) throw notAllowed('ADVANCE_HELD', { advance: money(a.advance_balance) });
      const before = this.replay(ctx, dto.valueDate);
      const { dues } = this.duesOn(before, dto.valueDate);
      const prepay = amount.minus(dues);
      if (prepay.lte(0)) throw notAllowed('DUES_PENDING', { dues: money(dues) });
      if (t.partPaymentMinAmount !== null && prepay.lt(t.partPaymentMinAmount)) throw notAllowed('BELOW_MINIMUM', { min: money(new Decimal(t.partPaymentMinAmount)) });
      const after = dues.gt(0) ? this.replay(ctx, dto.valueDate, { date: dto.valueDate, amount: money(dues) }) : before;
      const alloc = this.allocation(before, after);
      if (!alloc.total.eq(dues) || !alloc.advance.isZero()) throw this.mismatch('allocation', { total: money(alloc.total) });

      // Engine recomputation of the remaining schedule.
      const disbursementDate = fromDbDate(a.disbursement_date!);
      const loan = scheduleInput(t, {
        principal: money(a.loan_amount!), ratePercent: a.interest_rate!.toString(), installmentCount: a.installment_count!, disbursementDate,
        firstDueDate: fromDbDate(a.first_due_date!), calendar: await this.calendar(tx, a.branch_id, disbursementDate),
      });
      let res: ReturnType<typeof applyPartPayment>;
      try {
        res = applyPartPayment({ loan, schedule: this.engineRows(ctx.rows), paymentDate: dto.valueDate, amount: money(prepay), mode: dto.mode });
      } catch (e) {
        if (e instanceof FinancialEngineError && e.code === 'LOAN.PART_PAYMENT_EXCEEDS_OUTSTANDING') throw notAllowed('EXCEEDS_OUTSTANDING');
        if (e instanceof FinancialEngineError && e.code === 'LOAN.NO_REMAINING_INSTALLMENTS') throw notAllowed('NO_REMAINING_INSTALLMENTS');
        throw e;
      }
      const principalAfterDues = dec(a.principal_outstanding).minus(alloc.principal);
      if (!ed(res.outstandingBefore).eq(principalAfterDues)) throw this.mismatch('principal', { engine: money(res.outstandingBefore), stored: money(principalAfterDues) });

      const txnId = randomUUID();
      const settlement = await this.posting.settlementAccount(tx, dto.payment.paymentMode, dto.payment.bankAccountId, dto.valueDate, a.branch_id);
      const ref = dto.payment.paymentRef ? ` (ref ${dto.payment.paymentRef})` : '';
      const voucherId = await this.posting.post(tx, {
        eventCode: 'LOAN_REPAYMENT', schemeKey: a.product_id, voucherType: 'RECEIPT', branchId: a.branch_id, valueDate: dto.valueDate,
        narration: `Part payment of loan a/c ${a.account_no} (${dto.mode === 'REDUCE_EMI' ? 'reduce installment' : 'reduce tenure'})${ref}`,
        source: { type: 'LOAN_TXN', id: txnId, purpose: 'PART_PAYMENT' },
        createdBy: p.userId,
        lines: [{ accountId: settlement, drCr: 'DR', amount, memberId: a.member_id }, ...this.settlementLines(alloc, a, prepay)],
      });
      const principalAfter = principalAfterDues.minus(prepay);
      const txn = await tx.loanTransaction.create({
        data: {
          id: txnId, account_id: a.id, branch_id: a.branch_id, member_id: a.member_id, txn_type: 'PART_PAYMENT', value_date: toDbDate(dto.valueDate),
          amount: money(amount), principal: money(alloc.principal), interest: money(alloc.interest), penal: money(alloc.penal), charges: money(alloc.charges),
          prepaid_principal: money(prepay), replay_amount: money(dues), principal_after: money(principalAfter), part_payment_mode: dto.mode,
          payment_mode: dto.payment.paymentMode, payment_ref: dto.payment.paymentRef ?? null, bank_account_id: dto.payment.bankAccountId ?? null,
          remarks: dto.remarks ?? null, voucher_id: voucherId, created_by: p.userId,
        },
      });
      // Close the current revision with its final paid amounts, then write the new one.
      await this.storeRows(tx, ctx, after, dto.valueDate);
      const revision = a.schedule_revision + 1;
      const kept = res.rows.length - res.remainingInstallments;
      await tx.loanInstallment.createMany({
        data: res.rows.map((r, k) => {
          const old = k < kept ? ctx.rows[k] : null;
          return {
            account_id: a.id, revision, installment_no: r.installmentNo, due_date: toDbDate(r.dueDate), opening: money(r.opening), principal: money(r.principal),
            interest: money(r.interest), amount: money(r.emi), closing: money(r.closing), principal_paid: old ? old.principal_paid : '0',
            interest_paid: old ? old.interest_paid : '0', settled_date: old ? old.settled_date : null,
          };
        }),
      });
      await tx.loanScheduleRevision.create({
        data: {
          account_id: a.id, revision, reason: 'PART_PAYMENT', mode: dto.mode, effective_date: toDbDate(dto.valueDate), txn_id: txnId,
          outstanding_before: money(res.outstandingBefore), outstanding_after: money(res.outstandingAfter),
          new_installment_amount: money(res.newInstallmentAmount), remaining_installments: res.remainingInstallments, created_by: p.userId,
        },
      });
      await tx.loanAccount.update({
        where: { id: a.id },
        data: {
          schedule_revision: revision, installment_amount: money(res.newInstallmentAmount), maturity_date: toDbDate(res.rows[res.rows.length - 1].dueDate),
          principal_outstanding: money(principalAfter), interest_received: money(dec(a.interest_received).plus(alloc.interest)),
          penal_received: money(dec(a.penal_received).plus(alloc.penal)), charges_received: money(dec(a.charges_received).plus(alloc.charges)),
          last_txn_date: toDbDate(later(iso(a.last_txn_date), dto.valueDate)), updated_by: p.userId,
        },
      });
      await this.afterPosting(tx, id, today, actor);
      return {
        ...this.txnView(txn), revision, newInstallmentAmount: money(res.newInstallmentAmount), remainingInstallments: res.remainingInstallments,
        outstandingAfter: money(res.outstandingAfter),
      };
    });
  }

  // ── Foreclosure (maker-checker) ───────────────────────────────────────────
  /** Foreclosure quote on a date (engine computeForeclosureQuote on the replay as of that date). */
  quote(ctx: LoanCtx, date: string) {
    const t = ctx.t;
    const disbursementDate = fromDbDate(ctx.a.disbursement_date!);
    if (!t.foreclosureAllowed) throw new AppError('LOAN_FORECLOSURE_NOT_ALLOWED', HttpStatus.UNPROCESSABLE_ENTITY, { reason: 'PRODUCT' });
    if (daysBetween(disbursementDate, date) < t.foreclosureMinDays) {
      throw new AppError('LOAN_FORECLOSURE_NOT_ALLOWED', HttpStatus.UNPROCESSABLE_ENTITY, { reason: 'MIN_DAYS', minDays: t.foreclosureMinDays });
    }
    const overdue = this.replay(ctx, date);
    const q = computeForeclosureQuote({
      schedule: this.engineRows(ctx.rows), disbursementDate, foreclosureDate: date, annualRatePercent: ctx.a.interest_rate!.toString(),
      basis: t.dayCountBasis, overdue, config: foreclosureConfig(t),
    });
    return {
      foreclosureDate: date,
      outstandingPrincipal: money(q.outstandingPrincipal),
      duePrincipal: money(q.duePrincipal),
      futurePrincipal: money(q.futurePrincipal),
      dueInterest: money(q.dueInterest),
      accruedInterest: money(q.accruedInterest),
      penalDue: money(q.penalDue),
      chargesDue: money(q.chargesDue),
      foreclosureCharge: money(q.foreclosureCharge),
      taxOnCharge: money(q.taxOnCharge),
      advanceAdjusted: money(q.advanceAdjusted),
      totalPayable: money(q.totalPayable),
    };
  }

  async foreclosureQuote(p: Principal, id: string, date: string | undefined) {
    const a = await this.load(id);
    this.access.assert(p, 'loans.view', { branchId: a.branch_id });
    const today = await this.clock.today();
    const d = date ?? today;
    this.assertActive(a);
    this.assertValueDate(a, d, today);
    return this.quote(await this.context(this.prisma, a), d);
  }

  async requestForeclosure(p: Principal, id: string, dto: LoanForeclosureInput) {
    const a = await this.load(id);
    this.access.assert(p, 'loans.foreclose', { branchId: a.branch_id });
    const today = await this.clock.today();
    this.assertActive(a);
    this.assertValueDate(a, dto.foreclosureDate, today);
    const q = this.quote(await this.context(this.prisma, a), dto.foreclosureDate);
    const member = await this.prisma.member.findUniqueOrThrow({ where: { id: a.member_id } });
    const payload: ForeclosurePayload = { accountId: id, foreclosureDate: dto.foreclosureDate, reason: dto.reason, payment: dto.payment };
    return this.prisma.tx((tx) =>
      this.approvals.submit(tx, p, {
        actionCode: 'LOAN_FORECLOSURE',
        entityType: 'LOAN_ACCOUNT',
        entityId: id,
        branchId: a.branch_id,
        amount: q.totalPayable,
        payload: payload as unknown as Record<string, unknown>,
        summary: {
          accountNo: a.account_no, memberNo: member.member_no, name: member.full_name, foreclosureDate: dto.foreclosureDate,
          outstandingPrincipal: q.outstandingPrincipal, interest: money(new Decimal(q.dueInterest).plus(q.accruedInterest)), penal: q.penalDue, charges: q.chargesDue,
          foreclosureCharge: q.foreclosureCharge, tax: q.taxOnCharge, advance: q.advanceAdjusted, payable: q.totalPayable,
          paymentMode: dto.payment.paymentMode, reason: dto.reason,
        },
        remarks: dto.reason,
      }),
    );
  }

  /** Approval: recompute the quote under the lock and post the full settlement; the loan closes as FORECLOSED. */
  private async executeForeclosure(tx: Tx, req: ApprovalRequest, checkerId: string | null) {
    const p = req.payload as unknown as ForeclosurePayload;
    let ctx = await this.lockCtx(tx, p.accountId);
    const today = await this.clock.today();
    this.assertActive(ctx.a);
    this.assertValueDate(ctx.a, p.foreclosureDate, today);
    const actor: Actor = { createdBy: req.maker_id, approvedBy: checkerId, approvalId: req.id };
    ctx = (await this.syncAdvance(tx, ctx, p.foreclosureDate, actor)).ctx;
    const a = ctx.a;
    const q = this.quote(ctx, p.foreclosureDate);
    if (!new Decimal(q.outstandingPrincipal).eq(dec(a.principal_outstanding))) {
      throw this.mismatch('principal', { quote: q.outstandingPrincipal, stored: money(a.principal_outstanding) });
    }
    const total = new Decimal(q.totalPayable);
    const advance = new Decimal(q.advanceAdjusted);
    const interest = new Decimal(q.dueInterest).plus(q.accruedInterest);
    const txnId = randomUUID();
    const settlement = await this.posting.settlementAccount(tx, p.payment.paymentMode, p.payment.bankAccountId, p.foreclosureDate, a.branch_id);
    const ref = p.payment.paymentRef ? ` (ref ${p.payment.paymentRef})` : '';
    const voucherId = await this.posting.post(tx, {
      eventCode: 'LOAN_FORECLOSURE', schemeKey: a.product_id, voucherType: total.gt(0) ? 'RECEIPT' : 'JOURNAL', branchId: a.branch_id,
      valueDate: p.foreclosureDate, narration: `Foreclosure of loan a/c ${a.account_no}${ref}`,
      source: { type: 'LOAN_TXN', id: txnId, purpose: 'FORECLOSURE' },
      ...actor,
      lines: [
        { accountId: settlement, drCr: 'DR', amount: total, memberId: a.member_id },
        { component: 'LOAN_ADVANCE', drCr: 'DR', amount: advance, memberId: a.member_id, subLedgerType: 'LOAN_ADV', subLedgerId: a.id },
        { component: 'LOAN_PRINCIPAL', drCr: 'CR', amount: q.outstandingPrincipal, memberId: a.member_id, subLedgerType: 'LOAN', subLedgerId: a.id },
        { component: 'LOAN_INTEREST', drCr: 'CR', amount: interest, memberId: a.member_id },
        { component: 'LOAN_PENAL', drCr: 'CR', amount: q.penalDue, memberId: a.member_id },
        { component: 'LOAN_CHARGES', drCr: 'CR', amount: q.chargesDue, memberId: a.member_id },
        { component: 'FORECLOSURE_CHARGE', drCr: 'CR', amount: q.foreclosureCharge, memberId: a.member_id },
        { component: 'FEE_TAX', drCr: 'CR', amount: q.taxOnCharge, memberId: a.member_id },
      ],
    });
    await tx.loanTransaction.create({
      data: {
        id: txnId, account_id: a.id, branch_id: a.branch_id, member_id: a.member_id, txn_type: 'FORECLOSURE', value_date: toDbDate(p.foreclosureDate),
        amount: money(total), principal: q.outstandingPrincipal, interest: money(interest), penal: q.penalDue, charges: q.chargesDue,
        advance: money(advance.neg()), foreclosure_charge: q.foreclosureCharge, fee_tax: q.taxOnCharge, principal_after: '0',
        payment_mode: p.payment.paymentMode, payment_ref: p.payment.paymentRef ?? null, bank_account_id: p.payment.bankAccountId ?? null,
        remarks: p.reason, voucher_id: voucherId, approval_id: req.id, created_by: req.maker_id,
      },
    });
    // Installments due by the foreclosure date are settled by it; later ones are replaced by the principal repaid.
    for (const row of ctx.rows) {
      if (row.settled_date || fromDbDate(row.due_date) > p.foreclosureDate) continue;
      await tx.loanInstallment.update({
        where: { id: row.id },
        data: { principal_paid: row.principal, interest_paid: row.interest, settled_date: toDbDate(p.foreclosureDate) },
      });
    }
    const updatedBy = checkerId ?? req.maker_id;
    await tx.loanAccount.update({
      where: { id: a.id },
      data: {
        status: 'CLOSED', closure_type: 'FORECLOSED', closed_date: toDbDate(p.foreclosureDate), status_reason: p.reason, principal_outstanding: '0',
        interest_received: money(dec(a.interest_received).plus(interest)), penal_received: money(dec(a.penal_received).plus(q.penalDue)),
        charges_received: money(dec(a.charges_received).plus(q.chargesDue)), advance_balance: '0', dpd: 0, overdue_principal: '0',
        overdue_interest: '0', penal_due: '0', charges_due: '0', last_txn_date: toDbDate(later(iso(a.last_txn_date), p.foreclosureDate)),
        updated_by: updatedBy,
      },
    });
    await this.releaseLinks(tx, a.id, p.foreclosureDate, updatedBy);
    return { ...q, voucherId };
  }

  // ── Charges ───────────────────────────────────────────────────────────────
  /**
   * Levy another charge (cheque bounce, notice, legal). No voucher: it is income when recovered through a repayment.
   * The date must follow the last payment, so earlier allocations never change.
   */
  async levyCharge(p: Principal, id: string, dto: LoanChargeInput) {
    const a0 = await this.load(id);
    this.access.assert(p, 'loans.charges.manage', { branchId: a0.branch_id });
    const today = await this.clock.today();
    return this.prisma.tx(async (tx) => {
      const ctx = await this.lockCtx(tx, id);
      this.assertActive(ctx.a);
      const bad = (reason: string) => new AppError('LOAN_VALUE_DATE_INVALID', HttpStatus.UNPROCESSABLE_ENTITY, { reason });
      if (dto.chargeDate > today) throw bad('FUTURE');
      if (dto.chargeDate < fromDbDate(ctx.a.disbursement_date!)) throw bad('BEFORE_DISBURSEMENT');
      if (ctx.lastPaymentDate && dto.chargeDate <= ctx.lastPaymentDate) throw bad('NOT_AFTER_LAST_PAYMENT');
      const row = await tx.loanCharge.create({
        data: {
          account_id: id, charge_type: dto.chargeType, amount: money(new Decimal(dto.amount)), charge_date: toDbDate(dto.chargeDate),
          remarks: dto.remarks ?? null, created_by: p.userId,
        },
      });
      await this.afterPosting(tx, id, today, { createdBy: p.userId });
      await this.audit.record({ action: 'loans.chargeLevy', entityType: 'LOAN_ACCOUNT', entityId: id, branchId: ctx.a.branch_id, after: row });
      return row;
    });
  }

  // ── Live position ─────────────────────────────────────────────────────────
  async position(db: Db, a: LoanAccount, asOf: string) {
    const ctx = await this.context(db, a);
    return this.summarize(ctx, this.replay(ctx, asOf), asOf);
  }

  // ── Overdue job ───────────────────────────────────────────────────────────
  async startRun(p: Principal, dto: LoanRunInput) {
    if (dto.branchId) this.access.assert(p, 'loans.run', { branchId: dto.branchId });
    else if (p.branchScope('loans.run') !== '*') throw new AppError('FORBIDDEN_BRANCH', HttpStatus.FORBIDDEN, { permission: 'loans.run' });
    const run = await this.prisma.loanRun.create({
      data: { as_of_date: toDbDate(await this.clock.today()), branch_id: dto.branchId ?? null, requested_by: p.userId },
    });
    await this.queue.enqueue(LOAN_RUN_JOB, { runId: run.id }, { jobId: run.id });
    return run;
  }

  runs(p: Principal) {
    const scope = p.branchScope('loans.view');
    return this.prisma.loanRun.findMany({ where: scope === '*' ? {} : { branch_id: { in: scope } }, orderBy: { requested_at: 'desc' }, take: 100 });
  }

  async run(p: Principal, id: string) {
    const run = await this.prisma.loanRun.findUnique({ where: { id } });
    if (!run) throw notFound('loanRun');
    if (run.branch_id) this.access.assert(p, 'loans.view', { branchId: run.branch_id });
    return run;
  }

  /**
   * Job processor (per active loan, each in its own transaction): post advance falling due, refresh DPD / overdue /
   * penal / classification, record the snapshot for the run date and close loans that are fully repaid. Re-running for
   * the same date changes nothing: adjustments are unique per installment and the snapshot is keyed by date.
   */
  async processRun(runId: string) {
    const run = await this.prisma.loanRun.findUnique({ where: { id: runId } });
    if (!run || run.status === 'COMPLETED') return;
    await this.prisma.loanRun.update({ where: { id: runId }, data: { status: 'RUNNING', started_at: new Date() } });
    const asOf = fromDbDate(run.as_of_date);
    try {
      const accounts = await this.prisma.loanAccount.findMany({
        where: { status: 'ACTIVE', disbursement_date: { lte: toDbDate(asOf) }, ...(run.branch_id ? { branch_id: run.branch_id } : {}) },
        select: { id: true, account_no: true },
        orderBy: { account_no: 'asc' },
      });
      let adjustments = 0;
      let changes = 0;
      let closed = 0;
      let overdue = ZERO;
      const errors: { accountNo: string | null; code: string }[] = [];
      for (const acc of accounts) {
        try {
          const r = await this.prisma.tx(async (tx) => {
            let ctx = await this.lockCtx(tx, acc.id);
            if (ctx.a.status !== 'ACTIVE') return null;
            const s = await this.syncAdvance(tx, ctx, asOf, { createdBy: run.requested_by });
            ctx = s.ctx;
            const pos = await this.refreshPosition(tx, ctx, asOf, runId);
            const a = pos.ctx.a;
            const snapshot = {
              run_id: runId, dpd: a.dpd, principal_outstanding: a.principal_outstanding, overdue_principal: a.overdue_principal,
              overdue_interest: a.overdue_interest, penal_due: a.penal_due, charges_due: a.charges_due, advance_balance: a.advance_balance,
              asset_class: pos.assetClass,
            };
            await tx.loanOverdueSnapshot.upsert({
              where: { account_id_as_of_date: { account_id: a.id, as_of_date: toDbDate(asOf) } },
              create: { account_id: a.id, as_of_date: toDbDate(asOf), ...snapshot },
              update: snapshot,
            });
            const isClosed = await this.closeIfRepaid(tx, pos.ctx, pos.r, run.requested_by);
            return { posted: s.posted, changed: pos.changed, isClosed, overdue: dec(a.overdue_principal).plus(dec(a.overdue_interest)) };
          });
          if (r) {
            adjustments += r.posted;
            if (r.changed) changes++;
            if (r.isClosed) closed++;
            overdue = overdue.plus(r.overdue);
          }
        } catch (e) {
          errors.push({ accountNo: acc.account_no, code: e instanceof AppError ? e.code : e instanceof FinancialEngineError ? 'CALCULATION_FAILED' : 'INTERNAL' });
          this.logger.error(`Loan run for ${acc.account_no} failed: ${(e as Error).message}`);
        }
      }
      await this.prisma.loanRun.update({
        where: { id: runId },
        data: {
          status: 'COMPLETED', accounts_checked: accounts.length, adjustments_posted: adjustments, classification_changes: changes,
          accounts_closed: closed, accounts_failed: errors.length, total_overdue: money(overdue), errors: errors as Prisma.InputJsonValue,
          finished_at: new Date(),
        },
      });
    } catch (e) {
      await this.prisma.loanRun.update({
        where: { id: runId },
        data: { status: 'FAILED', errors: [{ accountNo: null, code: 'INTERNAL' }] as Prisma.InputJsonValue, finished_at: new Date() },
      });
      throw e;
    }
  }
}
