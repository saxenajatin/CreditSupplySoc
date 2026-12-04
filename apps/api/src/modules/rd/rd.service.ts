import { HttpStatus, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Prisma, type ApprovalRequest, type RdAccount, type RdTxnType } from '@prisma/client';
import Decimal from 'decimal.js';
import { randomUUID } from 'node:crypto';
import {
  applyRdPayments,
  assessRdDefault,
  compareDates,
  computeRdInterest,
  computeRdPrematureClosure,
  D,
  type BusinessCalendar,
  type RdInstallment,
} from '@cssl/financial-engine';
import {
  rdTermsSchema,
  type RdAgentInput,
  type RdClosureInput,
  type RdCollectionInput,
  type RdListQuery,
  type RdOpenInput,
  type RdPreviewInput,
  type RdSchemeInput,
  type RdStatusRunInput,
  type RdTerms,
} from '@cssl/shared-validation';
import { fromDbDate, toDbDate } from '@cssl/database';
import { PrismaService, Tx } from '../../prisma/prisma.service';
import { AppError, notFound } from '../../common/errors';
import { Principal } from '../rbac/principal';
import { AccessService } from '../rbac/access.service';
import { ApprovalsService } from '../approvals/approvals.service';
import { AuditService } from '../audit/audit.service';
import { SocietyClock } from '../society/society-clock.service';
import { PaymentModeInput, PostingService } from '../accounting/posting.service';
import { QueueService } from '../jobs/queue.service';
import { AgentAllocationService } from '../agents/agent-allocation.service';
import {
  buildCalendar,
  defaultConfig,
  interestTerms,
  lateFeeSplit,
  paymentPolicy,
  planRd,
  prematureConfig,
  rounding,
} from './rd-terms';

type Db = Tx | PrismaService;
/** `agentId` is set internally for cash collected by an agent (never taken from a request body). */
export type Payment = { paymentMode: PaymentModeInput; bankAccountId?: string | null; paymentRef?: string | null; agentId?: string | null };

interface OpeningPayload { accountId: string; openingDate: string; initialDeposit: string; payment: Payment }
interface RenewalInput { schemeId: string; installmentAmount: string; installmentCount: number }
interface ClosurePayload { accountId: string; closureDate: string; reason: string; waiveLateFee: boolean; payment: Payment; renewal: RenewalInput | null }

export interface CollectInput {
  amount: Decimal;
  lateFee: Decimal;
  valueDate: string;
  payment: Payment;
  remarks?: string | null;
  createdBy: string;
  approvedBy?: string | null;
  approvalId?: string | null;
}

export const STATUS_JOB = 'rd.status';

const EVENT: Record<RdTxnType, string> = { COLLECTION: 'RD_COLLECTION', INTEREST: 'RD_INTEREST', CLOSURE: 'RD_CLOSURE' };
const LIVE = ['ACTIVE', 'MATURED'] as const;
const dec = (v: Prisma.Decimal | Decimal | string | null | undefined) => new Decimal(v === null || v === undefined ? 0 : v.toString());
const iso = (d: Date | null | undefined) => (d ? fromDbDate(d) : null);
const money = (v: { toFixed(n: number): string }) => v.toFixed(2);

/**
 * Recurring deposits (rules Phase 5). The installment schedule, late fees, missed/default assessment, maturity and
 * premature closure all come from the financial engine; this service stores the results and posts the vouchers.
 * Every money movement follows the plan's data flow: lock the account row, compute with the engine, then post the
 * voucher and update the account in one transaction.
 */
