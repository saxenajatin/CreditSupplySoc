import { HttpStatus, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Prisma, type ApprovalRequest, type SavingsAccount, type SavingsTxnType } from '@prisma/client';
import Decimal from 'decimal.js';
import { randomUUID } from 'node:crypto';
import { addDays, checkWithdrawal, compareDates, computeSavingsInterest, endOfMonth, isEndOfMonth } from '@cssl/financial-engine';
import {
  POSTING_FREQUENCY_MONTHS,
  savingsTermsSchema,
  type SavingsClosureInput,
  type SavingsInterestRunInput,
  type SavingsListQuery,
  type SavingsOpenInput,
  type SavingsSchemeInput,
  type SavingsStatusChangeInput,
  type SavingsTerms,
  type SavingsTxnInput,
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

type Db = Tx | PrismaService;
/** `agentId` is set internally for cash collected by an agent (never taken from a request body). */
export type Payment = { paymentMode: PaymentModeInput; bankAccountId?: string | null; paymentRef?: string | null; agentId?: string | null };
type Direction = 'CREDIT' | 'DEBIT';

interface OpeningPayload { accountId: string; openingDate: string; openingDeposit: string; payment: Payment }
interface WithdrawalPayload { accountId: string; amount: string; valueDate: string; payment: Payment; remarks?: string | null }
interface StatusPayload { accountId: string; action: SavingsStatusChangeInput['action']; freezeType?: 'DEBIT' | 'TOTAL' | null; reason: string }
interface ClosurePayload { accountId: string; closureDate: string; reason: string; payment: Payment }

interface PostTxnInput {
  type: SavingsTxnType;
  amount: Decimal;
  valueDate: string;
  payment?: Payment | null;
  remarks?: string | null;
  createdBy: string;
  approvedBy?: string | null;
  approvalId?: string | null;
  interest?: { from: string; to: string; runId?: string | null };
}

export const INTEREST_JOB = 'savings.interest';

const EVENT: Record<SavingsTxnType, string> = {
  DEPOSIT: 'SAVINGS_DEPOSIT',
  WITHDRAWAL: 'SAVINGS_WITHDRAWAL',
  INTEREST: 'SAVINGS_INTEREST',
  CLOSURE: 'SAVINGS_CLOSURE',
};
const isCredit = (t: SavingsTxnType) => t === 'DEPOSIT' || t === 'INTEREST';
const dec = (v: Prisma.Decimal | string | null | undefined) => new Decimal(v === null || v === undefined ? 0 : v.toString());
const iso = (d: Date | null | undefined) => (d ? fromDbDate(d) : null);
const maxIso = (a: string | null, b: string) => (a && a > b ? a : b);

/** True when `periodEnd` is an interest credit date for the frequency (month ends counted from the FY start month). */
export function isInterestPostingDate(periodEnd: string, frequency: SavingsTerms['postingFrequency'], fyStartMonth: number) {
  if (!isEndOfMonth(periodEnd)) return false;
  const month = Number(periodEnd.slice(5, 7));
  const monthOfFy = ((month - fyStartMonth + 12) % 12) + 1;
  return monthOfFy % POSTING_FREQUENCY_MONTHS[frequency] === 0;
}

/**
 * Savings accounts (rules Phase 7). Money moves follow the plan's data flow: lock the account row,
 * compute with the financial engine, then post the voucher and update the account in one transaction.
 */
@Injectable()
export class SavingsService implements OnModuleInit {
  private readonly logger = new Logger('Savings');

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly approvals: ApprovalsService,
    private readonly audit: AuditService,
    private readonly clock: SocietyClock,
    private readonly posting: PostingService,
    private readonly queue: QueueService,
  ) {}

  onModuleInit() {
    this.approvals.register('SAVINGS_ACCOUNT_OPENING', {
      execute: (tx, req, checkerId) => this.executeOpening(tx, req, checkerId),
      onReject: async (tx, req, checkerId) => {
        const p = req.payload as unknown as OpeningPayload;
        await tx.savingsAccount.update({ where: { id: p.accountId }, data: { status: 'REJECTED', approval_state: 'REJECTED', updated_by: checkerId } });
      },
    });
    this.approvals.register('SAVINGS_WITHDRAWAL', { execute: (tx, req, checkerId) => this.executeWithdrawal(tx, req, checkerId) });
    this.approvals.register('SAVINGS_STATUS_CHANGE', { execute: (tx, req, checkerId) => this.executeStatusChange(tx, req, checkerId) });
    this.approvals.register('SAVINGS_CLOSURE', { execute: (tx, req, checkerId) => this.executeClosure(tx, req, checkerId) });
    this.queue.register(INTEREST_JOB, (data) => this.processInterestRun(String(data.runId)));
  }

  terms(a: { terms: Prisma.JsonValue }): SavingsTerms {
    return savingsTermsSchema.parse(a.terms);
  }

  // ── Schemes ───────────────────────────────────────────────────────────────
  async schemes() {
    const rows = await this.prisma.savingsScheme.findMany({ orderBy: { code: 'asc' }, include: { _count: { select: { accounts: true } } } });
    return rows.map(({ _count, ...s }) => ({ ...s, account_count: _count.accounts }));
  }

  async createScheme(p: Principal, dto: SavingsSchemeInput) {
    if (await this.prisma.savingsScheme.findUnique({ where: { code: dto.code } })) throw new AppError('SAVINGS_SCHEME_CODE_EXISTS', HttpStatus.CONFLICT);
    const row = await this.prisma.savingsScheme.create({
      data: {
        code: dto.code, name: dto.name, name_gu: dto.nameGu ?? null, description: dto.description ?? null, status: dto.status,
        terms: dto.terms as Prisma.InputJsonValue, created_by: p.userId, updated_by: p.userId,
      },
    });
    await this.audit.record({ action: 'savings.schemeCreate', entityType: 'SAVINGS_SCHEME', entityId: row.id, after: row });
    return row;
  }

  /** Scheme edits apply to accounts opened afterwards; existing accounts keep their snapshot (rules §7). */
  async updateScheme(p: Principal, id: string, dto: SavingsSchemeInput) {
    const before = await this.prisma.savingsScheme.findUnique({ where: { id }, include: { _count: { select: { accounts: true } } } });
    if (!before) throw notFound('savingsScheme');
    if (dto.code !== before.code) {
      if (before._count.accounts > 0) throw new AppError('IMMUTABLE_RECORD', HttpStatus.CONFLICT, { reason: 'SCHEME_IN_USE' });
      if (await this.prisma.savingsScheme.findUnique({ where: { code: dto.code } })) throw new AppError('SAVINGS_SCHEME_CODE_EXISTS', HttpStatus.CONFLICT);
    }
    const after = await this.prisma.savingsScheme.update({
      where: { id },
      data: {
        code: dto.code, name: dto.name, name_gu: dto.nameGu ?? null, description: dto.description ?? null, status: dto.status,
        terms: dto.terms as Prisma.InputJsonValue, updated_by: p.userId,
      },
    });
    await this.audit.record({ action: 'savings.schemeUpdate', entityType: 'SAVINGS_SCHEME', entityId: id, before, after });
    return after;
  }

  // ── Queries ───────────────────────────────────────────────────────────────
  async list(p: Principal, q: SavingsListQuery) {
    const term = q.q?.trim();
    const where: Prisma.SavingsAccountWhereInput = {
      ...this.access.branchFilter(p, 'savings.view'),
      ...(q.branchId ? { branch_id: q.branchId } : {}),
      ...(q.schemeId ? { scheme_id: q.schemeId } : {}),
      ...(q.memberId ? { member_id: q.memberId } : {}),
      ...(q.status ? { status: q.status } : {}),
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
      this.prisma.savingsAccount.findMany({
        where,
        orderBy: [{ created_at: 'desc' }],
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
        select: {
          id: true, account_no: true, status: true, freeze_type: true, balance: true, opened_date: true, branch_id: true,
          member: { select: { id: true, member_no: true, full_name: true, full_name_gu: true, mobile: true } },
          scheme: { select: { id: true, code: true, name: true, name_gu: true } },
        },
      }),
      this.prisma.savingsAccount.count({ where }),
    ]);
    return { data, total, page: q.page, pageSize: q.pageSize };
  }

  private async load(id: string) {
    const a = await this.prisma.savingsAccount.findUnique({ where: { id } });
    if (!a) throw notFound('savingsAccount');
    return a;
  }

  async get(p: Principal, id: string) {
    const a = await this.prisma.savingsAccount.findUnique({
      where: { id },
      include: {
        member: { select: { id: true, member_no: true, full_name: true, full_name_gu: true, mobile: true, status: true, branch_id: true } },
        scheme: { select: { id: true, code: true, name: true, name_gu: true } },
      },
    });
    if (!a) throw notFound('savingsAccount');
    this.access.assert(p, 'savings.view', { branchId: a.branch_id });
    const [branch, pending] = await Promise.all([
      this.prisma.branch.findUnique({ where: { id: a.branch_id }, select: { id: true, code: true, name: true, name_gu: true } }),
      this.prisma.approvalRequest.findMany({
        where: { entity_type: 'SAVINGS_ACCOUNT', entity_id: id, status: 'PENDING' },
        select: { id: true, action_code: true, created_at: true, summary: true },
      }),
    ]);
    const today = await this.clock.today();
    const accrual = ['ACTIVE', 'FROZEN'].includes(a.status) ? await this.interestFor(this.prisma, a, this.terms(a), today) : null;
    return {
      ...a,
      branch,
      pendingApprovals: pending,
      accruedInterest: accrual ? { fromDate: accrual.from, toDate: today, amount: accrual.result.interest.toFixed(2) } : null,
    };
  }

  async transactions(p: Principal, id: string, from?: string | null, to?: string | null) {
    const a = await this.load(id);
    this.access.assert(p, 'savings.view', { branchId: a.branch_id });
    return this.txnRows(id, from, to);
  }

  txnRows(accountId: string, from?: string | null, to?: string | null) {
    return this.prisma.$queryRaw<
      { id: string; txn_type: SavingsTxnType; amount: Prisma.Decimal; balance_after: Prisma.Decimal; value_date: Date; payment_mode: string | null; payment_ref: string | null; remarks: string | null; interest_from_date: Date | null; interest_to_date: Date | null; voucher_id: string; voucher_no: string; posted_at: Date }[]
    >`
      SELECT t.id, t.txn_type, t.amount, t.balance_after, t.value_date, t.payment_mode::text AS payment_mode, t.payment_ref, t.remarks,
             t.interest_from_date, t.interest_to_date, t.voucher_id, v.voucher_no, t.posted_at
        FROM cssl_savings_transactions t JOIN cssl_accounting_vouchers v ON v.id = t.voucher_id
       WHERE t.account_id = ${accountId}::uuid
         AND (${from ?? null}::date IS NULL OR t.value_date >= ${from ?? null}::date)
         AND (${to ?? null}::date IS NULL OR t.value_date <= ${to ?? null}::date)
       ORDER BY t.value_date, t.posted_at`;
  }

  /** Balance at the start of `date` (sum of all transactions dated before it). */
  async balanceBefore(db: Db, accountId: string, date: string): Promise<Decimal> {
    const [row] = await db.$queryRaw<{ b: Prisma.Decimal | null }[]>`
      SELECT SUM(CASE WHEN txn_type IN ('WITHDRAWAL', 'CLOSURE') THEN -amount ELSE amount END) AS b
        FROM cssl_savings_transactions WHERE account_id = ${accountId}::uuid AND value_date < ${date}::date`;
    return dec(row?.b);
  }

  /** Statement data: balance before `from` plus the transactions in range, each with its running balance. */
  async statement(p: Principal, id: string, from?: string | null, to?: string | null) {
    const account = await this.get(p, id);
    const opening = from ? await this.balanceBefore(this.prisma, id, from) : new Decimal(0);
    const rows = await this.txnRows(id, from, to);
    let running = opening;
    const lines = rows.map((r) => {
      running = isCredit(r.txn_type) ? running.plus(dec(r.amount)) : running.minus(dec(r.amount));
      return { ...r, running: running.toFixed(2) };
    });
    return { account, opening: opening.toFixed(2), closing: running.toFixed(2), lines };
  }

  // ── Interest calculation (financial engine) ───────────────────────────────
  /** Interest earned since the last credit up to `toDate`, or null when nothing is due. */
  async interestFor(db: Db, a: SavingsAccount, terms: SavingsTerms, toDate: string) {
    const from = a.interest_credited_to_date ? addDays(fromDbDate(a.interest_credited_to_date), 1) : fromDbDate(a.opened_date);
    if (compareDates(from, toDate) > 0) return null;
    const opening = await this.balanceBefore(db, a.id, from);
    const txns = await db.savingsTransaction.findMany({
      where: { account_id: a.id, value_date: { gte: toDbDate(from), lte: toDbDate(toDate) } },
      select: { txn_type: true, amount: true, value_date: true },
    });
    const result = computeSavingsInterest({
      openingBalance: opening.toFixed(2),
      transactions: txns.map((t) => ({ date: fromDbDate(t.value_date), amount: (isCredit(t.txn_type) ? dec(t.amount) : dec(t.amount).negated()).toFixed(2) })),
      fromDate: from,
      toDate,
      annualRatePercent: terms.interestRate,
      method: terms.interestMethod,
      basis: terms.dayCountBasis,
      minBalanceFromDay: terms.minBalanceFromDay,
      rounding: { mode: terms.roundingMode, unit: terms.roundingUnit },
      minimumPostingAmount: terms.minInterestPosting,
    });
    return { from, to: toDate, result };
  }

  // ── Guards ────────────────────────────────────────────────────────────────
  private async lock(tx: Tx, id: string) {
    await tx.$queryRaw`SELECT id FROM cssl_savings_accounts WHERE id = ${id}::uuid FOR UPDATE`;
    return tx.savingsAccount.findUniqueOrThrow({ where: { id } });
  }

  private assertCanTransact(a: SavingsAccount, direction: Direction) {
    if (a.status === 'FROZEN' && (a.freeze_type === 'TOTAL' || direction === 'DEBIT')) {
      throw new AppError('SAVINGS_ACCOUNT_FROZEN', HttpStatus.CONFLICT, { freezeType: a.freeze_type });
    }
    if (a.status !== 'ACTIVE' && a.status !== 'FROZEN') throw new AppError('SAVINGS_ACCOUNT_NOT_ACTIVE', HttpStatus.CONFLICT, { status: a.status });
  }

  private assertValueDate(a: SavingsAccount, valueDate: string, today: string, direction: Direction) {
    const bad = (reason: string) => new AppError('SAVINGS_VALUE_DATE_INVALID', HttpStatus.UNPROCESSABLE_ENTITY, { reason });
    if (valueDate > today) throw bad('FUTURE');
    if (valueDate < fromDbDate(a.opened_date)) throw bad('BEFORE_OPENING');
    const credited = iso(a.interest_credited_to_date);
    if (credited && valueDate <= credited) throw bad('INTEREST_CREDITED');
    // Debits are posted in date order so the balance never goes negative on any past day.
    const last = iso(a.last_txn_date);
    if (direction === 'DEBIT' && last && valueDate < last) throw bad('BEFORE_LAST_TXN');
  }

  private assertDepositLimits(a: SavingsAccount, terms: SavingsTerms, amount: Decimal) {
    if (terms.maxDepositPerTxn !== null && amount.gt(terms.maxDepositPerTxn)) {
      throw new AppError('SAVINGS_LIMIT_EXCEEDED', HttpStatus.UNPROCESSABLE_ENTITY, { limit: 'maxDepositPerTxn', max: new Decimal(terms.maxDepositPerTxn).toFixed(2) });
    }
    if (terms.maxBalance !== null && dec(a.balance).plus(amount).gt(terms.maxBalance)) {
      throw new AppError('SAVINGS_LIMIT_EXCEEDED', HttpStatus.UNPROCESSABLE_ENTITY, { limit: 'maxBalance', max: new Decimal(terms.maxBalance).toFixed(2) });
    }
  }

  private async assertWithdrawalAllowed(db: Db, a: SavingsAccount, terms: SavingsTerms, amount: Decimal, valueDate: string, today: string) {
    this.assertCanTransact(a, 'DEBIT');
    this.assertValueDate(a, valueDate, today, 'DEBIT');
    if (terms.maxWithdrawalPerTxn !== null && amount.gt(terms.maxWithdrawalPerTxn)) {
      throw new AppError('SAVINGS_LIMIT_EXCEEDED', HttpStatus.UNPROCESSABLE_ENTITY, { limit: 'maxWithdrawalPerTxn', max: new Decimal(terms.maxWithdrawalPerTxn).toFixed(2) });
    }
    if (terms.maxWithdrawalsPerMonth !== null && terms.maxWithdrawalsPerMonth !== undefined) {
      const count = await db.savingsTransaction.count({
        where: { account_id: a.id, txn_type: 'WITHDRAWAL', value_date: { gte: toDbDate(`${valueDate.slice(0, 7)}-01`), lte: toDbDate(endOfMonth(valueDate)) } },
      });
      if (count >= terms.maxWithdrawalsPerMonth) {
        throw new AppError('SAVINGS_LIMIT_EXCEEDED', HttpStatus.UNPROCESSABLE_ENTITY, { limit: 'maxWithdrawalsPerMonth', max: terms.maxWithdrawalsPerMonth });
      }
    }
    const check = checkWithdrawal(dec(a.balance).toFixed(2), amount.toFixed(2), terms.minBalance);
    if (!check.allowed) {
      const available = Decimal.max(dec(a.balance).minus(terms.minBalance), 0);
      throw new AppError('SAVINGS_MIN_BALANCE', HttpStatus.UNPROCESSABLE_ENTITY, { available: available.toFixed(2), minBalance: new Decimal(terms.minBalance).toFixed(2) });
    }
  }

  // ── Posting ───────────────────────────────────────────────────────────────
  /** Post one savings transaction: voucher + transaction row + account summary, in the caller's transaction. */
  private async postTxn(tx: Tx, a: SavingsAccount, input: PostTxnInput) {
    const balance = dec(a.balance);
    const after = isCredit(input.type) ? balance.plus(input.amount) : balance.minus(input.amount);
    if (after.isNeg()) throw new AppError('SAVINGS_MIN_BALANCE', HttpStatus.UNPROCESSABLE_ENTITY, { available: balance.toFixed(2) });
    const txnId = randomUUID();
    const sub = { memberId: a.member_id, subLedgerType: 'SAVINGS', subLedgerId: a.id };
    const settlement = input.type === 'INTEREST'
      ? null
      : input.type === 'DEPOSIT'
        ? await this.posting.settlementSide(tx, input.payment!, input.valueDate, a.branch_id)
        : { accountId: await this.posting.settlementAccount(tx, input.payment!.paymentMode, input.payment!.bankAccountId, input.valueDate, a.branch_id), subLedgerType: null, subLedgerId: null };
    const ref = input.payment?.paymentRef ? ` (ref ${input.payment.paymentRef})` : '';
    const narrations: Record<SavingsTxnType, string> = {
      DEPOSIT: `Deposit to savings a/c ${a.account_no}${ref}`,
      WITHDRAWAL: `Withdrawal from savings a/c ${a.account_no}${ref}`,
      INTEREST: `Interest on savings a/c ${a.account_no} for ${input.interest?.from} to ${input.interest?.to}`,
      CLOSURE: `Closure payout of savings a/c ${a.account_no}${ref}`,
    };
    const lines =
      input.type === 'DEPOSIT'
        ? [
            { ...settlement!, drCr: 'DR' as const, amount: input.amount, memberId: a.member_id },
            { component: 'SAVINGS_DEPOSIT', drCr: 'CR' as const, amount: input.amount, ...sub },
          ]
        : input.type === 'INTEREST'
          ? [
              { component: 'INTEREST_EXPENSE', drCr: 'DR' as const, amount: input.amount },
              { component: 'SAVINGS_DEPOSIT', drCr: 'CR' as const, amount: input.amount, ...sub },
            ]
          : [
              { component: 'SAVINGS_DEPOSIT', drCr: 'DR' as const, amount: input.amount, ...sub },
              { ...settlement!, drCr: 'CR' as const, amount: input.amount, memberId: a.member_id },
            ];
    const voucherId = await this.posting.post(tx, {
      eventCode: EVENT[input.type],
      schemeKey: a.scheme_id,
      voucherType: input.type === 'DEPOSIT' ? 'RECEIPT' : input.type === 'INTEREST' ? 'JOURNAL' : 'PAYMENT',
      branchId: a.branch_id,
      valueDate: input.valueDate,
      narration: narrations[input.type],
      // Interest is keyed by account + period so the database itself rejects a second credit for the same period.
      source: input.type === 'INTEREST' ? { type: 'SAVINGS_INTEREST', id: a.id, purpose: `PERIOD:${input.interest!.to}` } : { type: 'SAVINGS_TXN', id: txnId, purpose: input.type },
      createdBy: input.createdBy,
      approvedBy: input.approvedBy ?? null,
      approvalId: input.approvalId ?? null,
      lines,
    });
    const txn = await tx.savingsTransaction.create({
      data: {
        id: txnId, account_id: a.id, branch_id: a.branch_id, txn_type: input.type, amount: input.amount.toFixed(2),
        balance_after: after.toFixed(2), value_date: toDbDate(input.valueDate), payment_mode: input.payment?.paymentMode ?? null,
        payment_ref: input.payment?.paymentRef ?? null, bank_account_id: input.payment?.bankAccountId ?? null,
        interest_from_date: input.interest ? toDbDate(input.interest.from) : null, interest_to_date: input.interest ? toDbDate(input.interest.to) : null,
        interest_run_id: input.interest?.runId ?? null, remarks: input.remarks ?? null, voucher_id: voucherId,
        approval_id: input.approvalId ?? null, created_by: input.createdBy,
      },
    });
    const updated = await tx.savingsAccount.update({
      where: { id: a.id },
      data: {
        balance: after.toFixed(2),
        last_txn_date: toDbDate(maxIso(iso(a.last_txn_date), input.valueDate)),
        ...(input.interest ? { interest_credited_to_date: toDbDate(input.interest.to) } : {}),
        updated_by: input.createdBy,
      },
    });
    return { txn, account: updated };
  }

  // ── Opening (maker-checker) ───────────────────────────────────────────────
  async open(p: Principal, dto: SavingsOpenInput) {
    const member = await this.prisma.member.findUnique({ where: { id: dto.memberId } });
    if (!member) throw notFound('member');
    this.access.assert(p, 'savings.open', { branchId: member.branch_id });
    if (member.status !== 'ACTIVE') throw new AppError('MEMBER_NOT_ACTIVE', HttpStatus.CONFLICT);
    const scheme = await this.prisma.savingsScheme.findUnique({ where: { id: dto.schemeId } });
    if (!scheme || scheme.status !== 'ACTIVE') throw new AppError('SAVINGS_SCHEME_INACTIVE', HttpStatus.UNPROCESSABLE_ENTITY);
    const terms = this.terms(scheme);
    const today = await this.clock.today();
    if (dto.openingDate > today) {
      throw new AppError('VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY, undefined, [{ field: 'openingDate', code: 'validation:futureDate' }]);
    }
    if (member.admission_date && dto.openingDate < fromDbDate(member.admission_date)) {
      throw new AppError('SAVINGS_VALUE_DATE_INVALID', HttpStatus.UNPROCESSABLE_ENTITY, { reason: 'BEFORE_ADMISSION' });
    }
    const deposit = new Decimal(dto.openingDeposit);
    if (deposit.lt(terms.minOpeningBalance)) throw new AppError('SAVINGS_BELOW_MIN_OPENING', HttpStatus.UNPROCESSABLE_ENTITY, { min: new Decimal(terms.minOpeningBalance).toFixed(2) });
    if (terms.maxDepositPerTxn !== null && deposit.gt(terms.maxDepositPerTxn)) {
      throw new AppError('SAVINGS_LIMIT_EXCEEDED', HttpStatus.UNPROCESSABLE_ENTITY, { limit: 'maxDepositPerTxn', max: new Decimal(terms.maxDepositPerTxn).toFixed(2) });
    }
    if (terms.maxBalance !== null && deposit.gt(terms.maxBalance)) {
      throw new AppError('SAVINGS_LIMIT_EXCEEDED', HttpStatus.UNPROCESSABLE_ENTITY, { limit: 'maxBalance', max: new Decimal(terms.maxBalance).toFixed(2) });
    }
    return this.prisma.tx(async (tx) => {
      const account = await tx.savingsAccount.create({
        data: {
          member_id: member.id, branch_id: member.branch_id, scheme_id: scheme.id, terms: terms as Prisma.InputJsonValue,
          opened_date: toDbDate(dto.openingDate), remarks: dto.remarks ?? null, created_by: p.userId, updated_by: p.userId,
        },
      });
      const payload: OpeningPayload = { accountId: account.id, openingDate: dto.openingDate, openingDeposit: deposit.toFixed(2), payment: dto.payment };
      const approval = await this.approvals.submit(tx, p, {
        actionCode: 'SAVINGS_ACCOUNT_OPENING',
        entityType: 'SAVINGS_ACCOUNT',
        entityId: account.id,
        branchId: member.branch_id,
        amount: deposit.toFixed(2),
        payload: payload as unknown as Record<string, unknown>,
        summary: { memberNo: member.member_no, name: member.full_name, scheme: scheme.code, amount: deposit.toFixed(2), paymentMode: dto.payment.paymentMode },
        remarks: dto.remarks,
      });
      return { id: account.id, approval };
    });
  }

  private async executeOpening(tx: Tx, req: ApprovalRequest, checkerId: string | null) {
    const p = req.payload as unknown as OpeningPayload;
    const a = await this.lock(tx, p.accountId);
    if (a.status !== 'PENDING_APPROVAL') throw new AppError('SAVINGS_INVALID_STATUS_TRANSITION', HttpStatus.CONFLICT, { from: a.status });
    const member = await tx.member.findUniqueOrThrow({ where: { id: a.member_id } });
    if (member.status !== 'ACTIVE') throw new AppError('MEMBER_NOT_ACTIVE', HttpStatus.CONFLICT);
    const actor = checkerId ?? req.maker_id;
    const accountNo = (await tx.$queryRaw<{ n: string }[]>`SELECT cssl_fn_next_number('SAVINGS_ACCOUNT', ${a.branch_id}::uuid, ${p.openingDate}::date) AS n`)[0].n;
    const opened = await tx.savingsAccount.update({
      where: { id: a.id },
      data: { account_no: accountNo, status: 'ACTIVE', approval_state: 'APPROVED', updated_by: actor },
    });
    const deposit = new Decimal(p.openingDeposit);
    let voucherId: string | null = null;
    if (deposit.gt(0)) {
      const r = await this.postTxn(tx, opened, {
        type: 'DEPOSIT', amount: deposit, valueDate: p.openingDate, payment: p.payment,
        createdBy: req.maker_id, approvedBy: checkerId, approvalId: req.id,
      });
      voucherId = r.txn.voucher_id;
    }
    return { accountNo, voucherId };
  }

  // ── Deposit (no approval) ─────────────────────────────────────────────────
  async deposit(p: Principal, id: string, dto: SavingsTxnInput) {
    const a = await this.load(id);
    const amount = new Decimal(dto.amount);
    this.access.assert(p, 'savings.deposit', { branchId: a.branch_id, amount: amount.toFixed(2) });
    const today = await this.clock.today();
    return this.prisma.tx((tx) => this.depositInTx(tx, id, { amount, valueDate: dto.valueDate, payment: dto.payment, remarks: dto.remarks, createdBy: p.userId }, today));
  }

  /** Deposit inside the caller's transaction (also used for agent collections): lock, validate, post. */
  async depositInTx(tx: Tx, id: string, input: { amount: Decimal; valueDate: string; payment: Payment; remarks?: string | null; createdBy: string }, today: string) {
    const locked = await this.lock(tx, id);
    this.assertCanTransact(locked, 'CREDIT');
    this.assertValueDate(locked, input.valueDate, today, 'CREDIT');
    this.assertDepositLimits(locked, this.terms(locked), input.amount);
    const r = await this.postTxn(tx, locked, { type: 'DEPOSIT', amount: input.amount, valueDate: input.valueDate, payment: input.payment, remarks: input.remarks, createdBy: input.createdBy });
    return r.txn;
  }

  // ── Withdrawal (maker-checker above the scheme threshold) ─────────────────
  async withdraw(p: Principal, id: string, dto: SavingsTxnInput) {
    const a = await this.load(id);
    const amount = new Decimal(dto.amount);
    this.access.assert(p, 'savings.withdraw', { branchId: a.branch_id, amount: amount.toFixed(2) });
    const terms = this.terms(a);
    const today = await this.clock.today();
    // Early, unlocked check for a fast answer; repeated under the row lock before posting.
    await this.assertWithdrawalAllowed(this.prisma, a, terms, amount, dto.valueDate, today);
    const payload: WithdrawalPayload = { accountId: id, amount: amount.toFixed(2), valueDate: dto.valueDate, payment: dto.payment, remarks: dto.remarks ?? null };
    if (terms.withdrawalApprovalAbove !== null && amount.gt(terms.withdrawalApprovalAbove)) {
      const member = await this.prisma.member.findUniqueOrThrow({ where: { id: a.member_id } });
      return this.prisma.tx((tx) =>
        this.approvals.submit(tx, p, {
          actionCode: 'SAVINGS_WITHDRAWAL',
          entityType: 'SAVINGS_ACCOUNT',
          entityId: id,
          branchId: a.branch_id,
          amount: amount.toFixed(2),
          payload: payload as unknown as Record<string, unknown>,
          summary: { accountNo: a.account_no, memberNo: member.member_no, name: member.full_name, amount: amount.toFixed(2), paymentMode: dto.payment.paymentMode },
          remarks: dto.remarks,
        }),
      );
    }
    const txn = await this.prisma.tx(async (tx) => {
      const locked = await this.lock(tx, id);
      await this.assertWithdrawalAllowed(tx, locked, this.terms(locked), amount, dto.valueDate, today);
      return (await this.postTxn(tx, locked, { type: 'WITHDRAWAL', amount, valueDate: dto.valueDate, payment: dto.payment, remarks: dto.remarks, createdBy: p.userId })).txn;
    });
    return { status: 'EXECUTED' as const, result: txn };
  }

  private async executeWithdrawal(tx: Tx, req: ApprovalRequest, checkerId: string | null) {
    const p = req.payload as unknown as WithdrawalPayload;
    const a = await this.lock(tx, p.accountId);
    const amount = new Decimal(p.amount);
    await this.assertWithdrawalAllowed(tx, a, this.terms(a), amount, p.valueDate, await this.clock.today());
    const r = await this.postTxn(tx, a, {
      type: 'WITHDRAWAL', amount, valueDate: p.valueDate, payment: p.payment, remarks: p.remarks,
      createdBy: req.maker_id, approvedBy: checkerId, approvalId: req.id,
    });
    return { transactionId: r.txn.id, voucherId: r.txn.voucher_id };
  }

  // ── Freeze / unfreeze (maker-checker) ─────────────────────────────────────
  private assertTransition(a: SavingsAccount, action: StatusPayload['action']) {
    const ok = action === 'FREEZE' ? a.status === 'ACTIVE' : a.status === 'FROZEN';
    if (!ok) throw new AppError('SAVINGS_INVALID_STATUS_TRANSITION', HttpStatus.CONFLICT, { from: a.status, action });
  }

  async requestStatusChange(p: Principal, id: string, dto: SavingsStatusChangeInput) {
    const a = await this.load(id);
    this.access.assert(p, 'savings.freeze', { branchId: a.branch_id });
    this.assertTransition(a, dto.action);
    const member = await this.prisma.member.findUniqueOrThrow({ where: { id: a.member_id } });
    const payload: StatusPayload = { accountId: id, action: dto.action, freezeType: dto.action === 'FREEZE' ? dto.freezeType ?? null : null, reason: dto.reason };
    return this.prisma.tx((tx) =>
      this.approvals.submit(tx, p, {
        actionCode: 'SAVINGS_STATUS_CHANGE',
        entityType: 'SAVINGS_ACCOUNT',
        entityId: id,
        branchId: a.branch_id,
        payload: payload as unknown as Record<string, unknown>,
        summary: { accountNo: a.account_no, memberNo: member.member_no, name: member.full_name, action: dto.action, freezeType: payload.freezeType, reason: dto.reason },
        remarks: dto.reason,
      }),
    );
  }

  private async executeStatusChange(tx: Tx, req: ApprovalRequest, checkerId: string | null) {
    const p = req.payload as unknown as StatusPayload;
    const a = await this.lock(tx, p.accountId);
    this.assertTransition(a, p.action);
    const after = await tx.savingsAccount.update({
      where: { id: a.id },
      data:
        p.action === 'FREEZE'
          ? { status: 'FROZEN', freeze_type: p.freezeType ?? 'DEBIT', status_reason: p.reason, updated_by: checkerId ?? req.maker_id }
          : { status: 'ACTIVE', freeze_type: null, status_reason: p.reason, updated_by: checkerId ?? req.maker_id },
    });
    return { status: after.status };
  }

  // ── Closure (maker-checker) ───────────────────────────────────────────────
  private assertClosureDate(a: SavingsAccount, closureDate: string, today: string) {
    const bad = (reason: string) => new AppError('SAVINGS_VALUE_DATE_INVALID', HttpStatus.UNPROCESSABLE_ENTITY, { reason });
    if (closureDate > today) throw bad('FUTURE');
    if (closureDate < fromDbDate(a.opened_date)) throw bad('BEFORE_OPENING');
    const last = iso(a.last_txn_date);
    if (last && closureDate < last) throw bad('BEFORE_LAST_TXN');
  }

  async requestClosure(p: Principal, id: string, dto: SavingsClosureInput) {
    const a = await this.load(id);
    this.access.assert(p, 'savings.close', { branchId: a.branch_id });
    this.assertCanTransact(a, 'DEBIT');
    this.assertClosureDate(a, dto.closureDate, await this.clock.today());
    const terms = this.terms(a);
    const interest = terms.interestOnClosure ? await this.interestFor(this.prisma, a, terms, dto.closureDate) : null;
    const payout = dec(a.balance).plus(interest ? interest.result.interest : 0);
    const member = await this.prisma.member.findUniqueOrThrow({ where: { id: a.member_id } });
    const payload: ClosurePayload = { accountId: id, closureDate: dto.closureDate, reason: dto.reason, payment: dto.payment };
    return this.prisma.tx((tx) =>
      this.approvals.submit(tx, p, {
        actionCode: 'SAVINGS_CLOSURE',
        entityType: 'SAVINGS_ACCOUNT',
        entityId: id,
        branchId: a.branch_id,
        amount: payout.toFixed(2),
        payload: payload as unknown as Record<string, unknown>,
        summary: { accountNo: a.account_no, memberNo: member.member_no, name: member.full_name, payout: payout.toFixed(2), paymentMode: dto.payment.paymentMode, reason: dto.reason },
        remarks: dto.reason,
      }),
    );
  }

  private async executeClosure(tx: Tx, req: ApprovalRequest, checkerId: string | null) {
    const p = req.payload as unknown as ClosurePayload;
    let a = await this.lock(tx, p.accountId);
    this.assertCanTransact(a, 'DEBIT');
    this.assertClosureDate(a, p.closureDate, await this.clock.today());
    const terms = this.terms(a);
    let interest = new Decimal(0);
    if (terms.interestOnClosure) {
      const calc = await this.interestFor(tx, a, terms, p.closureDate);
      // At closure the earned interest is paid even below the posting threshold (it cannot be carried forward).
      if (calc && calc.result.interest.gt(0)) {
        interest = new Decimal(calc.result.interest.toFixed(2));
        a = (await this.postTxn(tx, a, {
          type: 'INTEREST', amount: interest, valueDate: p.closureDate, interest: { from: calc.from, to: calc.to },
          createdBy: req.maker_id, approvedBy: checkerId, approvalId: req.id,
        })).account;
      }
    }
    const payout = dec(a.balance);
    if (payout.gt(0)) {
      a = (await this.postTxn(tx, a, {
        type: 'CLOSURE', amount: payout, valueDate: p.closureDate, payment: p.payment, remarks: p.reason,
        createdBy: req.maker_id, approvedBy: checkerId, approvalId: req.id,
      })).account;
    }
    await tx.savingsAccount.update({
      where: { id: a.id },
      data: { status: 'CLOSED', closed_date: toDbDate(p.closureDate), status_reason: p.reason, updated_by: checkerId ?? req.maker_id },
    });
    return { interest: interest.toFixed(2), payout: payout.toFixed(2) };
  }

  /** Accounts that still hold money or are being opened block member closure. */
  async openAccountCount(db: Db, memberId: string) {
    return db.savingsAccount.count({ where: { member_id: memberId, status: { in: ['PENDING_APPROVAL', 'ACTIVE', 'FROZEN'] } } });
  }

  // ── Interest posting job ──────────────────────────────────────────────────
  async startInterestRun(p: Principal, dto: SavingsInterestRunInput) {
    if (dto.branchId) this.access.assert(p, 'savings.interest.run', { branchId: dto.branchId });
    else if (p.branchScope('savings.interest.run') !== '*') throw new AppError('FORBIDDEN_BRANCH', HttpStatus.FORBIDDEN, { permission: 'savings.interest.run' });
    const today = await this.clock.today();
    if (!isEndOfMonth(dto.periodEnd) || dto.periodEnd > today) {
      throw new AppError('SAVINGS_INTEREST_PERIOD_INVALID', HttpStatus.UNPROCESSABLE_ENTITY, { periodEnd: dto.periodEnd });
    }
    if (dto.schemeId && !(await this.prisma.savingsScheme.findUnique({ where: { id: dto.schemeId } }))) throw notFound('savingsScheme');
    const run = await this.prisma.savingsInterestRun.create({
      data: { period_end_date: toDbDate(dto.periodEnd), scheme_id: dto.schemeId ?? null, branch_id: dto.branchId ?? null, requested_by: p.userId },
    });
    await this.queue.enqueue(INTEREST_JOB, { runId: run.id }, { jobId: run.id });
    return run;
  }

  interestRuns(p: Principal) {
    const scope = p.branchScope('savings.view');
    return this.prisma.savingsInterestRun.findMany({
      where: scope === '*' ? {} : { branch_id: { in: scope } },
      orderBy: { requested_at: 'desc' },
      take: 100,
    });
  }

  async interestRun(p: Principal, id: string) {
    const run = await this.prisma.savingsInterestRun.findUnique({ where: { id } });
    if (!run) throw notFound('interestRun');
    if (run.branch_id) this.access.assert(p, 'savings.view', { branchId: run.branch_id });
    return run;
  }

  /** Job processor. Each account is credited in its own transaction; a failure on one account never blocks the rest. */
  async processInterestRun(runId: string) {
    const run = await this.prisma.savingsInterestRun.findUnique({ where: { id: runId } });
    if (!run || run.status === 'COMPLETED') return;
    await this.prisma.savingsInterestRun.update({ where: { id: runId }, data: { status: 'RUNNING', started_at: new Date() } });
    const periodEnd = fromDbDate(run.period_end_date);
    try {
      const society = await this.prisma.society.findFirstOrThrow({ select: { fy_start_month: true } });
      const accounts = await this.prisma.savingsAccount.findMany({
        where: {
          status: { in: ['ACTIVE', 'FROZEN'] },
          opened_date: { lte: run.period_end_date },
          ...(run.scheme_id ? { scheme_id: run.scheme_id } : {}),
          ...(run.branch_id ? { branch_id: run.branch_id } : {}),
        },
        select: { id: true, account_no: true },
        orderBy: { account_no: 'asc' },
      });
      let credited = 0;
      let skipped = 0;
      let total = new Decimal(0);
      const errors: { accountNo: string | null; code: string }[] = [];
      for (const acc of accounts) {
        try {
          const amount = await this.creditInterest(acc.id, periodEnd, society.fy_start_month, run.id, run.requested_by);
          if (amount) {
            credited++;
            total = total.plus(amount);
          } else skipped++;
        } catch (e) {
          errors.push({ accountNo: acc.account_no, code: e instanceof AppError ? e.code : (/CSSL_([A-Z0-9_]+)/.exec((e as Error).message)?.[1] ?? 'INTERNAL') });
          this.logger.error(`Interest for ${acc.account_no} failed: ${(e as Error).message}`);
        }
      }
      await this.prisma.savingsInterestRun.update({
        where: { id: runId },
        data: {
          status: 'COMPLETED', accounts_checked: accounts.length, accounts_credited: credited, accounts_skipped: skipped,
          accounts_failed: errors.length, total_interest: total.toFixed(2), errors: errors as Prisma.InputJsonValue, finished_at: new Date(),
        },
      });
    } catch (e) {
      await this.prisma.savingsInterestRun.update({
        where: { id: runId },
        data: { status: 'FAILED', errors: [{ accountNo: null, code: 'INTERNAL' }] as Prisma.InputJsonValue, finished_at: new Date() },
      });
      throw e;
    }
  }

  /** Credit one account's interest for the period ending `periodEnd`. Returns the amount, or null if skipped. Idempotent. */
  async creditInterest(accountId: string, periodEnd: string, fyStartMonth: number, runId: string | null, userId: string): Promise<Decimal | null> {
    return this.prisma.tx(async (tx) => {
      const a = await this.lock(tx, accountId);
      if (a.status !== 'ACTIVE' && a.status !== 'FROZEN') return null;
      const terms = this.terms(a);
      if (!isInterestPostingDate(periodEnd, terms.postingFrequency, fyStartMonth)) return null;
      const credited = iso(a.interest_credited_to_date);
      if (credited && credited >= periodEnd) return null;
      const calc = await this.interestFor(tx, a, terms, periodEnd);
      // Below the posting threshold nothing is credited and the period stays open, so it accumulates into the next credit.
      if (!calc || calc.result.interestToPost.isZero()) return null;
      const amount = new Decimal(calc.result.interestToPost.toFixed(2));
      await this.postTxn(tx, a, { type: 'INTEREST', amount, valueDate: periodEnd, interest: { from: calc.from, to: periodEnd, runId }, createdBy: userId });
      return amount;
    });
  }

  /** Interest earned but not yet credited, per account, as of a date (accrual report). */
  async accrued(p: Principal, q: { asOf?: string | null; branchId?: string | null; schemeId?: string | null }) {
    const asOf = q.asOf ?? (await this.clock.today());
    const accounts = await this.prisma.savingsAccount.findMany({
      where: {
        status: { in: ['ACTIVE', 'FROZEN'] },
        opened_date: { lte: toDbDate(asOf) },
        ...this.access.branchFilter(p, 'savings.view'),
        ...(q.branchId ? { branch_id: q.branchId } : {}),
        ...(q.schemeId ? { scheme_id: q.schemeId } : {}),
      },
      include: { member: { select: { member_no: true, full_name: true, full_name_gu: true } }, scheme: { select: { code: true } } },
      orderBy: { account_no: 'asc' },
    });
    let total = new Decimal(0);
    const rows = [];
    for (const a of accounts) {
      const calc = await this.interestFor(this.prisma, a, this.terms(a), asOf);
      if (!calc) continue;
      total = total.plus(calc.result.interest.toFixed(2));
      rows.push({
        accountId: a.id, accountNo: a.account_no, member: a.member, schemeCode: a.scheme.code, balance: a.balance,
        fromDate: calc.from, interest: calc.result.interest.toFixed(2),
      });
    }
    return { asOf, total: total.toFixed(2), rows };
  }
}
