import { HttpStatus, Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { Prisma, type AgentCollection, type ApprovalRequest } from '@prisma/client';
import { randomBytes } from 'node:crypto';
import Decimal from 'decimal.js';
import { computeCommission, type CommissionRule, type RoundingConfig } from '@cssl/financial-engine';
import type {
  AgentCollectionInput,
  AgentSettlementInput,
  CollectionListQuery,
  CollectionSummaryQuery,
  CollectionVerifyInput,
  CommissionListQuery,
  CommissionPaymentInput,
  CommissionRuleInput,
  CommissionRunInput,
  SettlementListQuery,
  SimpleCommissionRule,
} from '@cssl/shared-validation';
import { fromDbDate, toDbDate } from '@cssl/database';
import { PrismaService, Tx } from '../../prisma/prisma.service';
import { AppError, notFound } from '../../common/errors';
import { ENV, type Env } from '../../config/env';
import { Principal } from '../rbac/principal';
import { AccessService } from '../rbac/access.service';
import { AuditService } from '../audit/audit.service';
import { ApprovalsService } from '../approvals/approvals.service';
import { PostingService } from '../accounting/posting.service';
import { SocietyClock } from '../society/society-clock.service';
import { RdService } from '../rd/rd.service';
import { SavingsService } from '../savings/savings.service';
import { LoanServicingService } from '../loans/loan-servicing.service';
import { AgentAllocationService } from './agent-allocation.service';
import { AgentsService, monthRange } from './agents.service';

const money = (v: { toFixed(n: number): string }) => v.toFixed(2);
const dec = (v: Prisma.Decimal | Decimal | string | null | undefined) => new Decimal(v === null || v === undefined ? 0 : v.toString());
const total = (c: Pick<AgentCollection, 'amount' | 'late_fee'>) => dec(c.amount).plus(dec(c.late_fee));

interface SettlementPayload { settlementId: string }
interface CommissionPayload { commissionId: string }

/** Validated plan rule → financial engine rule (drops blank caps and empty product entries). */
function engineRule(r: CommissionRuleInput | SimpleCommissionRule): CommissionRule {
  const caps = { ...(r.min ? { min: r.min } : {}), ...(r.max ? { max: r.max } : {}) };
  switch (r.type) {
    case 'FIXED_PER_TRANSACTION':
      return { type: r.type, amount: r.amount, ...caps };
    case 'PERCENT_OF_COLLECTION':
      return { type: r.type, ratePercent: r.ratePercent, ...caps };
    case 'SLAB':
      return { type: r.type, mode: r.mode, slabs: r.slabs.map((s) => (s.upTo ? { upTo: s.upTo, ratePercent: s.ratePercent } : { ratePercent: s.ratePercent })), ...caps };
    case 'PRODUCT_WISE': {
      const rules = Object.fromEntries(Object.entries(r.rules).filter(([, v]) => !!v).map(([k, v]) => [k, engineRule(v as SimpleCommissionRule)]));
      return { type: r.type, rules, ...(r.defaultRule ? { defaultRule: engineRule(r.defaultRule) } : {}), ...caps };
    }
  }
}

/**
 * Agent collections and their money trail:
 * - collection: CASH posts at once to the RD / loan / savings account against agent clearing (sub-ledger AGENT_CLR);
 *   UPI / bank transfer waits until another user verifies the receipt in the society's bank, then posts to that bank;
 * - the client's transaction id is unique, so a retried or duplicated submission returns the first result;
 * - end-of-day settlement (AGENT_SETTLEMENT approval) receives the cash and clears agent clearing, recording any
 *   shortage (recoverable from the agent) or excess (payable to the agent);
 * - monthly commission (AGENT_COMMISSION approval) accrues expense and payable; payment may recover a shortage.
 */
@Injectable()
export class CollectionsService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly approvals: ApprovalsService,
    private readonly posting: PostingService,
    private readonly clock: SocietyClock,
    private readonly agents: AgentsService,
    private readonly allocations: AgentAllocationService,
    private readonly rd: RdService,
    private readonly savings: SavingsService,
    private readonly loans: LoanServicingService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  onModuleInit() {
    this.approvals.register('AGENT_SETTLEMENT', {
      execute: (tx, req, checkerId) => this.executeSettlement(tx, req, checkerId),
      onReject: (tx, req, checkerId) => this.rejectSettlement(tx, req, checkerId),
    });
    this.approvals.register('AGENT_COMMISSION', {
      execute: (tx, req, checkerId) => this.executeCommission(tx, req, checkerId),
      onReject: (tx, req, checkerId) => this.rejectCommission(tx, req, checkerId),
    });
  }

  private async lockAgent(tx: Tx, agentId: string) {
    await tx.$queryRaw`SELECT id FROM cssl_agents WHERE id = ${agentId}::uuid FOR UPDATE`;
    return this.agents.load(tx, agentId);
  }

  private nextNumber(tx: Tx, series: string, branchId: string, date: string) {
    return tx.$queryRaw<{ n: string }[]>`SELECT cssl_fn_next_number(${series}, ${branchId}::uuid, ${date}::date) AS n`.then((r) => r[0].n);
  }

  /** Field agents see only their own records; other users need agents.view in the branch. */
  private async scope(p: Principal): Promise<Record<string, unknown>> {
    const own = await this.agents.forUser(this.prisma, p.userId);
    const branch = p.hasAny('agents.view') ? this.access.branchFilter(p, 'agents.view') : null;
    if (branch && own) return { OR: [branch, { agent_id: own.id }] };
    if (branch) return branch;
    if (own) return { agent_id: own.id };
    throw new AppError('FORBIDDEN', HttpStatus.FORBIDDEN, { permission: 'agents.view' });
  }

  /** Post a collection to its account. CASH goes to agent clearing; digital to the society's bank. */
  private async postToAccount(
    tx: Tx,
    c: { accountType: string; accountId: string; amount: Decimal; lateFee: Decimal; valueDate: string; remarks?: string | null },
    payment: { paymentMode: 'CASH' | 'UPI' | 'BANK_TRANSFER'; paymentRef: string; bankAccountId?: string | null; agentId?: string | null },
    createdBy: string,
    today: string,
  ): Promise<{ txnId: string; voucherId: string }> {
    if (c.accountType === 'RD') {
      const txn = await this.rd.collectInTx(tx, c.accountId, { amount: c.amount, lateFee: c.lateFee, valueDate: c.valueDate, payment, remarks: c.remarks, createdBy }, today);
      return { txnId: txn.id, voucherId: txn.voucher_id! };
    }
    if (c.accountType === 'SAVINGS') {
      const txn = await this.savings.depositInTx(tx, c.accountId, { amount: c.amount, valueDate: c.valueDate, payment, remarks: c.remarks, createdBy }, today);
      return { txnId: txn.id, voucherId: txn.voucher_id! };
    }
    const { txn } = await this.loans.repayInTx(tx, c.accountId, { amount: c.amount, valueDate: c.valueDate, payment, remarks: c.remarks, createdBy }, today);
    return { txnId: txn.id, voucherId: txn.voucher_id! };
  }

  // ── Collection ────────────────────────────────────────────────────────────
  /**
   * Record a collection. The agent is the signed-in user's agent record; staff entering an agent's sheet name the
   * agent. A repeated `clientTxnId` returns the original collection (`duplicate: true`) and never posts again.
   */
  async collect(p: Principal, dto: AgentCollectionInput) {
    const own = await this.agents.forUser(this.prisma, p.userId);
    if (own && dto.agentId && dto.agentId !== own.id) throw new AppError('FORBIDDEN', HttpStatus.FORBIDDEN, { permission: 'agents.collect' });
    const agentId = own?.id ?? dto.agentId;
    if (!agentId) throw new AppError('VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY, undefined, [{ field: 'agentId', code: 'validation:required' }]);
    const agent0 = await this.agents.load(this.prisma, agentId);
    const amount = new Decimal(dto.amount);
    const lateFee = new Decimal(dto.lateFee);
    this.access.assert(p, 'agents.collect', { branchId: agent0.branch_id, amount: money(amount.plus(lateFee)) });

    const prior = await this.prisma.agentCollection.findUnique({ where: { client_txn_id: dto.clientTxnId } });
    if (prior) return this.duplicate(prior, dto, agentId);

    const today = await this.clock.today();
    const valueDate = dto.valueDate ?? today;
    if (valueDate > today) throw new AppError('VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY, undefined, [{ field: 'valueDate', code: 'validation:futureDate' }]);
    // The device clock may run a little fast; anything further ahead is refused (also enforced by a DB check).
    const deviceRecordedAt = dto.deviceRecordedAt ? new Date(dto.deviceRecordedAt) : null;
    if (deviceRecordedAt && deviceRecordedAt.getTime() > Date.now() + 5 * 60_000) {
      throw new AppError('VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY, undefined, [{ field: 'deviceRecordedAt', code: 'validation:futureDate' }]);
    }
    const cash = dto.paymentMode === 'CASH';
    if (!cash && !(await this.agents.features()).digitalCollectionsEnabled) throw new AppError('AGENT_DIGITAL_DISABLED', HttpStatus.UNPROCESSABLE_ENTITY);

    try {
      const row = await this.prisma.tx(async (tx) => {
        // One agent's collections are serialised: the cash-limit check and the duplicate check see each other.
        const agent = await this.lockAgent(tx, agentId);
        const again = await tx.agentCollection.findUnique({ where: { client_txn_id: dto.clientTxnId } });
        if (again) return { duplicateOf: again };
        if (agent.status !== 'ACTIVE') throw new AppError('AGENT_INACTIVE', HttpStatus.CONFLICT);
        const allocation = await this.allocations.current(tx, dto.accountType, dto.accountId);
        if (!allocation || allocation.agent_id !== agent.id || valueDate < fromDbDate(allocation.from_date)) {
          throw new AppError('AGENT_ACCOUNT_NOT_ALLOCATED', HttpStatus.UNPROCESSABLE_ENTITY);
        }
        const base = {
          client_txn_id: dto.clientTxnId, agent_id: agent.id, branch_id: allocation.branch_id, member_id: allocation.member_id, account_type: dto.accountType,
          account_id: dto.accountId, amount: money(amount), late_fee: money(lateFee), payment_mode: dto.paymentMode, payment_ref: dto.paymentRef ?? null,
          value_date: toDbDate(valueDate), remarks: dto.remarks ?? null, device_id: dto.deviceId ?? null, created_by: p.userId,
          signature: dto.signature ?? null, device_recorded_at: deviceRecordedAt,
        };
        if (!cash) return { row: await tx.agentCollection.create({ data: { ...base, status: 'PENDING_VERIFICATION' } }) };

        if (agent.cash_limit !== null) {
          const held = (await this.agents.cashHeld(tx, [agent.id])).get(agent.id) ?? new Decimal(0);
          if (held.plus(amount).plus(lateFee).gt(dec(agent.cash_limit))) {
            throw new AppError('AGENT_CASH_LIMIT_EXCEEDED', HttpStatus.UNPROCESSABLE_ENTITY, { limit: money(dec(agent.cash_limit)), held: money(held) });
          }
        }
        const receiptNo = await this.nextNumber(tx, 'AGENT_RECEIPT', allocation.branch_id, valueDate);
        const posted = await this.postToAccount(
          tx, { accountType: dto.accountType, accountId: dto.accountId, amount, lateFee, valueDate, remarks: dto.remarks },
          { paymentMode: 'CASH', paymentRef: receiptNo, agentId: agent.id }, p.userId, today,
        );
        return {
          row: await tx.agentCollection.create({
            data: {
              ...base, status: 'POSTED', receipt_no: receiptNo, verify_token: randomBytes(18).toString('base64url'), source_txn_id: posted.txnId,
              voucher_id: posted.voucherId, posted_at: new Date(),
            },
          }),
        };
      });
      if ('duplicateOf' in row && row.duplicateOf) return this.duplicate(row.duplicateOf, dto, agentId);
      const created = (row as { row: AgentCollection }).row;
      await this.audit.record({ action: 'agents.collect', entityType: 'AGENT_COLLECTION', entityId: created.id, after: created });
      return { ...created, duplicate: false };
    } catch (e) {
      // A concurrent request with the same client id won the insert: answer with its result.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        const winner = await this.prisma.agentCollection.findUnique({ where: { client_txn_id: dto.clientTxnId } });
        if (winner) return this.duplicate(winner, dto, agentId);
      }
      throw e;
    }
  }

  private duplicate(prior: AgentCollection, dto: AgentCollectionInput, agentId: string) {
    const same =
      prior.agent_id === agentId && prior.account_type === dto.accountType && prior.account_id === dto.accountId && prior.payment_mode === dto.paymentMode
      && dec(prior.amount).eq(dto.amount) && dec(prior.late_fee).eq(dto.lateFee);
    if (!same) throw new AppError('IDEMPOTENCY_KEY_MISMATCH', HttpStatus.CONFLICT, { reason: 'CLIENT_TXN_ID_REUSED' });
    return { ...prior, duplicate: true };
  }

  /** Verify (post to the bank account) or reject a digital collection. The verifier is neither the agent nor the recorder. */
  async verify(p: Principal, id: string, dto: CollectionVerifyInput) {
    const c0 = await this.prisma.agentCollection.findUnique({ where: { id }, include: { agent: true } });
    if (!c0) throw notFound('collection');
    this.access.assert(p, 'agents.collections.verify', { branchId: c0.branch_id, amount: money(total(c0)) });
    if (p.userId === c0.created_by || p.userId === c0.agent.user_id) throw new AppError('MAKER_CANNOT_CHECK', HttpStatus.FORBIDDEN);
    const today = await this.clock.today();
    const row = await this.prisma.tx(async (tx) => {
      await tx.$queryRaw`SELECT id FROM cssl_agent_collections WHERE id = ${id}::uuid FOR UPDATE`;
      const c = await tx.agentCollection.findUniqueOrThrow({ where: { id } });
      if (c.status !== 'PENDING_VERIFICATION') throw new AppError('AGENT_COLLECTION_NOT_PENDING', HttpStatus.CONFLICT, { status: c.status });
      if (dto.decision === 'REJECT') {
        return tx.agentCollection.update({
          where: { id }, data: { status: 'REJECTED', rejection_reason: dto.reason!, verified_by: p.userId, verified_at: new Date() },
        });
      }
      const valueDate = dto.valueDate ?? today;
      if (valueDate > today || valueDate < fromDbDate(c.value_date)) {
        throw new AppError('VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY, undefined, [{ field: 'valueDate', code: 'validation:verifyDateRange' }]);
      }
      const receiptNo = await this.nextNumber(tx, 'AGENT_RECEIPT', c.branch_id, valueDate);
      const posted = await this.postToAccount(
        tx, { accountType: c.account_type, accountId: c.account_id, amount: dec(c.amount), lateFee: dec(c.late_fee), valueDate, remarks: c.remarks },
        { paymentMode: c.payment_mode as 'UPI' | 'BANK_TRANSFER', paymentRef: c.payment_ref!, bankAccountId: dto.bankAccountId }, p.userId, today,
      );
      return tx.agentCollection.update({
        where: { id },
        data: {
          status: 'POSTED', receipt_no: receiptNo, verify_token: randomBytes(18).toString('base64url'), source_txn_id: posted.txnId, voucher_id: posted.voucherId,
          bank_account_id: dto.bankAccountId!, posted_at: new Date(), verified_by: p.userId, verified_at: new Date(),
        },
      });
    });
    await this.audit.record({ action: dto.decision === 'VERIFY' ? 'agents.collectionVerify' : 'agents.collectionReject', entityType: 'AGENT_COLLECTION', entityId: id, before: c0, after: row });
    return row;
  }

  async list(p: Principal, q: CollectionListQuery) {
    const where: Prisma.AgentCollectionWhereInput = {
      AND: [
        await this.scope(p),
        {
          ...(q.agentId ? { agent_id: q.agentId } : {}),
          ...(q.branchId ? { branch_id: q.branchId } : {}),
          ...(q.settlementId ? { settlement_id: q.settlementId } : {}),
          ...(q.status ? { status: q.status } : {}),
          ...(q.paymentMode ? { payment_mode: q.paymentMode } : {}),
          ...(q.accountType ? { account_type: q.accountType } : {}),
          ...(q.from || q.to ? { value_date: { ...(q.from ? { gte: toDbDate(q.from) } : {}), ...(q.to ? { lte: toDbDate(q.to) } : {}) } } : {}),
          ...(q.q
            ? { OR: [{ receipt_no: { contains: q.q, mode: 'insensitive' } }, { payment_ref: { contains: q.q, mode: 'insensitive' } }, { member: { member_no: { contains: q.q, mode: 'insensitive' } } }, { member: { full_name: { contains: q.q, mode: 'insensitive' } } }] }
            : {}),
        },
      ],
    } as Prisma.AgentCollectionWhereInput;
    const [rows, count, sums] = await Promise.all([
      this.prisma.agentCollection.findMany({
        where, orderBy: [{ collected_at: 'desc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize,
        include: { agent: { select: { id: true, agent_code: true, user: { select: { full_name: true, full_name_gu: true } } } } },
      }),
      this.prisma.agentCollection.count({ where }),
      this.prisma.agentCollection.aggregate({ where, _sum: { amount: true, late_fee: true } }),
    ]);
    const info = await this.agents.accountsInfo(this.prisma, rows.map((r) => ({ type: r.account_type, id: r.account_id })));
    return {
      // The signature can be large: lists only say whether one was captured; the single collection carries it.
      data: rows.map(({ signature, ...r }) => ({ ...r, hasSignature: !!signature, account: info.get(r.account_id) ?? null })),
      total: count, page: q.page, pageSize: q.pageSize,
      totals: { amount: money(dec(sums._sum.amount)), lateFee: money(dec(sums._sum.late_fee)) },
    };
  }

  async get(p: Principal, id: string) {
    const c = await this.prisma.agentCollection.findUnique({
      where: { id },
      include: { agent: { select: { id: true, agent_code: true, user_id: true, branch_id: true, user: { select: { full_name: true, full_name_gu: true } } } }, settlement: true },
    });
    if (!c) throw notFound('collection');
    this.agents.assertCanView(p, c.agent as never);
    const info = await this.agents.accountsInfo(this.prisma, [{ type: c.account_type, id: c.account_id }]);
    const users = await this.prisma.user.findMany({ where: { id: { in: [c.created_by, c.verified_by].filter(Boolean) as string[] } }, select: { id: true, full_name: true } });
    const name = (uid: string | null) => users.find((u) => u.id === uid)?.full_name ?? null;
    return { ...c, account: info.get(c.account_id) ?? null, created_by_name: name(c.created_by), verified_by_name: name(c.verified_by) };
  }

  /** Data for the receipt PDF (posted collections only). */
  async receiptData(p: Principal, id: string) {
    const c = await this.get(p, id);
    if (c.status !== 'POSTED') throw new AppError('AGENT_COLLECTION_NOT_PENDING', HttpStatus.CONFLICT, { status: c.status });
    const branch = await this.prisma.branch.findUniqueOrThrow({ where: { id: c.branch_id }, select: { name: true, name_gu: true } });
    return { ...c, branch, verifyUrl: `${this.env.RECEIPT_VERIFY_URL.replace(/\/$/, '')}/${c.verify_token}` };
  }

  /** Public receipt check (QR code): minimal, masked facts so a member can confirm the receipt is genuine. */
  async verifyReceipt(token: string) {
    const c = await this.prisma.agentCollection.findUnique({
      where: { verify_token: token },
      include: { agent: { select: { agent_code: true, user: { select: { full_name: true } } } }, member: { select: { full_name: true } } },
    });
    if (!c || c.status !== 'POSTED') return { valid: false };
    const info = await this.agents.accountsInfo(this.prisma, [{ type: c.account_type, id: c.account_id }]);
    const accountNo = info.get(c.account_id)?.accountNo ?? '';
    const branch = await this.prisma.branch.findUnique({ where: { id: c.branch_id }, select: { name: true, name_gu: true } });
    const society = await this.prisma.society.findFirst({ select: { name: true, name_gu: true } });
    const maskName = (n: string) => n.split(/\s+/).filter(Boolean).map((w, i) => (i === 0 ? w : `${w[0]}.`)).join(' ');
    return {
      valid: true,
      receiptNo: c.receipt_no,
      valueDate: fromDbDate(c.value_date),
      amount: money(total(c)),
      paymentMode: c.payment_mode,
      accountType: c.account_type,
      accountNo: accountNo.length > 4 ? `••••${accountNo.slice(-4)}` : accountNo,
      memberName: maskName(c.member.full_name),
      agentCode: c.agent.agent_code,
      agentName: maskName(c.agent.user.full_name),
      branch,
      society,
    };
  }

  // ── Settlement ────────────────────────────────────────────────────────────
  private unsettledWhere(agentId: string, upTo?: string): Prisma.AgentCollectionWhereInput {
    return { agent_id: agentId, status: 'POSTED', payment_mode: 'CASH', settlement_id: null, ...(upTo ? { value_date: { lte: toDbDate(upTo) } } : {}) };
  }

  /** What the agent must hand in: posted cash collections not yet in a settlement (optionally up to a date). */
  async settlementPreview(p: Principal, agentId: string, upTo?: string | null) {
    const agent = await this.agents.load(this.prisma, agentId);
    this.agents.assertCanView(p, agent);
    const rows = await this.prisma.agentCollection.findMany({ where: this.unsettledWhere(agentId, upTo ?? undefined), orderBy: [{ value_date: 'asc' }, { collected_at: 'asc' }] });
    const info = await this.agents.accountsInfo(this.prisma, rows.map((r) => ({ type: r.account_type, id: r.account_id })));
    const pending = await this.prisma.agentSettlement.findFirst({ where: { agent_id: agentId, status: 'PENDING_APPROVAL' } });
    const shortage = (await this.agents.shortageOutstanding(this.prisma, [agentId])).get(agentId) ?? new Decimal(0);
    return {
      expected: money(rows.reduce((s, r) => s.plus(total(r)), new Decimal(0))),
      count: rows.length,
      collections: rows.map(({ signature, ...r }) => ({ ...r, hasSignature: !!signature, account: info.get(r.account_id) ?? null })),
      pendingSettlement: pending,
      shortageOutstanding: money(shortage),
    };
  }

  async submitSettlement(p: Principal, agentId: string, dto: AgentSettlementInput) {
    const agent0 = await this.agents.load(this.prisma, agentId);
    const today = await this.clock.today();
    const date = dto.settlementDate ?? today;
    if (date > today) throw new AppError('VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY, undefined, [{ field: 'settlementDate', code: 'validation:futureDate' }]);
    this.access.assert(p, 'agents.settle', { branchId: agent0.branch_id });
    const received = new Decimal(dto.receivedAmount);
    const result = await this.prisma.tx(async (tx) => {
      const agent = await this.lockAgent(tx, agentId);
      const pending = await tx.agentSettlement.findFirst({ where: { agent_id: agentId, status: 'PENDING_APPROVAL' } });
      if (pending) throw new AppError('AGENT_SETTLEMENT_PENDING', HttpStatus.CONFLICT, { settlementId: pending.id });
      const rows = await tx.agentCollection.findMany({ where: this.unsettledWhere(agentId, date) });
      if (!rows.length) throw new AppError('AGENT_NOTHING_TO_SETTLE', HttpStatus.UNPROCESSABLE_ENTITY);
      const expected = rows.reduce((s, r) => s.plus(total(r)), new Decimal(0));
      this.access.assert(p, 'agents.settle', { branchId: agent.branch_id, amount: money(expected) });
      const diff = expected.minus(received);
      const shortage = Decimal.max(diff, 0);
      const excess = Decimal.max(diff.neg(), 0);
      const settlement = await tx.agentSettlement.create({
        data: {
          settlement_no: await this.nextNumber(tx, 'AGENT_SETTLEMENT', agent.branch_id, date), agent_id: agentId, branch_id: agent.branch_id,
          settlement_date: toDbDate(date), expected_amount: money(expected), received_amount: money(received), shortage: money(shortage), excess: money(excess),
          collection_count: rows.length, status: 'PENDING_APPROVAL', pending_slot: 1, remarks: dto.remarks ?? null, created_by: p.userId,
        },
      });
      const linked = await tx.agentCollection.updateMany({ where: { id: { in: rows.map((r) => r.id) }, settlement_id: null }, data: { settlement_id: settlement.id } });
      if (linked.count !== rows.length) throw new AppError('CONFLICT', HttpStatus.CONFLICT);
      const user = await tx.user.findUniqueOrThrow({ where: { id: agent.user_id }, select: { full_name: true } });
      const payload: SettlementPayload = { settlementId: settlement.id };
      const approval = await this.approvals.submit(tx, p, {
        actionCode: 'AGENT_SETTLEMENT', entityType: 'AGENT_SETTLEMENT', entityId: settlement.id, branchId: agent.branch_id, amount: money(expected),
        payload: payload as unknown as Record<string, unknown>,
        summary: {
          settlementNo: settlement.settlement_no, agentCode: agent.agent_code, name: user.full_name, settlementDate: date, count: rows.length,
          expected: money(expected), received: money(received), shortage: money(shortage), excess: money(excess), amount: money(expected),
        },
        remarks: dto.remarks,
      });
      await tx.agentSettlement.update({ where: { id: settlement.id }, data: { approval_id: approval.approvalId } });
      return { id: settlement.id, settlementNo: settlement.settlement_no, approval };
    });
    await this.audit.record({ action: 'agents.settlementSubmit', entityType: 'AGENT_SETTLEMENT', entityId: result.id, after: result });
    return result;
  }

  private async lockSettlement(tx: Tx, id: string) {
    await tx.$queryRaw`SELECT id FROM cssl_agent_settlements WHERE id = ${id}::uuid FOR UPDATE`;
    const s = await tx.agentSettlement.findUnique({ where: { id } });
    if (!s) throw notFound('settlement');
    if (s.status !== 'PENDING_APPROVAL') throw new AppError('APPROVAL_NOT_PENDING', HttpStatus.CONFLICT, { status: s.status });
    return s;
  }

  /** Cash received + shortage = agent clearing cleared + excess, in one receipt voucher. */
  private async executeSettlement(tx: Tx, req: ApprovalRequest, checkerId: string | null) {
    const { settlementId } = req.payload as unknown as SettlementPayload;
    const s = await this.lockSettlement(tx, settlementId);
    const rows = await tx.agentCollection.findMany({ where: { settlement_id: s.id } });
    const sum = rows.reduce((acc, r) => acc.plus(total(r)), new Decimal(0));
    if (!sum.eq(dec(s.expected_amount)) || rows.length !== s.collection_count) {
      throw new AppError('INTERNAL', HttpStatus.INTERNAL_SERVER_ERROR, { reason: 'SETTLEMENT_MISMATCH', expected: money(dec(s.expected_amount)), linked: money(sum) });
    }
    const date = fromDbDate(s.settlement_date);
    const agent = await tx.agent.findUniqueOrThrow({ where: { id: s.agent_id } });
    const cashAccount = await this.posting.settlementAccount(tx, 'CASH', null, date, s.branch_id);
    const voucherId = await this.posting.post(tx, {
      eventCode: 'AGENT_SETTLEMENT', schemeKey: null, voucherType: 'RECEIPT', branchId: s.branch_id, valueDate: date,
      narration: `Agent cash settlement ${s.settlement_no}, agent ${agent.agent_code}`,
      source: { type: 'AGENT_SETTLEMENT', id: s.id, purpose: 'SETTLEMENT' },
      createdBy: req.maker_id, approvedBy: checkerId, approvalId: req.id,
      lines: [
        { accountId: cashAccount, drCr: 'DR', amount: dec(s.received_amount) },
        { component: 'AGENT_SHORTAGE', drCr: 'DR', amount: dec(s.shortage), subLedgerType: 'AGENT_SHT', subLedgerId: agent.id },
        { component: 'AGENT_CLEARING', drCr: 'CR', amount: dec(s.expected_amount), subLedgerType: 'AGENT_CLR', subLedgerId: agent.id },
        { component: 'AGENT_EXCESS', drCr: 'CR', amount: dec(s.excess), subLedgerType: 'AGENT_EXC', subLedgerId: agent.id },
      ],
    });
    await tx.agentSettlement.update({
      where: { id: s.id }, data: { status: 'SETTLED', pending_slot: null, voucher_id: voucherId, decided_at: new Date(), decided_by: checkerId ?? req.maker_id },
    });
    return { settlementNo: s.settlement_no, voucherId };
  }

  private async rejectSettlement(tx: Tx, req: ApprovalRequest, checkerId: string) {
    const { settlementId } = req.payload as unknown as SettlementPayload;
    const s = await this.lockSettlement(tx, settlementId);
    await tx.agentCollection.updateMany({ where: { settlement_id: s.id }, data: { settlement_id: null } });
    await tx.agentSettlement.update({ where: { id: s.id }, data: { status: 'REJECTED', pending_slot: null, decided_at: new Date(), decided_by: checkerId } });
  }

  async settlements(p: Principal, q: SettlementListQuery) {
    const where = {
      AND: [
        await this.scope(p),
        {
          ...(q.agentId ? { agent_id: q.agentId } : {}),
          ...(q.branchId ? { branch_id: q.branchId } : {}),
          ...(q.status ? { status: q.status } : {}),
          ...(q.from || q.to ? { settlement_date: { ...(q.from ? { gte: toDbDate(q.from) } : {}), ...(q.to ? { lte: toDbDate(q.to) } : {}) } } : {}),
        },
      ],
    } as Prisma.AgentSettlementWhereInput;
    const [rows, count] = await Promise.all([
      this.prisma.agentSettlement.findMany({
        where, orderBy: [{ settlement_date: 'desc' }, { created_at: 'desc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize,
        include: { agent: { select: { id: true, agent_code: true, user: { select: { full_name: true, full_name_gu: true } } } } },
      }),
      this.prisma.agentSettlement.count({ where }),
    ]);
    return { data: rows, total: count, page: q.page, pageSize: q.pageSize };
  }

  async settlement(p: Principal, id: string) {
    const s = await this.prisma.agentSettlement.findUnique({
      where: { id },
      include: { agent: { select: { id: true, agent_code: true, user_id: true, branch_id: true, user: { select: { full_name: true, full_name_gu: true } } } }, collections: { orderBy: { value_date: 'asc' } } },
    });
    if (!s) throw notFound('settlement');
    this.agents.assertCanView(p, s.agent as never);
    const info = await this.agents.accountsInfo(this.prisma, s.collections.map((r) => ({ type: r.account_type, id: r.account_id })));
    return { ...s, collections: s.collections.map((r) => ({ ...r, account: info.get(r.account_id) ?? null })) };
  }

  // ── Commission ────────────────────────────────────────────────────────────
  /**
   * Compute commissions for a finished month: for each agent with a plan and no live commission for the month, the
   * posted collections dated up to the month end not yet commissioned (late-verified ones from earlier months are
   * included). Each commission is submitted for approval with a snapshot of its rule.
   */
  async computeCommissions(p: Principal, dto: CommissionRunInput) {
    if (dto.branchId) this.access.assert(p, 'agents.commission.manage', { branchId: dto.branchId });
    else this.access.assert(p, 'agents.commission.manage');
    const today = await this.clock.today();
    const { start, end } = monthRange(dto.month);
    if (end >= today) throw new AppError('AGENT_COMMISSION_PERIOD_OPEN', HttpStatus.UNPROCESSABLE_ENTITY, { periodEnd: end });
    const agents = await this.prisma.agent.findMany({
      where: { ...this.access.branchFilter(p, 'agents.commission.manage'), ...(dto.branchId ? { branch_id: dto.branchId } : {}), commission_plan_id: { not: null } },
      include: { plan: true, user: { select: { full_name: true } } },
      orderBy: { agent_code: 'asc' },
    });
    const created: { id: string; agentCode: string; commission: string; approval: unknown }[] = [];
    const skipped: { agentCode: string; reason: string }[] = [];
    await this.prisma.tx(async (tx) => {
      for (const a of agents) {
        const plan = a.plan!;
        if (plan.status !== 'ACTIVE') { skipped.push({ agentCode: a.agent_code, reason: 'PLAN_INACTIVE' }); continue; }
        await this.lockAgent(tx, a.id);
        if (await tx.agentCommission.findFirst({ where: { agent_id: a.id, period_start: toDbDate(start), active_slot: 1 } })) {
          skipped.push({ agentCode: a.agent_code, reason: 'ALREADY_COMPUTED' });
          continue;
        }
        const rows = await tx.agentCollection.findMany({ where: { agent_id: a.id, status: 'POSTED', commission_id: null, value_date: { lte: toDbDate(end) } } });
        if (!rows.length) { skipped.push({ agentCode: a.agent_code, reason: 'NO_COLLECTIONS' }); continue; }
        const rule = plan.rule as unknown as CommissionRuleInput;
        // Commission is earned on the collection amount; RD late fees are society income.
        const r = computeCommission(
          rows.map((c) => ({ amount: dec(c.amount).toFixed(2), productCode: c.account_type })),
          engineRule(rule),
          { mode: plan.rounding_mode as RoundingConfig['mode'], unit: plan.rounding_unit },
        );
        if (!r.commission.gt(0)) { skipped.push({ agentCode: a.agent_code, reason: 'ZERO_COMMISSION' }); continue; }
        const commission = await tx.agentCommission.create({
          data: {
            agent_id: a.id, branch_id: a.branch_id, plan_id: plan.id, period_start: toDbDate(start), period_end: toDbDate(end),
            total_collection: money(r.totalCollection), transaction_count: r.transactionCount, commission: money(r.commission),
            breakdown: r.byProduct.map((b) => ({ productCode: b.productCode, collection: money(b.collection), commission: b.commission.toFixed(4) })),
            rule: { ...(plan.rule as object), roundingMode: plan.rounding_mode, roundingUnit: plan.rounding_unit, planCode: plan.code } as Prisma.InputJsonValue,
            status: 'PENDING_APPROVAL', active_slot: 1, created_by: p.userId,
          },
        });
        await tx.agentCollection.updateMany({ where: { id: { in: rows.map((c) => c.id) } }, data: { commission_id: commission.id } });
        const payload: CommissionPayload = { commissionId: commission.id };
        const approval = await this.approvals.submit(tx, p, {
          actionCode: 'AGENT_COMMISSION', entityType: 'AGENT_COMMISSION', entityId: commission.id, branchId: a.branch_id, amount: money(r.commission),
          payload: payload as unknown as Record<string, unknown>,
          summary: {
            agentCode: a.agent_code, name: a.user.full_name, month: dto.month, plan: plan.code, totalCollection: money(r.totalCollection),
            transactionCount: r.transactionCount, commission: money(r.commission), amount: money(r.commission),
          },
        });
        await tx.agentCommission.update({ where: { id: commission.id }, data: { approval_id: approval.approvalId } });
        created.push({ id: commission.id, agentCode: a.agent_code, commission: money(r.commission), approval });
      }
    });
    await this.audit.record({ action: 'agents.commissionCompute', entityType: 'AGENT_COMMISSION', entityId: null, after: { month: dto.month, created, skipped } });
    return { month: dto.month, created, skipped };
  }

  private async lockCommission(tx: Tx, id: string) {
    await tx.$queryRaw`SELECT id FROM cssl_agent_commissions WHERE id = ${id}::uuid FOR UPDATE`;
    const c = await tx.agentCommission.findUnique({ where: { id }, include: { agent: true } });
    if (!c) throw notFound('commission');
    return c;
  }

  /** Accrual: commission expense against commission payable (sub-ledger AGENT_COM), on the approval date. */
  private async executeCommission(tx: Tx, req: ApprovalRequest, checkerId: string | null) {
    const { commissionId } = req.payload as unknown as CommissionPayload;
    const c = await this.lockCommission(tx, commissionId);
    if (c.status !== 'PENDING_APPROVAL') throw new AppError('APPROVAL_NOT_PENDING', HttpStatus.CONFLICT, { status: c.status });
    const today = await this.clock.today();
    const month = fromDbDate(c.period_start).slice(0, 7);
    const voucherId = await this.posting.post(tx, {
      eventCode: 'AGENT_COMMISSION', schemeKey: null, voucherType: 'JOURNAL', branchId: c.branch_id, valueDate: today,
      narration: `Agent commission ${month}, agent ${c.agent.agent_code}`,
      source: { type: 'AGENT_COMMISSION', id: c.id, purpose: 'ACCRUAL' },
      createdBy: req.maker_id, approvedBy: checkerId, approvalId: req.id,
      lines: [
        { component: 'COMMISSION_EXPENSE', drCr: 'DR', amount: dec(c.commission) },
        { component: 'COMMISSION_PAYABLE', drCr: 'CR', amount: dec(c.commission), subLedgerType: 'AGENT_COM', subLedgerId: c.agent_id },
      ],
    });
    await tx.agentCommission.update({ where: { id: c.id }, data: { status: 'APPROVED', accrual_voucher_id: voucherId, updated_by: checkerId ?? req.maker_id } });
    return { voucherId };
  }

  private async rejectCommission(tx: Tx, req: ApprovalRequest, checkerId: string) {
    const { commissionId } = req.payload as unknown as CommissionPayload;
    const c = await this.lockCommission(tx, commissionId);
    if (c.status !== 'PENDING_APPROVAL') throw new AppError('APPROVAL_NOT_PENDING', HttpStatus.CONFLICT, { status: c.status });
    await tx.agentCollection.updateMany({ where: { commission_id: c.id }, data: { commission_id: null } });
    await tx.agentCommission.update({ where: { id: c.id }, data: { status: 'REJECTED', active_slot: null, updated_by: checkerId } });
  }

  /** Pay an approved commission, optionally recovering part of the agent's cash shortage from it. */
  async payCommission(p: Principal, id: string, dto: CommissionPaymentInput) {
    const c0 = await this.prisma.agentCommission.findUnique({ where: { id } });
    if (!c0) throw notFound('commission');
    this.access.assert(p, 'agents.commission.manage', { branchId: c0.branch_id, amount: money(dec(c0.commission)) });
    const today = await this.clock.today();
    if (dto.paymentDate > today) throw new AppError('VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY, undefined, [{ field: 'paymentDate', code: 'validation:futureDate' }]);
    const recover = new Decimal(dto.recoverShortage);
    const row = await this.prisma.tx(async (tx) => {
      const c = await this.lockCommission(tx, id);
      if (c.status !== 'APPROVED') throw new AppError('AGENT_COMMISSION_NOT_PAYABLE', HttpStatus.CONFLICT, { status: c.status });
      const commission = dec(c.commission);
      if (recover.gt(0)) {
        await this.lockAgent(tx, c.agent_id);
        const outstanding = (await this.agents.shortageOutstanding(tx, [c.agent_id])).get(c.agent_id) ?? new Decimal(0);
        if (recover.gt(outstanding) || recover.gt(commission)) {
          throw new AppError('AGENT_RECOVERY_EXCEEDS_SHORTAGE', HttpStatus.UNPROCESSABLE_ENTITY, { max: money(Decimal.min(outstanding, commission)) });
        }
      }
      const paid = commission.minus(recover);
      const side = paid.gt(0) ? await this.posting.settlementAccount(tx, dto.payment.paymentMode, dto.payment.bankAccountId, dto.paymentDate, c.branch_id) : null;
      const month = fromDbDate(c.period_start).slice(0, 7);
      const ref = dto.payment.paymentRef ? ` (ref ${dto.payment.paymentRef})` : '';
      const voucherId = await this.posting.post(tx, {
        eventCode: 'AGENT_COMMISSION_PAYMENT', schemeKey: null, voucherType: paid.gt(0) ? 'PAYMENT' : 'JOURNAL', branchId: c.branch_id, valueDate: dto.paymentDate,
        narration: `Agent commission ${month} paid, agent ${c.agent.agent_code}${ref}`,
        source: { type: 'AGENT_COMMISSION', id: c.id, purpose: 'PAYMENT' },
        createdBy: p.userId,
        lines: [
          { component: 'COMMISSION_PAYABLE', drCr: 'DR', amount: commission, subLedgerType: 'AGENT_COM', subLedgerId: c.agent_id },
          ...(side ? [{ accountId: side, drCr: 'CR' as const, amount: paid }] : []),
          { component: 'AGENT_SHORTAGE', drCr: 'CR', amount: recover, subLedgerType: 'AGENT_SHT', subLedgerId: c.agent_id },
        ],
      });
      return tx.agentCommission.update({
        where: { id },
        data: {
          status: 'PAID', payment_voucher_id: voucherId, paid_date: toDbDate(dto.paymentDate), paid_amount: money(paid), shortage_recovered: money(recover),
          payment_mode: dto.payment.paymentMode, payment_ref: dto.payment.paymentRef ?? null, bank_account_id: dto.payment.bankAccountId ?? null,
          remarks: dto.remarks ?? c.remarks, updated_by: p.userId,
        },
      });
    });
    await this.audit.record({ action: 'agents.commissionPay', entityType: 'AGENT_COMMISSION', entityId: id, before: c0, after: row });
    return row;
  }

  async commissions(p: Principal, q: CommissionListQuery) {
    const where = {
      AND: [
        await this.scope(p),
        {
          ...(q.month ? { period_start: toDbDate(monthRange(q.month).start) } : {}),
          ...(q.agentId ? { agent_id: q.agentId } : {}),
          ...(q.branchId ? { branch_id: q.branchId } : {}),
          ...(q.status ? { status: q.status } : {}),
        },
      ],
    } as Prisma.AgentCommissionWhereInput;
    const rows = await this.prisma.agentCommission.findMany({
      where, orderBy: [{ period_start: 'desc' }, { created_at: 'desc' }], take: 500,
      include: {
        agent: { select: { id: true, agent_code: true, user: { select: { full_name: true, full_name_gu: true } } } },
        plan: { select: { code: true, name: true, name_gu: true } },
      },
    });
    const shortage = await this.agents.shortageOutstanding(this.prisma, [...new Set(rows.map((r) => r.agent_id))]);
    return rows.map((r) => ({ ...r, shortage_outstanding: money(shortage.get(r.agent_id) ?? new Decimal(0)) }));
  }

  // ── Reports ───────────────────────────────────────────────────────────────
  /** Agent clearing position per agent, with the ledger reconciliation (mismatch rows must be empty). */
  async clearingReport(p: Principal, branchId?: string | null) {
    const agents = await this.prisma.agent.findMany({
      where: { ...this.access.branchFilter(p, 'agents.view'), ...(branchId ? { branch_id: branchId } : {}) },
      include: { user: { select: { full_name: true, full_name_gu: true } } },
      orderBy: { agent_code: 'asc' },
    });
    const ids = agents.map((a) => a.id);
    const [held, shortage, pending, payable, clearing, commission] = await Promise.all([
      this.agents.cashHeld(this.prisma, ids),
      this.agents.shortageOutstanding(this.prisma, ids),
      this.prisma.agentSettlement.groupBy({ by: ['agent_id'], where: { agent_id: { in: ids }, status: 'PENDING_APPROVAL' }, _sum: { expected_amount: true } }),
      this.prisma.agentCommission.groupBy({ by: ['agent_id'], where: { agent_id: { in: ids }, status: 'APPROVED' }, _sum: { commission: true } }),
      this.prisma.$queryRaw<{ agent_id: string; agent_code: string; unsettled_collections: string; ledger_clearing: string }[]>`
        SELECT agent_id, agent_code, unsettled_collections::text, ledger_clearing::text FROM cssl_vw_agent_clearing_mismatches WHERE agent_id = ANY(${ids}::uuid[])`,
      this.prisma.$queryRaw<{ agent_id: string; agent_code: string; summary_payable: string; ledger_payable: string }[]>`
        SELECT agent_id, agent_code, summary_payable::text, ledger_payable::text FROM cssl_vw_agent_commission_mismatches WHERE agent_id = ANY(${ids}::uuid[])`,
    ]);
    const pend = new Map(pending.map((g) => [g.agent_id, dec(g._sum.expected_amount)]));
    const pay = new Map(payable.map((g) => [g.agent_id, dec(g._sum.commission)]));
    const zero = new Decimal(0);
    const rows = agents.map((a) => {
      const h = held.get(a.id) ?? zero;
      const inSettlement = pend.get(a.id) ?? zero;
      return {
        agentId: a.id, agentCode: a.agent_code, name: a.user.full_name, nameGu: a.user.full_name_gu, status: a.status, branchId: a.branch_id,
        cashHeld: money(h), inPendingSettlement: money(inSettlement), toSettle: money(h.minus(inSettlement)),
        shortageOutstanding: money(shortage.get(a.id) ?? zero), commissionPayable: money(pay.get(a.id) ?? zero),
      };
    });
    const sum = (k: 'cashHeld' | 'inPendingSettlement' | 'toSettle' | 'shortageOutstanding' | 'commissionPayable') => money(rows.reduce((s, r) => s.plus(r[k]), zero));
    return {
      rows,
      totals: { cashHeld: sum('cashHeld'), inPendingSettlement: sum('inPendingSettlement'), toSettle: sum('toSettle'), shortageOutstanding: sum('shortageOutstanding'), commissionPayable: sum('commissionPayable') },
      mismatches: { clearing, commission },
    };
  }

  /** Collections per agent and payment mode for a date range (default today). */
  async collectionSummary(p: Principal, q: CollectionSummaryQuery) {
    const today = await this.clock.today();
    const from = q.from ?? today;
    const to = q.to ?? today;
    const groups = await this.prisma.agentCollection.groupBy({
      by: ['agent_id', 'payment_mode', 'status'],
      where: {
        ...this.access.branchFilter(p, 'agents.view'), ...(q.branchId ? { branch_id: q.branchId } : {}),
        value_date: { gte: toDbDate(from), lte: toDbDate(to) },
      },
      _sum: { amount: true, late_fee: true },
      _count: true,
    });
    const agents = await this.prisma.agent.findMany({
      where: { id: { in: [...new Set(groups.map((g) => g.agent_id))] } },
      select: { id: true, agent_code: true, user: { select: { full_name: true, full_name_gu: true } } },
    });
    const zero = new Decimal(0);
    const rows = agents
      .sort((a, b) => a.agent_code.localeCompare(b.agent_code))
      .map((a) => {
        const mine = groups.filter((g) => g.agent_id === a.id);
        const pick = (pred: (g: (typeof mine)[number]) => boolean) => {
          const sel = mine.filter(pred);
          return { count: sel.reduce((s, g) => s + g._count, 0), amount: money(sel.reduce((s, g) => s.plus(dec(g._sum.amount)).plus(dec(g._sum.late_fee)), zero)) };
        };
        return {
          agentId: a.id, agentCode: a.agent_code, name: a.user.full_name, nameGu: a.user.full_name_gu,
          cash: pick((g) => g.status === 'POSTED' && g.payment_mode === 'CASH'),
          digital: pick((g) => g.status === 'POSTED' && g.payment_mode !== 'CASH'),
          pending: pick((g) => g.status === 'PENDING_VERIFICATION'),
          rejected: pick((g) => g.status === 'REJECTED'),
        };
      });
    const sum = (k: 'cash' | 'digital' | 'pending' | 'rejected') => ({
      count: rows.reduce((s, r) => s + r[k].count, 0), amount: money(rows.reduce((s, r) => s.plus(r[k].amount), zero)),
    });
    return { from, to, rows, totals: { cash: sum('cash'), digital: sum('digital'), pending: sum('pending'), rejected: sum('rejected') } };
  }
}