@Injectable()
export class RdService implements OnModuleInit {
  private readonly logger = new Logger('RD');

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly approvals: ApprovalsService,
    private readonly audit: AuditService,
    private readonly clock: SocietyClock,
    private readonly posting: PostingService,
    private readonly queue: QueueService,
    private readonly allocations: AgentAllocationService,
  ) {}

  onModuleInit() {
    this.approvals.register('RD_ACCOUNT_OPENING', {
      execute: (tx, req, checkerId) => this.executeOpening(tx, req, checkerId),
      onReject: async (tx, req, checkerId) => {
        const p = req.payload as unknown as OpeningPayload;
        await tx.rdAccount.update({ where: { id: p.accountId }, data: { status: 'REJECTED', approval_state: 'REJECTED', updated_by: checkerId } });
      },
    });
    this.approvals.register('RD_CLOSURE', { execute: (tx, req, checkerId) => this.executeClosure(tx, req, checkerId) });
    this.queue.register(STATUS_JOB, (data) => this.processStatusRun(String(data.runId)));
  }

  terms(a: { terms: Prisma.JsonValue }): RdTerms {
    return rdTermsSchema.parse(a.terms);
  }

  // ── Schemes ───────────────────────────────────────────────────────────────
  async schemes() {
    const rows = await this.prisma.rdScheme.findMany({ orderBy: { code: 'asc' }, include: { _count: { select: { accounts: true } } } });
    return rows.map(({ _count, ...s }) => ({ ...s, account_count: _count.accounts }));
  }

  async createScheme(p: Principal, dto: RdSchemeInput) {
    if (await this.prisma.rdScheme.findUnique({ where: { code: dto.code } })) throw new AppError('RD_SCHEME_CODE_EXISTS', HttpStatus.CONFLICT);
    const row = await this.prisma.rdScheme.create({
      data: {
        code: dto.code, name: dto.name, name_gu: dto.nameGu ?? null, description: dto.description ?? null, status: dto.status,
        frequency: dto.terms.frequency, terms: dto.terms as Prisma.InputJsonValue, created_by: p.userId, updated_by: p.userId,
      },
    });
    await this.audit.record({ action: 'rd.schemeCreate', entityType: 'RD_SCHEME', entityId: row.id, after: row });
    return row;
  }

  /** Scheme edits apply to accounts opened afterwards; existing accounts keep their snapshot (rules §7). */
  async updateScheme(p: Principal, id: string, dto: RdSchemeInput) {
    const before = await this.prisma.rdScheme.findUnique({ where: { id }, include: { _count: { select: { accounts: true } } } });
    if (!before) throw notFound('rdScheme');
    const inUse = before._count.accounts > 0;
    if (inUse && (dto.code !== before.code || dto.terms.frequency !== before.frequency)) {
      throw new AppError('IMMUTABLE_RECORD', HttpStatus.CONFLICT, { reason: 'SCHEME_IN_USE' });
    }
    if (dto.code !== before.code && (await this.prisma.rdScheme.findUnique({ where: { code: dto.code } }))) {
      throw new AppError('RD_SCHEME_CODE_EXISTS', HttpStatus.CONFLICT);
    }
    const after = await this.prisma.rdScheme.update({
      where: { id },
      data: {
        code: dto.code, name: dto.name, name_gu: dto.nameGu ?? null, description: dto.description ?? null, status: dto.status,
        frequency: dto.terms.frequency, terms: dto.terms as Prisma.InputJsonValue, updated_by: p.userId,
      },
    });
    await this.audit.record({ action: 'rd.schemeUpdate', entityType: 'RD_SCHEME', entityId: id, before, after });
    return after;
  }

  // ── Calendar and schedule ─────────────────────────────────────────────────
  /** Business calendar of a branch (weekly off days + holiday register) from `from` onwards. */
  async calendar(db: Db, branchId: string, from: string): Promise<BusinessCalendar> {
    const branch = await db.branch.findUniqueOrThrow({ where: { id: branchId }, select: { weekly_off_days: true } });
    const rows = await db.holiday.findMany({
      where: { scope_key: { in: ['*', branchId] }, holiday_date: { gte: toDbDate(from) } },
      select: { scope_key: true, holiday_date: true, is_working: true },
    });
    return buildCalendar(branch.weekly_off_days, rows.map((r) => ({ scopeKey: r.scope_key, date: fromDbDate(r.holiday_date), isWorking: r.is_working })), branchId);
  }

  private assertInstallmentTerms(t: RdTerms, amount: Decimal, count: number) {
    if (count < t.minInstallments || count > t.maxInstallments) {
      throw new AppError('RD_TERMS_VIOLATION', HttpStatus.UNPROCESSABLE_ENTITY, { field: 'installmentCount', min: t.minInstallments, max: t.maxInstallments });
    }
    if (amount.lt(t.minInstallmentAmount) || (t.maxInstallmentAmount !== null && amount.gt(t.maxInstallmentAmount))) {
      throw new AppError('RD_TERMS_VIOLATION', HttpStatus.UNPROCESSABLE_ENTITY, {
        field: 'installmentAmount', min: money(new Decimal(t.minInstallmentAmount)), max: t.maxInstallmentAmount === null ? null : money(new Decimal(t.maxInstallmentAmount)),
      });
    }
    if (t.installmentMultiple !== null && !amount.mod(t.installmentMultiple).isZero()) {
      throw new AppError('RD_TERMS_VIOLATION', HttpStatus.UNPROCESSABLE_ENTITY, { field: 'installmentAmount', multiple: money(new Decimal(t.installmentMultiple)) });
    }
  }

  /** Schedule preview for the opening form. Nothing is stored. */
  async preview(p: Principal, dto: RdPreviewInput) {
    this.access.assert(p, 'rd.open', { branchId: dto.branchId });
    const scheme = await this.activeScheme(this.prisma, dto.schemeId);
    const terms = this.terms(scheme);
    const amount = new Decimal(dto.installmentAmount);
    this.assertInstallmentTerms(terms, amount, dto.installmentCount);
    const plan = planRd(terms, {
      openingDate: dto.openingDate, installmentCount: dto.installmentCount, installmentAmount: money(amount),
      calendar: await this.calendar(this.prisma, dto.branchId, dto.openingDate),
    });
    return {
      firstDueDate: plan.firstDueDate, maturityDate: plan.maturityDate, projectedMaturity: plan.projectedMaturity,
      projectedInterest: plan.projectedInterest, totalDeposits: money(amount.mul(dto.installmentCount)),
      installments: plan.installments.map((i) => ({ installmentNo: i.installmentNo, dueDate: i.dueDate, scheduledDate: i.scheduledDate, amount: money(i.amount) })),
    };
  }

  private async activeScheme(db: Db, id: string) {
    const scheme = await db.rdScheme.findUnique({ where: { id } });
    if (!scheme || scheme.status !== 'ACTIVE') throw new AppError('RD_SCHEME_INACTIVE', HttpStatus.UNPROCESSABLE_ENTITY);
    return scheme;
  }

  // ── Agents ────────────────────────────────────────────────────────────────
  /** Active staff users holding the field agent role for the branch (or for all branches). */
  async agents(branchId: string) {
    return this.prisma.user.findMany({
      where: {
        status: 'ACTIVE', user_type: 'STAFF',
        roles: { some: { role: { code: 'FIELD_AGENT' }, OR: [{ branch_id: null }, { branch_id: branchId }] } },
      },
      select: { id: true, username: true, full_name: true, full_name_gu: true },
      orderBy: { full_name: 'asc' },
    });
  }

  private async assertAgent(db: Db, agentUserId: string, branchId: string) {
    const ok = await db.user.count({
      where: {
        id: agentUserId, status: 'ACTIVE', user_type: 'STAFF',
        roles: { some: { role: { code: 'FIELD_AGENT' }, OR: [{ branch_id: null }, { branch_id: branchId }] } },
      },
    });
    if (!ok) throw new AppError('RD_AGENT_INVALID', HttpStatus.UNPROCESSABLE_ENTITY);
  }

  async assignAgent(p: Principal, id: string, dto: RdAgentInput) {
    const a = await this.load(id);
    this.access.assert(p, 'rd.agents.assign', { branchId: a.branch_id });
    if (a.status === 'CLOSED' || a.status === 'REJECTED') throw new AppError('RD_ACCOUNT_NOT_ACTIVE', HttpStatus.CONFLICT, { status: a.status });
    if (dto.agentUserId) await this.assertAgent(this.prisma, dto.agentUserId, a.branch_id);
    const today = await this.clock.today();
    const after = await this.prisma.tx(async (tx) => {
      const row = await tx.rdAccount.update({ where: { id }, data: { agent_user_id: dto.agentUserId ?? null, updated_by: p.userId } });
      await this.allocations.syncRd(tx, id, dto.agentUserId ?? null, today, p.userId, dto.reason ?? null);
      return row;
    });
    await this.audit.record({
      action: 'rd.agentAssign', entityType: 'RD_ACCOUNT', entityId: id,
      before: { agentUserId: a.agent_user_id }, after: { agentUserId: after.agent_user_id, reason: dto.reason ?? null },
    });
    return { agentUserId: after.agent_user_id };
  }

  // ── Queries ───────────────────────────────────────────────────────────────
  async list(p: Principal, q: RdListQuery) {
    const term = q.q?.trim();
    const where: Prisma.RdAccountWhereInput = {
      ...this.access.branchFilter(p, 'rd.view'),
      ...(q.branchId ? { branch_id: q.branchId } : {}),
      ...(q.schemeId ? { scheme_id: q.schemeId } : {}),
      ...(q.memberId ? { member_id: q.memberId } : {}),
      ...(q.agentUserId ? { agent_user_id: q.agentUserId } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.defaulted ? { is_default: true } : {}),
      ...(term
        ? {
            OR: [
              { account_no: { contains: term, mode: 'insensitive' } },
              { member: { member_no: { contains: term, mode: 'insensitive' } } },
              { member: { name_search: { contains: term.toLowerCase().replace(/\s+/g, ' ') } } },
              { member: { full_name_gu: { contains: term } } },
              { member: { mobile: { contains: term } } },
            ],
          }
        : {}),
    };
    const [data, total] = await Promise.all([
      this.prisma.rdAccount.findMany({
        where,
        orderBy: [{ created_at: 'desc' }],
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
        select: {
          id: true, account_no: true, status: true, frequency: true, installment_amount: true, installment_count: true,
          paid_installments: true, overdue_installments: true, missed_count: true, is_default: true, balance: true,
          opened_date: true, maturity_date: true, branch_id: true,
          member: { select: { id: true, member_no: true, full_name: true, full_name_gu: true, mobile: true } },
          scheme: { select: { id: true, code: true, name: true, name_gu: true } },
          agent: { select: { id: true, full_name: true, full_name_gu: true } },
        },
      }),
      this.prisma.rdAccount.count({ where }),
    ]);
    return { data, total, page: q.page, pageSize: q.pageSize };
  }

  private async load(id: string) {
    const a = await this.prisma.rdAccount.findUnique({ where: { id } });
    if (!a) throw notFound('rdAccount');
    return a;
  }

  /**
   * Engine view of an account as of a date: the stored schedule with every posted collection applied.
   * `extra` adds a not-yet-posted collection (used to test whether it would be accepted).
   */
  private async engineState(db: Db, a: RdAccount, terms: RdTerms, asOf: string, extra?: { date: string; amount: string }) {
    const [rows, collections] = await Promise.all([
      db.rdInstallment.findMany({ where: { account_id: a.id }, orderBy: { installment_no: 'asc' } }),
      db.rdTransaction.findMany({ where: { account_id: a.id, txn_type: 'COLLECTION' }, orderBy: [{ value_date: 'asc' }, { posted_at: 'asc' }], select: { value_date: true, amount: true } }),
    ]);
    const schedule: RdInstallment[] = rows.map((r) => ({ installmentNo: r.installment_no, dueDate: fromDbDate(r.due_date), scheduledDate: fromDbDate(r.scheduled_date), amount: D(money(r.amount)) }));
    const payments = collections.map((c) => ({ date: fromDbDate(c.value_date), amount: money(c.amount) }));
    if (extra) payments.push(extra);
    const app = applyRdPayments(schedule, payments, asOf, paymentPolicy(terms));
    const status = assessRdDefault(app, asOf, defaultConfig(terms));
    return { rows, app, status, newIndex: extra ? payments.length - 1 : -1 };
  }

  async get(p: Principal, id: string) {
    const a = await this.prisma.rdAccount.findUnique({
      where: { id },
      include: {
        member: { select: { id: true, member_no: true, full_name: true, full_name_gu: true, mobile: true, status: true, branch_id: true } },
        scheme: { select: { id: true, code: true, name: true, name_gu: true } },
        agent: { select: { id: true, username: true, full_name: true, full_name_gu: true } },
        renewed_from: { select: { id: true, account_no: true } },
        renewal: { select: { id: true, account_no: true } },
      },
    });
    if (!a) throw notFound('rdAccount');
    this.access.assert(p, 'rd.view', { branchId: a.branch_id });
    const today = await this.clock.today();
    const asOf = a.closed_date ? fromDbDate(a.closed_date) : today;
    const terms = this.terms(a);
    const [branch, pending, state] = await Promise.all([
      this.prisma.branch.findUnique({ where: { id: a.branch_id }, select: { id: true, code: true, name: true, name_gu: true } }),
      this.prisma.approvalRequest.findMany({
        where: { entity_type: 'RD_ACCOUNT', entity_id: id, status: 'PENDING' },
        select: { id: true, action_code: true, created_at: true, summary: true },
      }),
      this.engineState(this.prisma, a, terms, asOf),
    ]);
    const fees = lateFeeSplit(state.app.installments);
    const unpaidDue = state.app.installments.filter((i) => !i.balance.isZero() && compareDates(i.dueDate, asOf) <= 0);
    const next = state.app.installments.find((i) => !i.balance.isZero() && compareDates(i.dueDate, asOf) > 0) ?? null;
    return {
      ...a,
      branch,
      pendingApprovals: pending,
      position: {
        asOf,
        dueNow: money(unpaidDue.reduce((s, i) => s.plus(i.balance.toFixed(2)), new Decimal(0))),
        dueInstallments: unpaidDue.length,
        nextDueDate: next?.dueDate ?? null,
        nextDueAmount: next ? money(next.balance) : null,
        lateFeePayable: money(Decimal.max(new Decimal(fees.payable).minus(dec(a.late_fee_collected)), 0)),
        lateFeeAccruing: fees.accruing,
        missedCount: state.status.missedCount,
        isDefault: state.status.isDefault,
        advanceInstallments: state.app.advanceInstallmentCount,
      },
      schedule: state.app.installments.map((i) => ({
        installmentNo: i.installmentNo, dueDate: i.dueDate, amount: money(i.amount), paidAmount: money(i.paidAmount), balance: money(i.balance),
        status: i.status, paidDate: i.paidDate, paidInAdvance: i.paidInAdvance, delayDays: i.delayDays, lateFee: money(i.lateFee),
      })),
    };
  }

  async transactions(p: Principal, id: string) {
    const a = await this.load(id);
    this.access.assert(p, 'rd.view', { branchId: a.branch_id });
    return this.txnRows(id);
  }

  txnRows(accountId: string) {
    return this.prisma.$queryRaw<
      { id: string; txn_type: RdTxnType; amount: Prisma.Decimal; late_fee: Prisma.Decimal; penalty: Prisma.Decimal; cash_amount: Prisma.Decimal; balance_after: Prisma.Decimal; value_date: Date; payment_mode: string | null; payment_ref: string | null; remarks: string | null; voucher_id: string; voucher_no: string; posted_at: Date }[]
    >`
      SELECT t.id, t.txn_type, t.amount, t.late_fee, t.penalty, t.cash_amount, t.balance_after, t.value_date, t.payment_mode::text AS payment_mode,
             t.payment_ref, t.remarks, t.voucher_id, v.voucher_no, t.posted_at
        FROM cssl_rd_transactions t JOIN cssl_accounting_vouchers v ON v.id = t.voucher_id
       WHERE t.account_id = ${accountId}::uuid
       ORDER BY t.value_date, t.posted_at`;
  }

  // ── Guards ────────────────────────────────────────────────────────────────
  private async lock(tx: Tx, id: string) {
    await tx.$queryRaw`SELECT id FROM cssl_rd_accounts WHERE id = ${id}::uuid FOR UPDATE`;
    return tx.rdAccount.findUniqueOrThrow({ where: { id } });
  }

  private assertCollectable(a: RdAccount, valueDate: string, today: string) {
    // A matured account still takes a collection dated on or before its maturity date (late data entry).
    if (a.status !== 'ACTIVE' && a.status !== 'MATURED') throw new AppError('RD_ACCOUNT_NOT_ACTIVE', HttpStatus.CONFLICT, { status: a.status });
    const bad = (reason: string) => new AppError('RD_VALUE_DATE_INVALID', HttpStatus.UNPROCESSABLE_ENTITY, { reason });
    if (valueDate > today) throw bad('FUTURE');
    if (valueDate < fromDbDate(a.opened_date)) throw bad('BEFORE_OPENING');
    // Collections are applied in date order; a back-dated one would re-allocate installments already settled.
    const last = iso(a.last_txn_date);
    if (last && valueDate < last) throw bad('BEFORE_LAST_TXN');
    if (a.maturity_date && valueDate > fromDbDate(a.maturity_date)) throw bad('AFTER_MATURITY');
  }

  // ── Posting ───────────────────────────────────────────────────────────────
  private async createTxn(
    tx: Tx,
    a: RdAccount,
    data: { id: string; type: RdTxnType; amount: Decimal; lateFee?: Decimal; penalty?: Decimal; cash: Decimal; balanceAfter: Decimal; valueDate: string; payment?: Payment | null; remarks?: string | null; voucherId: string; approvalId?: string | null; createdBy: string },
  ) {
    return tx.rdTransaction.create({
      data: {
        id: data.id, account_id: a.id, branch_id: a.branch_id, txn_type: data.type, amount: money(data.amount),
        late_fee: money(data.lateFee ?? new Decimal(0)), penalty: money(data.penalty ?? new Decimal(0)), cash_amount: money(data.cash),
        balance_after: money(data.balanceAfter), value_date: toDbDate(data.valueDate), payment_mode: data.payment?.paymentMode ?? null,
        payment_ref: data.payment?.paymentRef ?? null, bank_account_id: data.payment?.bankAccountId ?? null, remarks: data.remarks ?? null,
        voucher_id: data.voucherId, approval_id: data.approvalId ?? null, created_by: data.createdBy,
      },
    });
  }

  /**
   * Validate and post one collection on a locked account: engine acceptance (advance / partial / schedule complete),
   * late fee within what is payable, then the voucher (Dr cash/bank; Cr RD deposit; Cr late fee income).
   */
  private async collectLocked(tx: Tx, a: RdAccount, input: CollectInput, today: string) {
    this.assertCollectable(a, input.valueDate, today);
    const terms = this.terms(a);
    const state = await this.engineState(tx, a, terms, input.valueDate, { date: input.valueDate, amount: money(input.amount) });
    const rejected = state.app.rejected.find((r) => r.paymentIndex === state.newIndex);
    if (rejected) {
      throw new AppError('RD_PAYMENT_REJECTED', HttpStatus.UNPROCESSABLE_ENTITY, { reason: rejected.reason, accepted: money(input.amount.minus(money(rejected.amount))) });
    }
    const payable = Decimal.max(new Decimal(lateFeeSplit(state.app.installments).payable).minus(dec(a.late_fee_collected)), 0);
    if (input.lateFee.gt(payable)) throw new AppError('RD_LATE_FEE_EXCEEDS_DUE', HttpStatus.UNPROCESSABLE_ENTITY, { due: money(payable) });

    const txnId = randomUUID();
    const settlement = await this.posting.settlementSide(tx, input.payment, input.valueDate, a.branch_id);
    const cash = input.amount.plus(input.lateFee);
    const ref = input.payment.paymentRef ? ` (ref ${input.payment.paymentRef})` : '';
    const voucherId = await this.posting.post(tx, {
      eventCode: EVENT.COLLECTION,
      schemeKey: a.scheme_id,
      voucherType: 'RECEIPT',
      branchId: a.branch_id,
      valueDate: input.valueDate,
      narration: `RD installment collection, a/c ${a.account_no}${ref}`,
      source: { type: 'RD_TXN', id: txnId, purpose: 'COLLECTION' },
      createdBy: input.createdBy,
      approvedBy: input.approvedBy ?? null,
      approvalId: input.approvalId ?? null,
      lines: [
        { ...settlement, drCr: 'DR', amount: cash, memberId: a.member_id },
        { component: 'RD_DEPOSIT', drCr: 'CR', amount: input.amount, memberId: a.member_id, subLedgerType: 'RD', subLedgerId: a.id },
        { component: 'RD_LATE_FEE', drCr: 'CR', amount: input.lateFee, memberId: a.member_id },
      ],
    });
    const balance = dec(a.balance).plus(input.amount);
    const txn = await this.createTxn(tx, a, {
      id: txnId, type: 'COLLECTION', amount: input.amount, lateFee: input.lateFee, cash, balanceAfter: balance, valueDate: input.valueDate,
      payment: input.payment, remarks: input.remarks, voucherId, approvalId: input.approvalId, createdBy: input.createdBy,
    });
    const updated = await tx.rdAccount.update({
      where: { id: a.id },
      data: {
        balance: money(balance), total_deposited: money(dec(a.total_deposited).plus(input.amount)),
        late_fee_collected: money(dec(a.late_fee_collected).plus(input.lateFee)), last_txn_date: toDbDate(input.valueDate), updated_by: input.createdBy,
      },
    });
    await this.refreshLocked(tx, updated, today);
    return txn;
  }

  /**
   * Store the engine's view as of `asOf` on a locked account: installment paid amounts and statuses, progress counters,
   * missed count and default flag. With `markMatured` (the status job) an active account whose maturity date has
   * passed becomes MATURED.
   */
  private async refreshLocked(tx: Tx, a: RdAccount, asOf: string, markMatured = false) {
    const terms = this.terms(a);
    const { rows, app, status } = await this.engineState(tx, a, terms, asOf);
    const changed = app.installments
      .map((s, i) => ({ row: rows[i], s }))
      .filter(({ row, s }) => money(row.paid_amount) !== money(s.paidAmount) || iso(row.paid_date) !== s.paidDate || row.status !== s.status);
    if (changed.length) {
      await tx.$executeRaw`
        UPDATE cssl_rd_installments i
           SET paid_amount = v.paid, paid_date = NULLIF(v.paid_date, '')::date, status = v.status::cssl_enum_rd_installment_status
          FROM unnest(${changed.map((c) => c.row.id)}::uuid[], ${changed.map((c) => money(c.s.paidAmount))}::numeric[],
                      ${changed.map((c) => c.s.paidDate ?? '')}::text[], ${changed.map((c) => c.s.status)}::text[]) AS v(id, paid, paid_date, status)
         WHERE i.id = v.id`;
    }
    const matured = markMatured && a.status === 'ACTIVE' && !!a.maturity_date && asOf > fromDbDate(a.maturity_date);
    await tx.rdAccount.update({
      where: { id: a.id },
      data: {
        paid_installments: app.installments.filter((i) => i.status === 'PAID').length,
        overdue_installments: app.installments.filter((i) => i.isOverdue).length,
        missed_count: status.missedCount,
        is_default: status.isDefault,
        status_as_of_date: toDbDate(asOf),
        ...(matured ? { status: 'MATURED' as const } : {}),
      },
    });
    return { matured, isDefault: status.isDefault };
  }

  // ── Opening (maker-checker) ───────────────────────────────────────────────
  /** Insert an account with its engine-generated schedule. */
  private async createAccount(
    tx: Tx,
    data: { memberId: string; branchId: string; schemeId: string; terms: RdTerms; openingDate: string; amount: Decimal; count: number; agentUserId: string | null; remarks: string | null; createdBy: string; renewedFromId?: string | null; active?: { accountNo: string } },
  ) {
    const plan = planRd(data.terms, {
      openingDate: data.openingDate, installmentCount: data.count, installmentAmount: money(data.amount),
      calendar: await this.calendar(tx, data.branchId, data.openingDate),
    });
    const account = await tx.rdAccount.create({
      data: {
        member_id: data.memberId, branch_id: data.branchId, scheme_id: data.schemeId, terms: data.terms as Prisma.InputJsonValue,
        frequency: data.terms.frequency, installment_amount: money(data.amount), installment_count: data.count,
        opened_date: toDbDate(data.openingDate), first_due_date: toDbDate(plan.firstDueDate), maturity_date: toDbDate(plan.maturityDate),
        projected_maturity: plan.projectedMaturity, agent_user_id: data.agentUserId, remarks: data.remarks, renewed_from_id: data.renewedFromId ?? null,
        created_by: data.createdBy, updated_by: data.createdBy,
        ...(data.active ? { account_no: data.active.accountNo, status: 'ACTIVE' as const, approval_state: 'APPROVED' as const } : {}),
      },
    });
    await tx.rdInstallment.createMany({
      data: plan.installments.map((i) => ({
        account_id: account.id, installment_no: i.installmentNo, scheduled_date: toDbDate(i.scheduledDate), due_date: toDbDate(i.dueDate), amount: money(i.amount),
      })),
    });
    if (data.agentUserId) await this.allocations.syncRd(tx, account.id, data.agentUserId, data.openingDate, data.createdBy, null);
    return { account, plan };
  }

  async open(p: Principal, dto: RdOpenInput) {
    const member = await this.prisma.member.findUnique({ where: { id: dto.memberId } });
    if (!member) throw notFound('member');
    this.access.assert(p, 'rd.open', { branchId: member.branch_id });
    if (member.status !== 'ACTIVE') throw new AppError('MEMBER_NOT_ACTIVE', HttpStatus.CONFLICT);
    const scheme = await this.activeScheme(this.prisma, dto.schemeId);
    const terms = this.terms(scheme);
    const amount = new Decimal(dto.installmentAmount);
    this.assertInstallmentTerms(terms, amount, dto.installmentCount);
    const today = await this.clock.today();
    if (dto.openingDate > today) {
      throw new AppError('VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY, undefined, [{ field: 'openingDate', code: 'validation:futureDate' }]);
    }
    if (member.admission_date && dto.openingDate < fromDbDate(member.admission_date)) {
      throw new AppError('RD_VALUE_DATE_INVALID', HttpStatus.UNPROCESSABLE_ENTITY, { reason: 'BEFORE_ADMISSION' });
    }
    if (dto.agentUserId) await this.assertAgent(this.prisma, dto.agentUserId, member.branch_id);
    const deposit = new Decimal(dto.initialDeposit);
    return this.prisma.tx(async (tx) => {
      const { account, plan } = await this.createAccount(tx, {
        memberId: member.id, branchId: member.branch_id, schemeId: scheme.id, terms, openingDate: dto.openingDate, amount, count: dto.installmentCount,
        agentUserId: dto.agentUserId ?? null, remarks: dto.remarks ?? null, createdBy: p.userId,
      });
      if (deposit.gt(0)) {
        // The deposit is posted on approval; check now that the schedule will accept it.
        const state = await this.engineState(tx, account, terms, dto.openingDate, { date: dto.openingDate, amount: money(deposit) });
        const rejected = state.app.rejected.find((r) => r.paymentIndex === state.newIndex);
        if (rejected) {
          throw new AppError('RD_PAYMENT_REJECTED', HttpStatus.UNPROCESSABLE_ENTITY, { reason: rejected.reason, accepted: money(deposit.minus(money(rejected.amount))) });
        }
      }
      const payload: OpeningPayload = { accountId: account.id, openingDate: dto.openingDate, initialDeposit: money(deposit), payment: dto.payment };
      const approval = await this.approvals.submit(tx, p, {
        actionCode: 'RD_ACCOUNT_OPENING',
        entityType: 'RD_ACCOUNT',
        entityId: account.id,
        branchId: member.branch_id,
        amount: money(deposit),
        payload: payload as unknown as Record<string, unknown>,
        summary: {
          memberNo: member.member_no, name: member.full_name, scheme: scheme.code, frequency: terms.frequency, installmentAmount: money(amount),
          installmentCount: dto.installmentCount, maturityDate: plan.maturityDate, projectedMaturity: plan.projectedMaturity, amount: money(deposit),
          paymentMode: dto.payment.paymentMode,
        },
        remarks: dto.remarks,
      });
      return { id: account.id, approval };
    });
  }

  private async executeOpening(tx: Tx, req: ApprovalRequest, checkerId: string | null) {
    const p = req.payload as unknown as OpeningPayload;
    const a = await this.lock(tx, p.accountId);
    if (a.status !== 'PENDING_APPROVAL') throw new AppError('RD_INVALID_STATUS_TRANSITION', HttpStatus.CONFLICT, { from: a.status });
    const member = await tx.member.findUniqueOrThrow({ where: { id: a.member_id } });
    if (member.status !== 'ACTIVE') throw new AppError('MEMBER_NOT_ACTIVE', HttpStatus.CONFLICT);
    const actor = checkerId ?? req.maker_id;
    const accountNo = await this.nextNumber(tx, a.branch_id, p.openingDate);
    const opened = await tx.rdAccount.update({ where: { id: a.id }, data: { account_no: accountNo, status: 'ACTIVE', approval_state: 'APPROVED', updated_by: actor } });
    const deposit = new Decimal(p.initialDeposit);
    const today = await this.clock.today();
    let voucherId: string | null = null;
    if (deposit.gt(0)) {
      const txn = await this.collectLocked(tx, opened, {
        amount: deposit, lateFee: new Decimal(0), valueDate: p.openingDate, payment: p.payment, createdBy: req.maker_id, approvedBy: checkerId, approvalId: req.id,
      }, today);
      voucherId = txn.voucher_id;
    } else {
      await this.refreshLocked(tx, opened, today);
    }
    return { accountNo, voucherId };
  }

  private async nextNumber(tx: Tx, branchId: string, date: string) {
    return (await tx.$queryRaw<{ n: string }[]>`SELECT cssl_fn_next_number('RD_ACCOUNT', ${branchId}::uuid, ${date}::date) AS n`)[0].n;
  }

  // ── Collection (no approval) ──────────────────────────────────────────────
  async collect(p: Principal, id: string, dto: RdCollectionInput) {
    const a = await this.load(id);
    const amount = new Decimal(dto.amount);
    const lateFee = new Decimal(dto.lateFee);
    this.access.assert(p, 'rd.collect', { branchId: a.branch_id, amount: money(amount.plus(lateFee)) });
    const today = await this.clock.today();
    return this.prisma.tx(async (tx) => {
      const locked = await this.lock(tx, id);
      return this.collectLocked(tx, locked, { amount, lateFee, valueDate: dto.valueDate, payment: dto.payment, remarks: dto.remarks, createdBy: p.userId }, today);
    });
  }

  /** Collection inside the caller's transaction (agent collections): locks the account and posts as above. */
  async collectInTx(tx: Tx, id: string, input: CollectInput, today: string) {
    const locked = await this.lock(tx, id);
    return this.collectLocked(tx, locked, input, today);
  }

  // ── Closure: maturity or premature (maker-checker), optional renewal ─────
  /**
   * What a closure on `closureDate` pays. On or after the maturity date: deposits + interest to the maturity date at the
   * contracted rate. Before it: the scheme's premature rules (lock-in, reduced or fixed rate, no-interest window, penalty).
   * Late fees that became payable and were not collected are deducted unless waived.
   */
  async quote(db: Db, a: RdAccount, closureDate: string, waiveLateFee: boolean) {
    const terms = this.terms(a);
    const maturityDate = fromDbDate(a.maturity_date!);
    const closureType = closureDate >= maturityDate ? ('MATURITY' as const) : ('PREMATURE' as const);
    const { app } = await this.engineState(db, a, terms, closureDate);
    const deposits = app.appliedPayments.map((d) => ({ date: d.date, amount: d.amount }));
    let interest: Decimal;
    let ratePercent: string;
    let penalty = new Decimal(0);
    if (closureType === 'MATURITY') {
      interest = deposits.length ? new Decimal(money(computeRdInterest(deposits, maturityDate, interestTerms(terms)).interest)) : new Decimal(0);
      ratePercent = terms.interestRate;
    } else {
      if (!terms.prematureAllowed) throw new AppError('RD_PREMATURE_NOT_ALLOWED', HttpStatus.UNPROCESSABLE_ENTITY);
      const r = computeRdPrematureClosure({
        openingDate: fromDbDate(a.opened_date), closureDate, deposits, terms: interestTerms(terms), config: prematureConfig(terms), penaltyRounding: rounding(terms),
      });
      if (!r.allowed) throw new AppError('RD_LOCK_IN_NOT_COMPLETED', HttpStatus.UNPROCESSABLE_ENTITY, { lockInMonths: terms.lockInMonths });
      interest = new Decimal(money(r.interest));
      penalty = new Decimal(money(r.penalty));
      ratePercent = r.applicableRatePercent.toString();
    }
    const balance = dec(a.balance);
    const gross = balance.plus(interest);
    penalty = Decimal.min(penalty, gross);
    const lateFeeDue = Decimal.max(new Decimal(lateFeeSplit(app.installments).payable).minus(dec(a.late_fee_collected)), 0);
    const lateFeeDeducted = waiveLateFee ? new Decimal(0) : Decimal.min(lateFeeDue, gross.minus(penalty));
    return {
      closureType, closureDate, maturityDate, ratePercent,
      deposits: money(balance), interest: money(interest), penalty: money(penalty),
      lateFeeDue: money(lateFeeDue), lateFeeDeducted: money(lateFeeDeducted), lateFeeWaived: money(lateFeeDue.minus(lateFeeDeducted)),
      payout: money(gross.minus(penalty).minus(lateFeeDeducted)),
      missedInstallments: app.installments.filter((i) => !i.balance.isZero()).length,
    };
  }

  private assertClosable(a: RdAccount, closureDate: string, today: string) {
    if (a.status !== 'ACTIVE' && a.status !== 'MATURED') throw new AppError('RD_ACCOUNT_NOT_ACTIVE', HttpStatus.CONFLICT, { status: a.status });
    const bad = (reason: string) => new AppError('RD_VALUE_DATE_INVALID', HttpStatus.UNPROCESSABLE_ENTITY, { reason });
    if (closureDate > today) throw bad('FUTURE');
    if (closureDate < fromDbDate(a.opened_date)) throw bad('BEFORE_OPENING');
    const last = iso(a.last_txn_date);
    if (last && closureDate < last) throw bad('BEFORE_LAST_TXN');
  }

  async closureQuote(p: Principal, id: string, closureDate: string | undefined, waiveLateFee: boolean) {
    const a = await this.load(id);
    this.access.assert(p, 'rd.view', { branchId: a.branch_id });
    const today = await this.clock.today();
    const date = closureDate ?? today;
    this.assertClosable(a, date, today);
    return this.quote(this.prisma, a, date, waiveLateFee);
  }

  private async assertRenewal(db: Db, a: RdAccount, closureType: 'MATURITY' | 'PREMATURE', renewal: RenewalInput) {
    if (closureType !== 'MATURITY') throw new AppError('RD_RENEWAL_NOT_ALLOWED', HttpStatus.UNPROCESSABLE_ENTITY);
    const scheme = await this.activeScheme(db, renewal.schemeId);
    const terms = this.terms(scheme);
    this.assertInstallmentTerms(terms, new Decimal(renewal.installmentAmount), renewal.installmentCount);
    const member = await db.member.findUniqueOrThrow({ where: { id: a.member_id } });
    if (member.status !== 'ACTIVE') throw new AppError('MEMBER_NOT_ACTIVE', HttpStatus.CONFLICT);
    return { scheme, terms };
  }

  async requestClosure(p: Principal, id: string, dto: RdClosureInput) {
    const a = await this.load(id);
    this.access.assert(p, 'rd.close', { branchId: a.branch_id });
    const today = await this.clock.today();
    this.assertClosable(a, dto.closureDate, today);
    const q = await this.quote(this.prisma, a, dto.closureDate, dto.waiveLateFee);
    const renewal = dto.renewal ?? null;
    if (renewal) await this.assertRenewal(this.prisma, a, q.closureType, renewal);
    const member = await this.prisma.member.findUniqueOrThrow({ where: { id: a.member_id } });
    const payload: ClosurePayload = { accountId: id, closureDate: dto.closureDate, reason: dto.reason, waiveLateFee: dto.waiveLateFee, payment: dto.payment, renewal };
    return this.prisma.tx((tx) =>
      this.approvals.submit(tx, p, {
        actionCode: 'RD_CLOSURE',
        entityType: 'RD_ACCOUNT',
        entityId: id,
        branchId: a.branch_id,
        amount: q.payout,
        payload: payload as unknown as Record<string, unknown>,
        summary: {
          accountNo: a.account_no, memberNo: member.member_no, name: member.full_name, closureType: q.closureType, deposits: q.deposits,
          interest: q.interest, penalty: q.penalty, lateFee: q.lateFeeDeducted, payout: q.payout, paymentMode: dto.payment.paymentMode,
          renewal: renewal ? `${renewal.installmentCount} × ${new Decimal(renewal.installmentAmount).toFixed(2)}` : null, reason: dto.reason,
        },
        remarks: dto.reason,
      }),
    );
  }

  private async executeClosure(tx: Tx, req: ApprovalRequest, checkerId: string | null) {
    const p = req.payload as unknown as ClosurePayload;
    let a = await this.lock(tx, p.accountId);
    const today = await this.clock.today();
    this.assertClosable(a, p.closureDate, today);
    // Recomputed under the lock: the approved request carries the rules, not the amounts.
    const q = await this.quote(tx, a, p.closureDate, p.waiveLateFee);
    const actor = checkerId ?? req.maker_id;
    const audit = { createdBy: req.maker_id, approvalId: req.id };
    const interest = new Decimal(q.interest);
    if (interest.gt(0)) {
      const txnId = randomUUID();
      const voucherId = await this.posting.post(tx, {
        eventCode: EVENT.INTEREST, schemeKey: a.scheme_id, voucherType: 'JOURNAL', branchId: a.branch_id, valueDate: p.closureDate,
        narration: `Interest on RD a/c ${a.account_no} (${q.closureType === 'MATURITY' ? 'maturity' : 'premature closure'} at ${q.ratePercent}%)`,
        // Keyed by account: the database itself rejects a second interest credit for the same account.
        source: { type: 'RD_INTEREST', id: a.id, purpose: 'CLOSURE' },
        createdBy: req.maker_id, approvedBy: checkerId, approvalId: req.id,
        lines: [
          { component: 'INTEREST_EXPENSE', drCr: 'DR', amount: interest },
          { component: 'RD_DEPOSIT', drCr: 'CR', amount: interest, memberId: a.member_id, subLedgerType: 'RD', subLedgerId: a.id },
        ],
      });
      const balance = dec(a.balance).plus(interest);
      await this.createTxn(tx, a, { id: txnId, type: 'INTEREST', amount: interest, cash: new Decimal(0), balanceAfter: balance, valueDate: p.closureDate, voucherId, ...audit });
      a = await tx.rdAccount.update({ where: { id: a.id }, data: { balance: money(balance), updated_by: actor } });
    }
    const amount = dec(a.balance);
    const penalty = new Decimal(q.penalty);
    const lateFee = new Decimal(q.lateFeeDeducted);
    const payout = amount.minus(penalty).minus(lateFee);
    let voucherId: string | null = null;
    if (amount.gt(0)) {
      const txnId = randomUUID();
      const settlement = await this.posting.settlementAccount(tx, p.payment.paymentMode, p.payment.bankAccountId, p.closureDate, a.branch_id);
      const ref = p.payment.paymentRef ? ` (ref ${p.payment.paymentRef})` : '';
      voucherId = await this.posting.post(tx, {
        eventCode: EVENT.CLOSURE, schemeKey: a.scheme_id, voucherType: 'PAYMENT', branchId: a.branch_id, valueDate: p.closureDate,
        narration: `${q.closureType === 'MATURITY' ? 'Maturity' : 'Premature closure'} payout of RD a/c ${a.account_no}${ref}`,
        source: { type: 'RD_CLOSURE', id: a.id, purpose: 'PAYOUT' },
        createdBy: req.maker_id, approvedBy: checkerId, approvalId: req.id,
        lines: [
          { component: 'RD_DEPOSIT', drCr: 'DR', amount, memberId: a.member_id, subLedgerType: 'RD', subLedgerId: a.id },
          { accountId: settlement, drCr: 'CR', amount: payout, memberId: a.member_id },
          { component: 'RD_PENALTY', drCr: 'CR', amount: penalty, memberId: a.member_id },
          { component: 'RD_LATE_FEE', drCr: 'CR', amount: lateFee, memberId: a.member_id },
        ],
      });
      await this.createTxn(tx, a, {
        id: txnId, type: 'CLOSURE', amount, lateFee, penalty, cash: payout, balanceAfter: new Decimal(0), valueDate: p.closureDate,
        payment: p.payment, remarks: p.reason, voucherId, ...audit,
      });
    }
    await tx.rdAccount.update({
      where: { id: a.id },
      data: {
        status: 'CLOSED', closure_type: q.closureType, closed_date: toDbDate(p.closureDate), status_reason: p.reason, balance: '0',
        late_fee_collected: money(dec(a.late_fee_collected).plus(lateFee)), last_txn_date: toDbDate(p.closureDate), updated_by: actor,
      },
    });

    let renewal: { accountId: string; accountNo: string } | null = null;
    if (p.renewal) {
      const { scheme, terms } = await this.assertRenewal(tx, a, q.closureType, p.renewal);
      const accountNo = await this.nextNumber(tx, a.branch_id, p.closureDate);
      const { account } = await this.createAccount(tx, {
        memberId: a.member_id, branchId: a.branch_id, schemeId: scheme.id, terms, openingDate: p.closureDate,
        amount: new Decimal(p.renewal.installmentAmount), count: p.renewal.installmentCount, agentUserId: a.agent_user_id,
        remarks: p.reason, createdBy: req.maker_id, renewedFromId: a.id, active: { accountNo },
      });
      await this.refreshLocked(tx, account, today);
      renewal = { accountId: account.id, accountNo };
    }
    return { closureType: q.closureType, interest: q.interest, penalty: q.penalty, lateFee: q.lateFeeDeducted, payout: money(payout), voucherId, renewal };
  }

  /** Accounts that hold money or are being opened block member closure. */
  async openAccountCount(db: Db, memberId: string) {
    return db.rdAccount.count({ where: { member_id: memberId, status: { in: ['PENDING_APPROVAL', ...LIVE] } } });
  }

  // ── Status job: maturity and missed / default tracking ───────────────────
  async startStatusRun(p: Principal, dto: RdStatusRunInput) {
    if (dto.branchId) this.access.assert(p, 'rd.status.run', { branchId: dto.branchId });
    else if (p.branchScope('rd.status.run') !== '*') throw new AppError('FORBIDDEN_BRANCH', HttpStatus.FORBIDDEN, { permission: 'rd.status.run' });
    const run = await this.prisma.rdStatusRun.create({
      data: { as_of_date: toDbDate(await this.clock.today()), branch_id: dto.branchId ?? null, requested_by: p.userId },
    });
    await this.queue.enqueue(STATUS_JOB, { runId: run.id }, { jobId: run.id });
    return run;
  }

  statusRuns(p: Principal) {
    const scope = p.branchScope('rd.view');
    return this.prisma.rdStatusRun.findMany({ where: scope === '*' ? {} : { branch_id: { in: scope } }, orderBy: { requested_at: 'desc' }, take: 100 });
  }

  async statusRun(p: Principal, id: string) {
    const run = await this.prisma.rdStatusRun.findUnique({ where: { id } });
    if (!run) throw notFound('rdStatusRun');
    if (run.branch_id) this.access.assert(p, 'rd.view', { branchId: run.branch_id });
    return run;
  }

  /** Job processor. Each account is refreshed in its own transaction; a failure on one never blocks the rest. Idempotent. */
  async processStatusRun(runId: string) {
    const run = await this.prisma.rdStatusRun.findUnique({ where: { id: runId } });
    if (!run || run.status === 'COMPLETED') return;
    await this.prisma.rdStatusRun.update({ where: { id: runId }, data: { status: 'RUNNING', started_at: new Date() } });
    const asOf = fromDbDate(run.as_of_date);
    try {
      const accounts = await this.prisma.rdAccount.findMany({
        where: { status: 'ACTIVE', ...(run.branch_id ? { branch_id: run.branch_id } : {}) },
        select: { id: true, account_no: true },
        orderBy: { account_no: 'asc' },
      });
      let matured = 0;
      let defaulted = 0;
      const errors: { accountNo: string | null; code: string }[] = [];
      for (const acc of accounts) {
        try {
          const r = await this.prisma.tx(async (tx) => {
            const a = await this.lock(tx, acc.id);
            return a.status === 'ACTIVE' ? this.refreshLocked(tx, a, asOf, true) : null;
          });
          if (r?.matured) matured++;
          if (r?.isDefault) defaulted++;
        } catch (e) {
          errors.push({ accountNo: acc.account_no, code: e instanceof AppError ? e.code : 'INTERNAL' });
          this.logger.error(`Status refresh for ${acc.account_no} failed: ${(e as Error).message}`);
        }
      }
      await this.prisma.rdStatusRun.update({
        where: { id: runId },
        data: {
          status: 'COMPLETED', accounts_checked: accounts.length, accounts_matured: matured, accounts_defaulted: defaulted,
          accounts_failed: errors.length, errors: errors as Prisma.InputJsonValue, finished_at: new Date(),
        },
      });
    } catch (e) {
      await this.prisma.rdStatusRun.update({
        where: { id: runId },
        data: { status: 'FAILED', errors: [{ accountNo: null, code: 'INTERNAL' }] as Prisma.InputJsonValue, finished_at: new Date() },
      });
      throw e;
    }
  }

  // ── Documents ─────────────────────────────────────────────────────────────
  async documentData(p: Principal, id: string) {
    const account = await this.get(p, id);
    return { account, txns: await this.txnRows(id) };
  }
}
