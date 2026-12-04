import { HttpStatus, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Prisma, type ApprovalRequest, type FdAccount } from '@prisma/client';
import Decimal from 'decimal.js';
import { randomUUID } from 'node:crypto';
import { addDays, computeFdRenewal, computeTds, daysBetween } from '@cssl/financial-engine';
import {
  fdTermsSchema,
  type FdClosureInput,
  type FdInterestPaymentInput,
  type FdInterestReportQuery,
  type FdListQuery,
  type FdMaturityQuery,
  type FdOpenInput,
  type FdPreviewInput,
  type FdRenewalInput,
  type FdRunInput,
  type FdSchemeInput,
  type FdTerms,
  type TdsDeclarationInput,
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
import {
  accruedInterest,
  computePlan,
  isAtLeastAge,
  prematureClosure,
  seniorExtra,
  slabRate,
  tenureDays,
  type FdDeposit,
  type FdPlan,
  type InterestType,
} from './fd-terms';

type Db = Tx | PrismaService;
type Payment = { paymentMode: PaymentModeInput; bankAccountId?: string | null; paymentRef?: string | null };
type CreditTo = 'DEPOSIT' | 'PAYABLE';

interface OpeningPayload { accountId: string; openingDate: string; payment: Payment }
interface ClosurePayload { accountId: string; closureDate: string; reason: string; payment: Payment; renewal: FdRenewalInput | null }
interface Actor { createdBy: string; approvedBy?: string | null; approvalId?: string | null }

export const RUN_JOB = 'fd.run';

const LIVE = ['ACTIVE', 'MATURED'] as const;
const dec = (v: Prisma.Decimal | Decimal | string | null | undefined) => new Decimal(v === null || v === undefined ? 0 : v.toString());
const iso = (d: Date | null | undefined) => (d ? fromDbDate(d) : null);
const money = (v: { toFixed(n: number): string }) => v.toFixed(2);
const later = (a: string | null, b: string) => (a && a > b ? a : b);

/**
 * Fixed deposits (rules Phase 6). Maturity, payout schedule, premature closure, TDS and renewal amounts all come
 * from the financial engine; this service stores the results and posts the vouchers. Every money movement locks
 * the account row, computes with the engine, then posts the voucher and updates the account in one transaction.
 */
@Injectable()
export class FdService implements OnModuleInit {
  private readonly logger = new Logger('FD');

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
    this.approvals.register('FD_ACCOUNT_OPENING', {
      execute: (tx, req, checkerId) => this.executeOpening(tx, req, checkerId),
      onReject: async (tx, req, checkerId) => {
        const p = req.payload as unknown as OpeningPayload;
        await tx.fdAccount.update({ where: { id: p.accountId }, data: { status: 'REJECTED', approval_state: 'REJECTED', updated_by: checkerId } });
      },
    });
    this.approvals.register('FD_CLOSURE', { execute: (tx, req, checkerId) => this.executeClosure(tx, req, checkerId) });
    this.queue.register(RUN_JOB, (data) => this.processRun(String(data.runId)));
  }

  terms(a: { terms: Prisma.JsonValue }): FdTerms {
    return fdTermsSchema.parse(a.terms);
  }

  // ── Schemes ───────────────────────────────────────────────────────────────
  async schemes() {
    const rows = await this.prisma.fdScheme.findMany({ orderBy: { code: 'asc' }, include: { _count: { select: { accounts: true } } } });
    return rows.map(({ _count, ...s }) => ({ ...s, account_count: _count.accounts }));
  }

  async createScheme(p: Principal, dto: FdSchemeInput) {
    if (await this.prisma.fdScheme.findUnique({ where: { code: dto.code } })) throw new AppError('FD_SCHEME_CODE_EXISTS', HttpStatus.CONFLICT);
    const row = await this.prisma.fdScheme.create({
      data: {
        code: dto.code, name: dto.name, name_gu: dto.nameGu ?? null, description: dto.description ?? null, status: dto.status,
        terms: dto.terms as Prisma.InputJsonValue, created_by: p.userId, updated_by: p.userId,
      },
    });
    await this.audit.record({ action: 'fd.schemeCreate', entityType: 'FD_SCHEME', entityId: row.id, after: row });
    return row;
  }

  /** Scheme edits apply to deposits opened afterwards; existing deposits keep their snapshot (rules §7). */
  async updateScheme(p: Principal, id: string, dto: FdSchemeInput) {
    const before = await this.prisma.fdScheme.findUnique({ where: { id }, include: { _count: { select: { accounts: true } } } });
    if (!before) throw notFound('fdScheme');
    if (before._count.accounts > 0 && dto.code !== before.code) {
      throw new AppError('IMMUTABLE_RECORD', HttpStatus.CONFLICT, { reason: 'SCHEME_IN_USE' });
    }
    if (dto.code !== before.code && (await this.prisma.fdScheme.findUnique({ where: { code: dto.code } }))) {
      throw new AppError('FD_SCHEME_CODE_EXISTS', HttpStatus.CONFLICT);
    }
    const after = await this.prisma.fdScheme.update({
      where: { id },
      data: {
        code: dto.code, name: dto.name, name_gu: dto.nameGu ?? null, description: dto.description ?? null, status: dto.status,
        terms: dto.terms as Prisma.InputJsonValue, updated_by: p.userId,
      },
    });
    await this.audit.record({ action: 'fd.schemeUpdate', entityType: 'FD_SCHEME', entityId: id, before, after });
    return after;
  }

  private async activeScheme(db: Db, id: string) {
    const scheme = await db.fdScheme.findUnique({ where: { id } });
    if (!scheme || scheme.status !== 'ACTIVE') throw new AppError('FD_SCHEME_INACTIVE', HttpStatus.UNPROCESSABLE_ENTITY);
    return scheme;
  }

  // ── Deposit rules and plan ────────────────────────────────────────────────
  /**
   * Check a deposit against the scheme (interest type, payout frequency, amount, tenure) and compute its plan at the
   * contracted rate: the card rate for the booked tenure plus the senior-citizen extra when the depositor qualifies.
   */
  private plan(t: FdTerms, d: FdDeposit, birthDate: string): FdPlan {
    const violation = (params: Record<string, unknown>) => new AppError('FD_TERMS_VIOLATION', HttpStatus.UNPROCESSABLE_ENTITY, params);
    if (!t.interestTypes.includes(d.interestType)) throw violation({ field: 'interestType' });
    if (d.interestType === 'NON_CUMULATIVE' && (!d.payoutFrequency || !t.payoutFrequencies.includes(d.payoutFrequency))) {
      throw violation({ field: 'payoutFrequency' });
    }
    const amount = new Decimal(d.principal);
    if (amount.lt(t.minAmount) || (t.maxAmount !== null && amount.gt(t.maxAmount))) {
      throw violation({ field: 'principal', min: money(new Decimal(t.minAmount)), max: t.maxAmount === null ? null : money(new Decimal(t.maxAmount)) });
    }
    if (t.amountMultiple !== null && !amount.mod(t.amountMultiple).isZero()) {
      throw violation({ field: 'principal', multiple: money(new Decimal(t.amountMultiple)) });
    }
    const days = tenureDays(d);
    if (days < t.minTenureDays || days > t.maxTenureDays) throw violation({ field: 'tenure', days, minDays: t.minTenureDays, maxDays: t.maxTenureDays });
    const card = slabRate(t, days);
    if (!card) throw new AppError('FD_NO_RATE_FOR_TENURE', HttpStatus.UNPROCESSABLE_ENTITY, { days });
    const rate = card.plus(seniorExtra(t, birthDate, d.openingDate).toString());
    return computePlan(t, { ...d, principal: money(amount), payoutFrequency: d.interestType === 'NON_CUMULATIVE' ? d.payoutFrequency : null }, rate.toString());
  }

  async preview(p: Principal, dto: FdPreviewInput) {
    const member = await this.prisma.member.findUnique({ where: { id: dto.memberId } });
    if (!member) throw notFound('member');
    this.access.assert(p, 'fd.open', { branchId: member.branch_id });
    const scheme = await this.activeScheme(this.prisma, dto.schemeId);
    const plan = this.plan(this.terms(scheme), { ...dto, payoutFrequency: dto.payoutFrequency ?? null }, fromDbDate(member.birth_date));
    return { ...plan, principal: money(new Decimal(dto.principal)) };
  }

  // ── Queries ───────────────────────────────────────────────────────────────
  async list(p: Principal, q: FdListQuery) {
    const term = q.q?.trim();
    const where: Prisma.FdAccountWhereInput = {
      ...this.access.branchFilter(p, 'fd.view'),
      ...(q.branchId ? { branch_id: q.branchId } : {}),
      ...(q.schemeId ? { scheme_id: q.schemeId } : {}),
      ...(q.memberId ? { member_id: q.memberId } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.interestType ? { interest_type: q.interestType } : {}),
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
      this.prisma.fdAccount.findMany({
        where,
        orderBy: [{ created_at: 'desc' }],
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
        select: this.rowSelect,
      }),
      this.prisma.fdAccount.count({ where }),
    ]);
    return { data, total, page: q.page, pageSize: q.pageSize };
  }

  private readonly rowSelect = {
    id: true, account_no: true, status: true, interest_type: true, payout_frequency: true, principal: true, interest_rate: true,
    opened_date: true, maturity_date: true, maturity_amount: true, balance: true, interest_payable: true, branch_id: true,
    member: { select: { id: true, member_no: true, full_name: true, full_name_gu: true, mobile: true } },
    scheme: { select: { id: true, code: true, name: true, name_gu: true } },
  } satisfies Prisma.FdAccountSelect;

  private async load(id: string) {
    const a = await this.prisma.fdAccount.findUnique({ where: { id } });
    if (!a) throw notFound('fdAccount');
    return a;
  }

  /** Date interest accrues from: the deposit date (cumulative) or the last posted payout (non-cumulative). */
  private async accrualStart(db: Db, a: FdAccount) {
    if (a.interest_type === 'CUMULATIVE') return fromDbDate(a.opened_date);
    const last = await db.fdPayout.findFirst({ where: { account_id: a.id, status: 'POSTED' }, orderBy: { payout_no: 'desc' } });
    return last ? fromDbDate(last.payout_date) : fromDbDate(a.opened_date);
  }

  private accrued(a: FdAccount, from: string, asOf: string) {
    return accruedInterest(this.terms(a), {
      interestType: a.interest_type, principal: money(a.principal), ratePercent: a.interest_rate.toString(),
      openingDate: fromDbDate(a.opened_date), maturityDate: fromDbDate(a.maturity_date),
    }, from, asOf);
  }

  async get(p: Principal, id: string) {
    const a = await this.prisma.fdAccount.findUnique({
      where: { id },
      include: {
        member: { select: { id: true, member_no: true, full_name: true, full_name_gu: true, mobile: true, status: true, branch_id: true } },
        scheme: { select: { id: true, code: true, name: true, name_gu: true } },
        renewed_from: { select: { id: true, account_no: true } },
        renewal: { select: { id: true, account_no: true } },
        payouts: { orderBy: { payout_no: 'asc' } },
      },
    });
    if (!a) throw notFound('fdAccount');
    this.access.assert(p, 'fd.view', { branchId: a.branch_id });
    const today = await this.clock.today();
    const [branch, pending, from] = await Promise.all([
      this.prisma.branch.findUnique({ where: { id: a.branch_id }, select: { id: true, code: true, name: true, name_gu: true } }),
      this.prisma.approvalRequest.findMany({
        where: { entity_type: 'FD_ACCOUNT', entity_id: id, status: 'PENDING' },
        select: { id: true, action_code: true, created_at: true, summary: true },
      }),
      this.accrualStart(this.prisma, a),
    ]);
    const live = (LIVE as readonly string[]).includes(a.status);
    const next = a.payouts.find((x) => x.status === 'SCHEDULED') ?? null;
    return {
      ...a,
      branch,
      pendingApprovals: pending,
      position: {
        asOf: today,
        accruedFrom: from,
        accruedInterest: live ? this.accrued(a, from, today) : '0.00',
        nextPayoutDate: next ? fromDbDate(next.payout_date) : null,
        nextPayoutAmount: next ? money(next.interest) : null,
        duePayouts: a.payouts.filter((x) => x.status === 'SCHEDULED' && fromDbDate(x.payout_date) <= today).length,
        daysToMaturity: Math.max(0, daysBetween(today, fromDbDate(a.maturity_date))),
      },
    };
  }

  async transactions(p: Principal, id: string) {
    const a = await this.load(id);
    this.access.assert(p, 'fd.view', { branchId: a.branch_id });
    return this.txnRows(id);
  }

  txnRows(accountId: string) {
    return this.prisma.$queryRaw<
      {
        id: string; txn_type: string; amount: Prisma.Decimal; tds_amount: Prisma.Decimal; recovery_amount: Prisma.Decimal; payable_amount: Prisma.Decimal;
        transfer_amount: Prisma.Decimal; cash_amount: Prisma.Decimal; balance_after: Prisma.Decimal; payable_after: Prisma.Decimal; credit_to: string | null;
        value_date: Date; payment_mode: string | null; payment_ref: string | null; remarks: string | null; voucher_id: string; voucher_no: string; posted_at: Date;
      }[]
    >`
      SELECT t.id, t.txn_type::text AS txn_type, t.amount, t.tds_amount, t.recovery_amount, t.payable_amount, t.transfer_amount, t.cash_amount,
             t.balance_after, t.payable_after, t.credit_to, t.value_date, t.payment_mode::text AS payment_mode, t.payment_ref, t.remarks,
             t.voucher_id, v.voucher_no, t.posted_at
        FROM cssl_fd_transactions t JOIN cssl_accounting_vouchers v ON v.id = t.voucher_id
       WHERE t.account_id = ${accountId}::uuid
       ORDER BY t.value_date, t.posted_at`;
  }

  /** Maturity register (reminder list): live deposits maturing in the window (default: the next 30 days). */
  async maturities(p: Principal, q: FdMaturityQuery) {
    const today = await this.clock.today();
    const from = q.from ?? today;
    const to = q.to ?? addDays(today, 30);
    if (q.branchId) this.access.assert(p, 'fd.view', { branchId: q.branchId });
    const rows = await this.prisma.fdAccount.findMany({
      where: {
        ...this.access.branchFilter(p, 'fd.view'),
        ...(q.branchId ? { branch_id: q.branchId } : {}),
        status: { in: [...LIVE] },
        maturity_date: { gte: toDbDate(from), lte: toDbDate(to) },
      },
      orderBy: [{ maturity_date: 'asc' }, { account_no: 'asc' }],
      take: 1000,
      select: this.rowSelect,
    });
    const total = rows.reduce((s, r) => s.plus(dec(r.maturity_amount)), new Decimal(0));
    return { from, to, data: rows, count: rows.length, totalMaturityAmount: money(total) };
  }

  /**
   * Interest payable report: for every live deposit, interest posted but not yet paid out (ledger summary) and interest
   * earned but not yet posted, as of a date. Estimates for accrual; postings remain the source of truth.
   */
  async interestReport(p: Principal, q: FdInterestReportQuery) {
    const asOf = q.asOf ?? (await this.clock.today());
    if (q.branchId) this.access.assert(p, 'fd.view', { branchId: q.branchId });
    const accounts = await this.prisma.fdAccount.findMany({
      where: {
        ...this.access.branchFilter(p, 'fd.view'),
        ...(q.branchId ? { branch_id: q.branchId } : {}),
        ...(q.schemeId ? { scheme_id: q.schemeId } : {}),
        status: { in: [...LIVE] },
        opened_date: { lte: toDbDate(asOf) },
      },
      orderBy: { account_no: 'asc' },
      include: {
        member: { select: { id: true, member_no: true, full_name: true, full_name_gu: true } },
        scheme: { select: { id: true, code: true } },
      },
    });
    const lastPosted = await this.prisma.fdPayout.groupBy({
      by: ['account_id'],
      where: { status: 'POSTED', account_id: { in: accounts.map((a) => a.id) } },
      _max: { payout_date: true },
    });
    const lastBy = new Map(lastPosted.map((r) => [r.account_id, r._max.payout_date]));
    let totalPayable = new Decimal(0);
    let totalAccrued = new Decimal(0);
    const rows = accounts.map((a) => {
      const last = lastBy.get(a.id);
      const from = a.interest_type === 'NON_CUMULATIVE' && last ? fromDbDate(last) : fromDbDate(a.opened_date);
      const accrued = this.accrued(a, from, asOf);
      totalPayable = totalPayable.plus(dec(a.interest_payable));
      totalAccrued = totalAccrued.plus(accrued);
      return {
        accountId: a.id, accountNo: a.account_no, member: a.member, scheme: a.scheme, interestType: a.interest_type,
        principal: money(a.principal), ratePercent: a.interest_rate.toString(), maturityDate: fromDbDate(a.maturity_date),
        interestPayable: money(a.interest_payable), accruedFrom: from, accruedInterest: accrued,
      };
    });
    return { asOf, rows, totalPayable: money(totalPayable), totalAccrued: money(totalAccrued), total: money(totalPayable.plus(totalAccrued)) };
  }

  // ── Guards ────────────────────────────────────────────────────────────────
  private async lock(tx: Tx, id: string) {
    await tx.$queryRaw`SELECT id FROM cssl_fd_accounts WHERE id = ${id}::uuid FOR UPDATE`;
    return tx.fdAccount.findUniqueOrThrow({ where: { id } });
  }

  private assertLive(a: FdAccount) {
    if (a.status !== 'ACTIVE' && a.status !== 'MATURED') throw new AppError('FD_ACCOUNT_NOT_ACTIVE', HttpStatus.CONFLICT, { status: a.status });
  }

  private assertValueDate(a: FdAccount, date: string, today: string) {
    const bad = (reason: string) => new AppError('FD_VALUE_DATE_INVALID', HttpStatus.UNPROCESSABLE_ENTITY, { reason });
    if (date > today) throw bad('FUTURE');
    if (date < fromDbDate(a.opened_date)) throw bad('BEFORE_OPENING');
    const last = iso(a.last_txn_date);
    if (last && date < last) throw bad('BEFORE_LAST_TXN');
  }

  // ── TDS ───────────────────────────────────────────────────────────────────
  /**
   * TDS on `gross` interest credited to the member on `valueDate` (society setting `tds.policy`). The whole financial
   * year's FD interest of the member is taxed once it exceeds the threshold, less TDS already deducted; a Form 15G/15H
   * declaration for the year exempts it. With `lock` the member row is locked so concurrent credits are assessed in turn.
   */
  private async tds(db: Db, a: FdAccount, gross: Decimal, valueDate: string, lock: boolean) {
    const fy = await db.financialYear.findFirst({ where: { start_date: { lte: toDbDate(valueDate) }, end_date: { gte: toDbDate(valueDate) } } });
    if (!fy) throw new AppError('FINANCIAL_YEAR_NOT_FOUND', HttpStatus.UNPROCESSABLE_ENTITY, { date: valueDate });
    const none = (reason: string) => ({ fyId: fy.id, tds: new Decimal(0), ratePercent: '0', reason });
    if (!this.terms(a).tdsApplicable || gross.lte(0)) return none('NOT_APPLICABLE');
    const policy = await this.settings.find('tds.policy', valueDate, a.branch_id, db === this.prisma ? undefined : (db as Tx));
    if (!policy) throw new AppError('SETTING_NOT_CONFIGURED', HttpStatus.UNPROCESSABLE_ENTITY, { key: 'tds.policy' });
    if (!policy.enabled) return none('POLICY_DISABLED');
    if (lock) await (db as Tx).$queryRaw`SELECT id FROM cssl_members WHERE id = ${a.member_id}::uuid FOR UPDATE`;
    const [member, declaration, agg] = await Promise.all([
      db.member.findUniqueOrThrow({ where: { id: a.member_id }, select: { pan: true, birth_date: true } }),
      db.tdsDeclaration.findFirst({ where: { member_id: a.member_id, financial_year_id: fy.id, status: 'ACTIVE' } }),
      db.$queryRaw<{ interest: string; tds: string }[]>`
        SELECT COALESCE(SUM(amount), 0)::text AS interest, COALESCE(SUM(tds_amount), 0)::text AS tds
          FROM cssl_fd_transactions
         WHERE member_id = ${a.member_id}::uuid AND financial_year_id = ${fy.id}::uuid AND txn_type = 'INTEREST'`,
    ]);
    const senior = isAtLeastAge(fromDbDate(member.birth_date), policy.seniorCitizenAge, valueDate);
    const r = computeTds({
      interestThisFy: new Decimal(agg[0].interest).plus(gross).toFixed(2),
      alreadyDeductedThisFy: agg[0].tds,
      thresholdAmount: senior && policy.seniorCitizenThresholdAmount !== null ? policy.seniorCitizenThresholdAmount : policy.thresholdAmount,
      ratePercent: policy.ratePercent,
      noPanRatePercent: policy.noPanRatePercent,
      panAvailable: !!member.pan,
      exemptionDeclared: !!declaration,
      rounding: { mode: policy.roundingMode, unit: policy.roundingUnit },
    });
    // Never withhold more than this credit; any shortfall is caught up on the next credit in the year.
    const tds = Decimal.min(new Decimal(r.tdsAmount.toFixed(2)), gross);
    return {
      fyId: fy.id, tds, ratePercent: r.applicableRatePercent.toString(),
      reason: declaration ? declaration.form_type : r.thresholdExceeded ? 'DEDUCTED' : 'BELOW_THRESHOLD',
    };
  }

  // ── Posting ───────────────────────────────────────────────────────────────
  /**
   * Post gross interest on a locked account: Dr interest expense; Cr the deposit (cumulative) or interest payable
   * (payouts) with the net; Cr TDS payable with the tax withheld.
   */
  private async postInterest(
    tx: Tx,
    a: FdAccount,
    input: { gross: Decimal; valueDate: string; creditTo: CreditTo; payoutId?: string | null; source: { type: string; id: string; purpose: string }; narration: string } & Actor,
  ) {
    const t = await this.tds(tx, a, input.gross, input.valueDate, true);
    const net = input.gross.minus(t.tds);
    const toDeposit = input.creditTo === 'DEPOSIT';
    const txnId = randomUUID();
    const voucherId = await this.posting.post(tx, {
      eventCode: 'FD_INTEREST', schemeKey: a.scheme_id, voucherType: 'JOURNAL', branchId: a.branch_id, valueDate: input.valueDate,
      narration: t.tds.gt(0) ? `${input.narration}; TDS ${money(t.tds)}` : input.narration,
      source: input.source, createdBy: input.createdBy, approvedBy: input.approvedBy ?? null, approvalId: input.approvalId ?? null,
      lines: [
        { component: 'INTEREST_EXPENSE', drCr: 'DR', amount: input.gross },
        {
          component: toDeposit ? 'FD_DEPOSIT' : 'FD_INTEREST_PAYABLE', drCr: 'CR', amount: net, memberId: a.member_id,
          subLedgerType: toDeposit ? 'FD' : 'FD_INT', subLedgerId: a.id,
        },
        { component: 'TDS_PAYABLE', drCr: 'CR', amount: t.tds, memberId: a.member_id },
      ],
    });
    const balance = toDeposit ? dec(a.balance).plus(net) : dec(a.balance);
    const payable = toDeposit ? dec(a.interest_payable) : dec(a.interest_payable).plus(net);
    const txn = await tx.fdTransaction.create({
      data: {
        id: txnId, account_id: a.id, branch_id: a.branch_id, member_id: a.member_id, txn_type: 'INTEREST', amount: money(input.gross),
        tds_amount: money(t.tds), cash_amount: '0', balance_after: money(balance), payable_after: money(payable), credit_to: input.creditTo,
        financial_year_id: t.fyId, payout_id: input.payoutId ?? null, value_date: toDbDate(input.valueDate), voucher_id: voucherId,
        approval_id: input.approvalId ?? null, created_by: input.createdBy,
      },
    });
    const account = await tx.fdAccount.update({
      where: { id: a.id },
      data: {
        balance: money(balance), interest_payable: money(payable), interest_posted: money(dec(a.interest_posted).plus(input.gross)),
        tds_deducted: money(dec(a.tds_deducted).plus(t.tds)), last_txn_date: toDbDate(later(iso(a.last_txn_date), input.valueDate)),
        updated_by: input.createdBy,
      },
    });
    return { account, txn };
  }

  /** Post every scheduled payout due on or before `upTo` (non-cumulative), oldest first. Idempotent per payout. */
  private async postDuePayouts(tx: Tx, a: FdAccount, upTo: string, actor: Actor) {
    const due = await tx.fdPayout.findMany({
      where: { account_id: a.id, status: 'SCHEDULED', payout_date: { lte: toDbDate(upTo) } },
      orderBy: { payout_no: 'asc' },
    });
    let account = a;
    let interest = new Decimal(0);
    let tds = new Decimal(0);
    for (const p of due) {
      const gross = dec(p.interest);
      let txnId: string | null = null;
      if (gross.gt(0)) {
        const r = await this.postInterest(tx, account, {
          gross, valueDate: fromDbDate(p.payout_date), creditTo: 'PAYABLE', payoutId: p.id,
          // Keyed by payout: the database itself refuses to post the same payout twice.
          source: { type: 'FD_PAYOUT', id: p.id, purpose: 'INTEREST' },
          narration: `Interest payout ${p.payout_no} on FD a/c ${a.account_no}`, ...actor,
        });
        account = r.account;
        txnId = r.txn.id;
        interest = interest.plus(gross);
        tds = tds.plus(dec(r.txn.tds_amount));
      }
      await tx.fdPayout.update({ where: { id: p.id }, data: { status: 'POSTED', txn_id: txnId } });
    }
    return { account, posted: due.length, interest, tds };
  }

  // ── Opening (maker-checker) ───────────────────────────────────────────────
  private async createAccount(
    tx: Tx,
    data: { memberId: string; branchId: string; schemeId: string; terms: FdTerms; deposit: FdDeposit; plan: FdPlan; remarks: string | null; createdBy: string; renewal?: { id: string; fromId: string; mode: FdRenewalInput['mode']; accountNo: string } },
  ) {
    const account = await tx.fdAccount.create({
      data: {
        ...(data.renewal ? { id: data.renewal.id } : {}),
        member_id: data.memberId, branch_id: data.branchId, scheme_id: data.schemeId, terms: data.terms as Prisma.InputJsonValue,
        interest_type: data.deposit.interestType, payout_frequency: data.deposit.interestType === 'NON_CUMULATIVE' ? data.deposit.payoutFrequency : null,
        principal: data.deposit.principal, interest_rate: data.plan.ratePercent, opened_date: toDbDate(data.deposit.openingDate),
        tenure_months: data.deposit.tenureMonths, tenure_days: data.deposit.tenureDays, maturity_date: toDbDate(data.plan.maturityDate),
        total_interest: data.plan.totalInterest, maturity_amount: data.plan.maturityAmount, remarks: data.remarks,
        created_by: data.createdBy, updated_by: data.createdBy,
        ...(data.renewal
          ? { account_no: data.renewal.accountNo, status: 'ACTIVE' as const, approval_state: 'APPROVED' as const, renewed_from_id: data.renewal.fromId, renewal_mode: data.renewal.mode }
          : {}),
      },
    });
    if (data.plan.payouts.length && data.deposit.interestType === 'NON_CUMULATIVE') {
      await tx.fdPayout.createMany({
        data: data.plan.payouts.map((p) => ({ account_id: account.id, payout_no: p.payoutNo, payout_date: toDbDate(p.date), interest: p.interest })),
      });
    }
    return account;
  }

  async open(p: Principal, dto: FdOpenInput) {
    const member = await this.prisma.member.findUnique({ where: { id: dto.memberId } });
    if (!member) throw notFound('member');
    this.access.assert(p, 'fd.open', { branchId: member.branch_id });
    if (member.status !== 'ACTIVE') throw new AppError('MEMBER_NOT_ACTIVE', HttpStatus.CONFLICT);
    const scheme = await this.activeScheme(this.prisma, dto.schemeId);
    const terms = this.terms(scheme);
    const today = await this.clock.today();
    if (dto.openingDate > today) {
      throw new AppError('VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY, undefined, [{ field: 'openingDate', code: 'validation:futureDate' }]);
    }
    if (member.admission_date && dto.openingDate < fromDbDate(member.admission_date)) {
      throw new AppError('FD_VALUE_DATE_INVALID', HttpStatus.UNPROCESSABLE_ENTITY, { reason: 'BEFORE_ADMISSION' });
    }
    const deposit: FdDeposit = {
      openingDate: dto.openingDate, principal: money(new Decimal(dto.principal)), tenureMonths: dto.tenureMonths, tenureDays: dto.tenureDays,
      interestType: dto.interestType, payoutFrequency: dto.interestType === 'NON_CUMULATIVE' ? dto.payoutFrequency ?? null : null,
    };
    const plan = this.plan(terms, deposit, fromDbDate(member.birth_date));
    return this.prisma.tx(async (tx) => {
      const account = await this.createAccount(tx, {
        memberId: member.id, branchId: member.branch_id, schemeId: scheme.id, terms, deposit, plan, remarks: dto.remarks ?? null, createdBy: p.userId,
      });
      const payload: OpeningPayload = { accountId: account.id, openingDate: dto.openingDate, payment: dto.payment };
      const approval = await this.approvals.submit(tx, p, {
        actionCode: 'FD_ACCOUNT_OPENING',
        entityType: 'FD_ACCOUNT',
        entityId: account.id,
        branchId: member.branch_id,
        amount: deposit.principal,
        payload: payload as unknown as Record<string, unknown>,
        summary: {
          memberNo: member.member_no, name: member.full_name, scheme: scheme.code, amount: deposit.principal, interestType: deposit.interestType,
          payoutFrequency: deposit.payoutFrequency, ratePercent: plan.ratePercent, tenure: `${deposit.tenureMonths}m ${deposit.tenureDays}d`,
          maturityDate: plan.maturityDate, maturityAmount: plan.maturityAmount, paymentMode: dto.payment.paymentMode,
        },
        remarks: dto.remarks,
      });
      return { id: account.id, approval };
    });
  }

  private async nextNumber(tx: Tx, branchId: string, date: string) {
    return (await tx.$queryRaw<{ n: string }[]>`SELECT cssl_fn_next_number('FD_ACCOUNT', ${branchId}::uuid, ${date}::date) AS n`)[0].n;
  }

  /** Approval: allot the number and post the deposit receipt (Dr cash/bank, Cr fixed deposits). */
  private async executeOpening(tx: Tx, req: ApprovalRequest, checkerId: string | null) {
    const p = req.payload as unknown as OpeningPayload;
    const a = await this.lock(tx, p.accountId);
    if (a.status !== 'PENDING_APPROVAL') throw new AppError('FD_INVALID_STATUS_TRANSITION', HttpStatus.CONFLICT, { from: a.status });
    const member = await tx.member.findUniqueOrThrow({ where: { id: a.member_id } });
    if (member.status !== 'ACTIVE') throw new AppError('MEMBER_NOT_ACTIVE', HttpStatus.CONFLICT);
    const actor = checkerId ?? req.maker_id;
    const accountNo = await this.nextNumber(tx, a.branch_id, p.openingDate);
    const principal = dec(a.principal);
    const txnId = randomUUID();
    const settlement = await this.posting.settlementAccount(tx, p.payment.paymentMode, p.payment.bankAccountId, p.openingDate, a.branch_id);
    const ref = p.payment.paymentRef ? ` (ref ${p.payment.paymentRef})` : '';
    const voucherId = await this.posting.post(tx, {
      eventCode: 'FD_DEPOSIT', schemeKey: a.scheme_id, voucherType: 'RECEIPT', branchId: a.branch_id, valueDate: p.openingDate,
      narration: `Fixed deposit a/c ${accountNo}${ref}`,
      source: { type: 'FD_TXN', id: txnId, purpose: 'DEPOSIT' },
      createdBy: req.maker_id, approvedBy: checkerId, approvalId: req.id,
      lines: [
        { accountId: settlement, drCr: 'DR', amount: principal, memberId: a.member_id },
        { component: 'FD_DEPOSIT', drCr: 'CR', amount: principal, memberId: a.member_id, subLedgerType: 'FD', subLedgerId: a.id },
      ],
    });
    await tx.fdTransaction.create({
      data: {
        id: txnId, account_id: a.id, branch_id: a.branch_id, member_id: a.member_id, txn_type: 'DEPOSIT', amount: money(principal),
        cash_amount: money(principal), balance_after: money(principal), payable_after: '0', value_date: toDbDate(p.openingDate),
        payment_mode: p.payment.paymentMode, payment_ref: p.payment.paymentRef ?? null, bank_account_id: p.payment.bankAccountId ?? null,
        voucher_id: voucherId, approval_id: req.id, created_by: req.maker_id,
      },
    });
    await tx.fdAccount.update({
      where: { id: a.id },
      data: { account_no: accountNo, status: 'ACTIVE', approval_state: 'APPROVED', balance: money(principal), last_txn_date: toDbDate(p.openingDate), updated_by: actor },
    });
    return { accountNo, voucherId };
  }

  // ── Interest payment (posted payouts paid out at the counter) ─────────────
  async payInterest(p: Principal, id: string, dto: FdInterestPaymentInput) {
    const a = await this.load(id);
    const amount = new Decimal(dto.amount);
    this.access.assert(p, 'fd.interest.pay', { branchId: a.branch_id, amount: money(amount) });
    const today = await this.clock.today();
    return this.prisma.tx(async (tx) => {
      const locked = await this.lock(tx, id);
      this.assertLive(locked);
      this.assertValueDate(locked, dto.valueDate, today);
      const payable = dec(locked.interest_payable);
      if (amount.gt(payable)) throw new AppError('FD_PAYMENT_EXCEEDS_PAYABLE', HttpStatus.UNPROCESSABLE_ENTITY, { payable: money(payable) });
      const txnId = randomUUID();
      const settlement = await this.posting.settlementAccount(tx, dto.payment.paymentMode, dto.payment.bankAccountId, dto.valueDate, locked.branch_id);
      const ref = dto.payment.paymentRef ? ` (ref ${dto.payment.paymentRef})` : '';
      const voucherId = await this.posting.post(tx, {
        eventCode: 'FD_INTEREST_PAYMENT', schemeKey: locked.scheme_id, voucherType: 'PAYMENT', branchId: locked.branch_id, valueDate: dto.valueDate,
        narration: `Interest paid on FD a/c ${locked.account_no}${ref}`,
        source: { type: 'FD_TXN', id: txnId, purpose: 'INTEREST_PAYMENT' },
        createdBy: p.userId,
        lines: [
          { component: 'FD_INTEREST_PAYABLE', drCr: 'DR', amount, memberId: locked.member_id, subLedgerType: 'FD_INT', subLedgerId: locked.id },
          { accountId: settlement, drCr: 'CR', amount, memberId: locked.member_id },
        ],
      });
      const after = payable.minus(amount);
      const txn = await tx.fdTransaction.create({
        data: {
          id: txnId, account_id: locked.id, branch_id: locked.branch_id, member_id: locked.member_id, txn_type: 'INTEREST_PAYMENT',
          amount: money(amount), cash_amount: money(amount), balance_after: money(locked.balance), payable_after: money(after),
          value_date: toDbDate(dto.valueDate), payment_mode: dto.payment.paymentMode, payment_ref: dto.payment.paymentRef ?? null,
          bank_account_id: dto.payment.bankAccountId ?? null, remarks: dto.remarks ?? null, voucher_id: voucherId, created_by: p.userId,
        },
      });
      await tx.fdAccount.update({
        where: { id: locked.id },
        data: {
          interest_payable: money(after), interest_paid: money(dec(locked.interest_paid).plus(amount)),
          last_txn_date: toDbDate(dto.valueDate), updated_by: p.userId,
        },
      });
      return txn;
    });
  }

  // ── Closure: maturity or premature (maker-checker), optional renewal ─────
  /**
   * What a closure on `closureDate` pays. On or after the maturity date: the remaining contracted interest (cumulative)
   * or the remaining scheduled payouts (non-cumulative); no interest after maturity. Before it: the scheme's premature
   * rules, netted against interest already posted (excess is recovered). TDS is estimated on the date; the executed
   * closure recomputes everything under the account lock.
   */
  async quote(db: Db, a: FdAccount, closureDate: string) {
    const terms = this.terms(a);
    const maturityDate = fromDbDate(a.maturity_date);
    const openingDate = fromDbDate(a.opened_date);
    const closureType = closureDate >= maturityDate ? ('MATURITY' as const) : ('PREMATURE' as const);
    const creditTo: CreditTo = a.interest_type === 'CUMULATIVE' ? 'DEPOSIT' : 'PAYABLE';
    let interest: Decimal;
    let recovery = new Decimal(0);
    let ratePercent = a.interest_rate.toString();
    if (closureType === 'MATURITY') {
      if (a.interest_type === 'CUMULATIVE') {
        interest = Decimal.max(dec(a.total_interest).minus(dec(a.interest_posted)), 0);
      } else {
        const agg = await db.fdPayout.aggregate({ where: { account_id: a.id, status: 'SCHEDULED' }, _sum: { interest: true } });
        interest = dec(agg._sum.interest);
      }
    } else {
      if (!terms.prematureAllowed) throw new AppError('FD_PREMATURE_NOT_ALLOWED', HttpStatus.UNPROCESSABLE_ENTITY);
      if (daysBetween(openingDate, closureDate) < terms.lockInDays) {
        throw new AppError('FD_LOCK_IN_NOT_COMPLETED', HttpStatus.UNPROCESSABLE_ENTITY, { lockInDays: terms.lockInDays });
      }
      const member = await db.member.findUniqueOrThrow({ where: { id: a.member_id }, select: { birth_date: true } });
      const r = prematureClosure(terms, {
        interestType: a.interest_type as InterestType, principal: money(a.principal), ratePercent: a.interest_rate.toString(), openingDate,
        seniorExtra: seniorExtra(terms, fromDbDate(member.birth_date), openingDate),
      }, closureDate, money(a.interest_posted));
      interest = new Decimal(money(r.netInterestPayable));
      recovery = new Decimal(money(r.excessInterestRecovery));
      ratePercent = r.applicableRatePercent.toString();
    }
    const t = interest.gt(0) ? await this.tds(db, a, interest, closureDate, false) : { tds: new Decimal(0) };
    const net = interest.minus(t.tds);
    const deposit = dec(a.balance).plus(creditTo === 'DEPOSIT' ? net : 0);
    const payable = dec(a.interest_payable).plus(creditTo === 'PAYABLE' ? net : 0);
    recovery = Decimal.min(recovery, deposit.plus(payable));
    return {
      closureType, closureDate, maturityDate, completedDays: daysBetween(openingDate, closureDate), ratePercent,
      principal: money(a.principal), interestPosted: money(a.interest_posted), interest: money(interest), tds: money(t.tds),
      recovery: money(recovery), deposit: money(deposit), interestPayable: money(payable), payout: money(deposit.plus(payable).minus(recovery)),
    };
  }

  /** Renewal split of a maturity payout: the new deposit's principal and what is paid out now. */
  private renewalSplit(a: FdAccount, payout: string, mode: FdRenewalInput['mode']) {
    const total = new Decimal(payout);
    const r = computeFdRenewal({ maturedPrincipal: money(a.principal), interest: money(Decimal.max(total.minus(dec(a.principal)), 0)), mode });
    return { principal: r.renewalPrincipal.toFixed(2), payout: r.payoutAmount.toFixed(2) };
  }

  private assertClosable(a: FdAccount, closureDate: string, today: string) {
    this.assertLive(a);
    this.assertValueDate(a, closureDate, today);
  }

  async closureQuote(p: Principal, id: string, closureDate: string | undefined, renewalMode: FdRenewalInput['mode'] | undefined) {
    const a = await this.load(id);
    this.access.assert(p, 'fd.view', { branchId: a.branch_id });
    const today = await this.clock.today();
    const date = closureDate ?? today;
    this.assertClosable(a, date, today);
    const q = await this.quote(this.prisma, a, date);
    return { ...q, renewal: renewalMode && q.closureType === 'MATURITY' ? { mode: renewalMode, ...this.renewalSplit(a, q.payout, renewalMode) } : null };
  }

  /** A renewal is allowed at maturity only, when the scheme allows it; the new deposit follows its scheme's rules. */
  private async renewalPlan(db: Db, a: FdAccount, closureType: 'MATURITY' | 'PREMATURE', renewal: FdRenewalInput, principal: string, openingDate: string) {
    if (closureType !== 'MATURITY' || !this.terms(a).renewalAllowed) throw new AppError('FD_RENEWAL_NOT_ALLOWED', HttpStatus.UNPROCESSABLE_ENTITY);
    const member = await db.member.findUniqueOrThrow({ where: { id: a.member_id } });
    if (member.status !== 'ACTIVE') throw new AppError('MEMBER_NOT_ACTIVE', HttpStatus.CONFLICT);
    const scheme = await this.activeScheme(db, renewal.schemeId);
    const terms = this.terms(scheme);
    const deposit: FdDeposit = {
      openingDate, principal, tenureMonths: renewal.tenureMonths, tenureDays: renewal.tenureDays, interestType: renewal.interestType,
      payoutFrequency: renewal.interestType === 'NON_CUMULATIVE' ? renewal.payoutFrequency ?? null : null,
    };
    return { scheme, terms, deposit, plan: this.plan(terms, deposit, fromDbDate(member.birth_date)) };
  }

  async requestClosure(p: Principal, id: string, dto: FdClosureInput) {
    const a = await this.load(id);
    this.access.assert(p, 'fd.close', { branchId: a.branch_id });
    const today = await this.clock.today();
    this.assertClosable(a, dto.closureDate, today);
    const q = await this.quote(this.prisma, a, dto.closureDate);
    const renewal = dto.renewal ?? null;
    let split: { principal: string; payout: string } | null = null;
    if (renewal) {
      if (q.closureType !== 'MATURITY') throw new AppError('FD_RENEWAL_NOT_ALLOWED', HttpStatus.UNPROCESSABLE_ENTITY);
      split = this.renewalSplit(a, q.payout, renewal.mode);
      await this.renewalPlan(this.prisma, a, q.closureType, renewal, split.principal, dto.closureDate);
    }
    const member = await this.prisma.member.findUniqueOrThrow({ where: { id: a.member_id } });
    const payload: ClosurePayload = { accountId: id, closureDate: dto.closureDate, reason: dto.reason, payment: dto.payment, renewal };
    return this.prisma.tx((tx) =>
      this.approvals.submit(tx, p, {
        actionCode: 'FD_CLOSURE',
        entityType: 'FD_ACCOUNT',
        entityId: id,
        branchId: a.branch_id,
        amount: split ? split.payout : q.payout,
        payload: payload as unknown as Record<string, unknown>,
        summary: {
          accountNo: a.account_no, memberNo: member.member_no, name: member.full_name, closureType: q.closureType, principal: q.principal,
          interest: q.interest, tds: q.tds, recovery: q.recovery, payout: split ? split.payout : q.payout, paymentMode: dto.payment.paymentMode,
          renewalAmount: split ? split.principal : null, reason: dto.reason,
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
    const q = await this.quote(tx, a, p.closureDate);
    const actor: Actor = { createdBy: req.maker_id, approvedBy: checkerId, approvalId: req.id };
    const updatedBy = checkerId ?? req.maker_id;

    if (q.closureType === 'MATURITY' && a.interest_type === 'NON_CUMULATIVE') {
      // Each remaining payout posts on its own date (and financial year for TDS).
      a = (await this.postDuePayouts(tx, a, fromDbDate(a.maturity_date), actor)).account;
    } else {
      if (q.closureType === 'PREMATURE') {
        await tx.fdPayout.updateMany({ where: { account_id: a.id, status: 'SCHEDULED' }, data: { status: 'CANCELLED' } });
      }
      const interest = new Decimal(q.interest);
      if (interest.gt(0)) {
        const kind = q.closureType === 'MATURITY' ? 'maturity' : `premature closure at ${q.ratePercent}%`;
        a = (await this.postInterest(tx, a, {
          gross: interest, valueDate: p.closureDate, creditTo: a.interest_type === 'CUMULATIVE' ? 'DEPOSIT' : 'PAYABLE',
          // Keyed by account: the database itself rejects a second closure interest credit for the same deposit.
          source: { type: 'FD_INTEREST', id: a.id, purpose: 'CLOSURE' },
          narration: `Interest on FD a/c ${a.account_no} (${kind})`, ...actor,
        })).account;
      }
    }

    const deposit = dec(a.balance);
    const payable = dec(a.interest_payable);
    const recovery = Decimal.min(new Decimal(q.recovery), deposit.plus(payable));
    const total = deposit.plus(payable).minus(recovery);
    let renewal: { accountId: string; accountNo: string; principal: string } | null = null;
    let renewalPlan: Awaited<ReturnType<FdService['renewalPlan']>> | null = null;
    let transfer = new Decimal(0);
    if (p.renewal) {
      const split = this.renewalSplit(a, money(total), p.renewal.mode);
      renewalPlan = await this.renewalPlan(tx, a, q.closureType, p.renewal, split.principal, p.closureDate);
      transfer = new Decimal(split.principal);
    }
    const cash = total.minus(transfer);
    const renewalId = randomUUID();
    const txnId = randomUUID();
    const settlement = await this.posting.settlementAccount(tx, p.payment.paymentMode, p.payment.bankAccountId, p.closureDate, a.branch_id);
    // The renewal is credited to the deposit account mapped for the NEW scheme.
    const renewalAccount = renewalPlan ? await this.posting.resolveAccount(tx, 'FD_CLOSURE', renewalPlan.scheme.id, 'FD_DEPOSIT', p.closureDate) : null;
    const ref = p.payment.paymentRef ? ` (ref ${p.payment.paymentRef})` : '';
    const voucherId = await this.posting.post(tx, {
      eventCode: 'FD_CLOSURE', schemeKey: a.scheme_id, voucherType: transfer.gt(0) && cash.isZero() ? 'JOURNAL' : 'PAYMENT', branchId: a.branch_id,
      valueDate: p.closureDate,
      narration: `${q.closureType === 'MATURITY' ? 'Maturity' : 'Premature closure'} of FD a/c ${a.account_no}${renewalPlan ? ' with renewal' : ''}${ref}`,
      source: { type: 'FD_CLOSURE', id: a.id, purpose: 'PAYOUT' },
      ...actor,
      lines: [
        { component: 'FD_DEPOSIT', drCr: 'DR', amount: deposit, memberId: a.member_id, subLedgerType: 'FD', subLedgerId: a.id },
        { component: 'FD_INTEREST_PAYABLE', drCr: 'DR', amount: payable, memberId: a.member_id, subLedgerType: 'FD_INT', subLedgerId: a.id },
        { component: 'INTEREST_RECOVERY', drCr: 'CR', amount: recovery, memberId: a.member_id },
        { accountId: settlement, drCr: 'CR', amount: cash, memberId: a.member_id },
        ...(renewalAccount
          ? [{ accountId: renewalAccount, drCr: 'CR' as const, amount: transfer, memberId: a.member_id, subLedgerType: 'FD', subLedgerId: renewalId }]
          : []),
      ],
    });
    await tx.fdTransaction.create({
      data: {
        id: txnId, account_id: a.id, branch_id: a.branch_id, member_id: a.member_id, txn_type: 'CLOSURE', amount: money(deposit),
        payable_amount: money(payable), recovery_amount: money(recovery), transfer_amount: money(transfer), cash_amount: money(cash),
        balance_after: '0', payable_after: '0', value_date: toDbDate(p.closureDate), payment_mode: p.payment.paymentMode,
        payment_ref: p.payment.paymentRef ?? null, bank_account_id: p.payment.bankAccountId ?? null, remarks: p.reason, voucher_id: voucherId,
        approval_id: req.id, created_by: req.maker_id,
      },
    });
    await tx.fdAccount.update({
      where: { id: a.id },
      data: {
        status: 'CLOSED', closure_type: q.closureType, closed_date: toDbDate(p.closureDate), status_reason: p.reason, balance: '0', interest_payable: '0',
        interest_paid: money(dec(a.interest_paid).plus(payable)), last_txn_date: toDbDate(p.closureDate), updated_by: updatedBy,
      },
    });

    if (renewalPlan && p.renewal) {
      const accountNo = await this.nextNumber(tx, a.branch_id, p.closureDate);
      // The ledger line above was written against the pre-allotted id, so the new account takes that id.
      await this.createAccount(tx, {
        memberId: a.member_id, branchId: a.branch_id, schemeId: renewalPlan.scheme.id, terms: renewalPlan.terms, deposit: renewalPlan.deposit,
        plan: renewalPlan.plan, remarks: p.reason, createdBy: req.maker_id, renewal: { id: renewalId, fromId: a.id, mode: p.renewal.mode, accountNo },
      });
      await tx.fdTransaction.create({
        data: {
          account_id: renewalId, branch_id: a.branch_id, member_id: a.member_id, txn_type: 'DEPOSIT', amount: money(transfer), cash_amount: '0',
          transfer_amount: money(transfer), balance_after: money(transfer), payable_after: '0', value_date: toDbDate(p.closureDate),
          remarks: `Renewal of ${a.account_no}`, voucher_id: voucherId, approval_id: req.id, created_by: req.maker_id,
        },
      });
      await tx.fdAccount.update({ where: { id: renewalId }, data: { balance: money(transfer), last_txn_date: toDbDate(p.closureDate) } });
      renewal = { accountId: renewalId, accountNo, principal: money(transfer) };
    }
    return {
      closureType: q.closureType, interest: q.interest, recovery: money(recovery), interestPayable: money(payable), payout: money(cash), voucherId, renewal,
    };
  }

  /** Deposits that hold money or are being opened block member closure. */
  async openAccountCount(db: Db, memberId: string) {
    return db.fdAccount.count({ where: { member_id: memberId, status: { in: ['PENDING_APPROVAL', ...LIVE] } } });
  }

  // ── Processing job: payouts and maturity ──────────────────────────────────
  async startRun(p: Principal, dto: FdRunInput) {
    if (dto.branchId) this.access.assert(p, 'fd.run', { branchId: dto.branchId });
    else if (p.branchScope('fd.run') !== '*') throw new AppError('FORBIDDEN_BRANCH', HttpStatus.FORBIDDEN, { permission: 'fd.run' });
    const run = await this.prisma.fdRun.create({
      data: { as_of_date: toDbDate(await this.clock.today()), branch_id: dto.branchId ?? null, requested_by: p.userId },
    });
    await this.queue.enqueue(RUN_JOB, { runId: run.id }, { jobId: run.id });
    return run;
  }

  runs(p: Principal) {
    const scope = p.branchScope('fd.view');
    return this.prisma.fdRun.findMany({ where: scope === '*' ? {} : { branch_id: { in: scope } }, orderBy: { requested_at: 'desc' }, take: 100 });
  }

  async run(p: Principal, id: string) {
    const run = await this.prisma.fdRun.findUnique({ where: { id } });
    if (!run) throw notFound('fdRun');
    if (run.branch_id) this.access.assert(p, 'fd.view', { branchId: run.branch_id });
    return run;
  }

  /**
   * Job processor: posts non-cumulative payouts due on or before the run date and marks deposits whose maturity date
   * has been reached as MATURED. Each deposit is processed in its own transaction; a failure never blocks the rest.
   */
  async processRun(runId: string) {
    const run = await this.prisma.fdRun.findUnique({ where: { id: runId } });
    if (!run || run.status === 'COMPLETED') return;
    await this.prisma.fdRun.update({ where: { id: runId }, data: { status: 'RUNNING', started_at: new Date() } });
    const asOf = fromDbDate(run.as_of_date);
    try {
      const accounts = await this.prisma.fdAccount.findMany({
        where: { status: 'ACTIVE', ...(run.branch_id ? { branch_id: run.branch_id } : {}) },
        select: { id: true, account_no: true },
        orderBy: { account_no: 'asc' },
      });
      let posted = 0;
      let matured = 0;
      let interest = new Decimal(0);
      let tds = new Decimal(0);
      const errors: { accountNo: string | null; code: string }[] = [];
      for (const acc of accounts) {
        try {
          const r = await this.prisma.tx(async (tx) => {
            const a = await this.lock(tx, acc.id);
            if (a.status !== 'ACTIVE') return null;
            const res = a.interest_type === 'NON_CUMULATIVE'
              ? await this.postDuePayouts(tx, a, asOf, { createdBy: run.requested_by })
              : { account: a, posted: 0, interest: new Decimal(0), tds: new Decimal(0) };
            const isMatured = asOf >= fromDbDate(a.maturity_date);
            if (isMatured) await tx.fdAccount.update({ where: { id: a.id }, data: { status: 'MATURED' } });
            return { ...res, isMatured };
          });
          if (r) {
            posted += r.posted;
            interest = interest.plus(r.interest);
            tds = tds.plus(r.tds);
            if (r.isMatured) matured++;
          }
        } catch (e) {
          errors.push({ accountNo: acc.account_no, code: e instanceof AppError ? e.code : 'INTERNAL' });
          this.logger.error(`FD run for ${acc.account_no} failed: ${(e as Error).message}`);
        }
      }
      await this.prisma.fdRun.update({
        where: { id: runId },
        data: {
          status: 'COMPLETED', accounts_checked: accounts.length, payouts_posted: posted, accounts_matured: matured, accounts_failed: errors.length,
          total_interest: money(interest), total_tds: money(tds), errors: errors as Prisma.InputJsonValue, finished_at: new Date(),
        },
      });
    } catch (e) {
      await this.prisma.fdRun.update({
        where: { id: runId },
        data: { status: 'FAILED', errors: [{ accountNo: null, code: 'INTERNAL' }] as Prisma.InputJsonValue, finished_at: new Date() },
      });
      throw e;
    }
  }

  // ── Form 15G / 15H declarations ───────────────────────────────────────────
  declarationYears() {
    return this.prisma.financialYear.findMany({ select: { id: true, code: true, start_date: true, end_date: true }, orderBy: { start_date: 'desc' } });
  }

  async declarations(p: Principal, q: { memberId?: string | null; financialYearId?: string | null }) {
    return this.prisma.tdsDeclaration.findMany({
      where: {
        member: this.access.branchFilter(p, 'fd.view'),
        ...(q.memberId ? { member_id: q.memberId } : {}),
        ...(q.financialYearId ? { financial_year_id: q.financialYearId } : {}),
      },
      orderBy: [{ declaration_date: 'desc' }],
      include: {
        financial_year: { select: { id: true, code: true, start_date: true, end_date: true } },
        member: { select: { id: true, member_no: true, full_name: true, full_name_gu: true } },
      },
    });
  }

  async addDeclaration(p: Principal, dto: TdsDeclarationInput) {
    const member = await this.prisma.member.findUnique({ where: { id: dto.memberId } });
    if (!member) throw notFound('member');
    this.access.assert(p, 'fd.tds.manage', { branchId: member.branch_id });
    const fy = await this.prisma.financialYear.findUnique({ where: { id: dto.financialYearId } });
    if (!fy) throw new AppError('FINANCIAL_YEAR_NOT_FOUND', HttpStatus.UNPROCESSABLE_ENTITY);
    const existing = await this.prisma.tdsDeclaration.findUnique({
      where: { member_id_financial_year_id: { member_id: dto.memberId, financial_year_id: dto.financialYearId } },
    });
    if (existing?.status === 'ACTIVE') throw new AppError('FD_TDS_DECLARATION_EXISTS', HttpStatus.CONFLICT);
    const data = {
      form_type: dto.formType, declaration_date: toDbDate(dto.declarationDate), reference_no: dto.referenceNo ?? null, remarks: dto.remarks ?? null,
      status: 'ACTIVE' as const, updated_by: p.userId,
    };
    // A revoked declaration for the same year is replaced (the audit trail keeps the earlier one).
    const row = existing
      ? await this.prisma.tdsDeclaration.update({ where: { id: existing.id }, data })
      : await this.prisma.tdsDeclaration.create({ data: { ...data, member_id: dto.memberId, financial_year_id: dto.financialYearId, created_by: p.userId } });
    await this.audit.record({ action: 'fd.tdsDeclarationAdd', entityType: 'TDS_DECLARATION', entityId: row.id, branchId: member.branch_id, before: existing, after: row });
    return row;
  }

  async revokeDeclaration(p: Principal, id: string, reason: string | null | undefined) {
    const before = await this.prisma.tdsDeclaration.findUnique({ where: { id }, include: { member: { select: { branch_id: true } } } });
    if (!before) throw notFound('tdsDeclaration');
    this.access.assert(p, 'fd.tds.manage', { branchId: before.member.branch_id });
    const after = await this.prisma.tdsDeclaration.update({
      where: { id },
      data: { status: 'INACTIVE', remarks: reason ?? before.remarks, updated_by: p.userId },
    });
    await this.audit.record({ action: 'fd.tdsDeclarationRevoke', entityType: 'TDS_DECLARATION', entityId: id, branchId: before.member.branch_id, before, after });
    return after;
  }

  // ── Documents ─────────────────────────────────────────────────────────────
  async documentData(p: Principal, id: string) {
    return this.get(p, id);
  }
}
