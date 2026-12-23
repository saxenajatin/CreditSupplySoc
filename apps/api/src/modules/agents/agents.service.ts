import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma, type Agent, type AgentAccountType } from '@prisma/client';
import Decimal from 'decimal.js';
import { endOfMonth } from '@cssl/financial-engine';
import type {
  AgentAllocationInput,
  AgentAreaInput,
  AgentAttendanceInput,
  AgentInput,
  AgentListQuery,
  AgentTargetInput,
  AllocationEndInput,
  CommissionPlanInput,
  MonthQuery,
} from '@cssl/shared-validation';
import { fromDbDate, toDbDate } from '@cssl/database';
import { PrismaService, Tx } from '../../prisma/prisma.service';
import { AppError, notFound } from '../../common/errors';
import { Principal } from '../rbac/principal';
import { AccessService } from '../rbac/access.service';
import { AuditService } from '../audit/audit.service';
import { SettingsService } from '../settings/settings.service';
import { SocietyClock } from '../society/society-clock.service';
import { AgentAllocationService } from './agent-allocation.service';
import { nextUncoveredInstallment } from '../loans/next-due';

type Db = Tx | PrismaService;
const money = (v: { toFixed(n: number): string }) => v.toFixed(2);
const dec = (v: Prisma.Decimal | Decimal | string | null | undefined) => new Decimal(v === null || v === undefined ? 0 : v.toString());
export const monthRange = (month: string) => {
  const start = `${month}-01`;
  return { start, end: endOfMonth(start) };
};

/** Summary of an account for allocation lists and collection screens. */
export interface AccountInfo {
  accountNo: string | null;
  status: string;
  memberId: string;
  memberNo: string | null;
  memberName: string;
  memberNameGu: string | null;
  product: string;
  productGu: string | null;
  /** RD installment or loan EMI; null for savings. */
  installmentAmount: string | null;
}

/** Amount due on an RD or loan account today (overdue installments) and the next installment after today. */
export interface AccountDue {
  dueAmount: string;
  dueCount: number;
  nextDueDate: string | null;
  nextDueAmount: string | null;
}

/**
 * Agent master and the field-force administration around it (rules Phase 9 admin): areas, commission plans,
 * account allocation, monthly targets and attendance. Collections, settlement and commission are in
 * CollectionsService.
 */
@Injectable()
export class AgentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly clock: SocietyClock,
    private readonly allocations: AgentAllocationService,
  ) {}

  async features() {
    return (await this.settings.find('agent.features', await this.clock.today())) ?? { digitalCollectionsEnabled: false };
  }

  // ── Shared lookups ────────────────────────────────────────────────────────
  async load(db: Db, id: string) {
    const a = await db.agent.findUnique({ where: { id } });
    if (!a) throw notFound('agent');
    return a;
  }

  /** The agent record of the signed-in user, if any. */
  forUser(db: Db, userId: string) {
    return db.agent.findUnique({ where: { user_id: userId } });
  }

  async ownAgent(p: Principal) {
    const a = await this.forUser(this.prisma, p.userId);
    if (!a) throw new AppError('AGENT_NOT_FOUND', HttpStatus.NOT_FOUND);
    return a;
  }

  /** Agents may always see their own record; others need agents.view in the agent's branch. */
  assertCanView(p: Principal, agent: Agent) {
    if (agent.user_id === p.userId) return;
    this.access.assert(p, 'agents.view', { branchId: agent.branch_id });
  }

  /** Cash each agent holds: posted cash collections not yet cleared by a settled settlement. */
  async cashHeld(db: Db, agentIds: string[]): Promise<Map<string, Decimal>> {
    if (!agentIds.length) return new Map();
    const rows = await db.$queryRaw<{ agent_id: string; held: string }[]>`
      SELECT c.agent_id, SUM(c.amount + c.late_fee)::text AS held
        FROM cssl_agent_collections c
        LEFT JOIN cssl_agent_settlements s ON s.id = c.settlement_id
       WHERE c.agent_id = ANY(${agentIds}::uuid[]) AND c.status = 'POSTED' AND c.payment_mode = 'CASH'
         AND (s.id IS NULL OR s.status <> 'SETTLED')
       GROUP BY c.agent_id`;
    return new Map(rows.map((r) => [r.agent_id, new Decimal(r.held)]));
  }

  /** Outstanding cash shortage per agent (ledger, sub-ledger AGENT_SHT; an asset, debit - credit). */
  async shortageOutstanding(db: Db, agentIds: string[]): Promise<Map<string, Decimal>> {
    if (!agentIds.length) return new Map();
    const rows = await db.$queryRaw<{ id: string; bal: string }[]>`
      SELECT sub_ledger_id AS id, SUM(debit - credit)::text AS bal FROM cssl_ledger_entries
       WHERE sub_ledger_type = 'AGENT_SHT' AND sub_ledger_id = ANY(${agentIds}::uuid[]) GROUP BY sub_ledger_id`;
    return new Map(rows.map((r) => [r.id, new Decimal(r.bal)]));
  }

  async accountsInfo(db: Db, items: { type: AgentAccountType; id: string }[]): Promise<Map<string, AccountInfo>> {
    const ids = (t: AgentAccountType) => items.filter((i) => i.type === t).map((i) => i.id);
    const member = { select: { id: true, member_no: true, full_name: true, full_name_gu: true } } as const;
    const out = new Map<string, AccountInfo>();
    const put = (id: string, a: { account_no: string | null; status: string; member: { id: string; member_no: string | null; full_name: string; full_name_gu: string | null } }, product: { code: string; name: string; name_gu: string | null }, inst: { toFixed(n: number): string } | null) =>
      out.set(id, {
        accountNo: a.account_no, status: a.status, memberId: a.member.id, memberNo: a.member.member_no, memberName: a.member.full_name,
        memberNameGu: a.member.full_name_gu, product: `${product.code} · ${product.name}`, productGu: product.name_gu, installmentAmount: inst ? money(inst) : null,
      });
    const scheme = { select: { code: true, name: true, name_gu: true } } as const;
    if (ids('RD').length) {
      for (const a of await db.rdAccount.findMany({ where: { id: { in: ids('RD') } }, include: { member, scheme } })) put(a.id, a, a.scheme, a.installment_amount);
    }
    if (ids('LOAN').length) {
      for (const a of await db.loanAccount.findMany({ where: { id: { in: ids('LOAN') } }, include: { member, product: scheme } })) put(a.id, a, a.product, a.installment_amount);
    }
    if (ids('SAVINGS').length) {
      for (const a of await db.savingsAccount.findMany({ where: { id: { in: ids('SAVINGS') } }, include: { member, scheme } })) put(a.id, a, a.scheme, null);
    }
    return out;
  }

  // ── Areas ─────────────────────────────────────────────────────────────────
  async areas(p: Principal, branchId?: string | null) {
    const rows = await this.prisma.agentArea.findMany({
      where: { ...this.access.branchWhere(p, 'agents.view', branchId) },
      orderBy: [{ branch_id: 'asc' }, { code: 'asc' }],
      include: { _count: { select: { agents: true } } },
    });
    return rows.map(({ _count, ...r }) => ({ ...r, agent_count: _count.agents }));
  }

  async createArea(p: Principal, dto: AgentAreaInput) {
    this.access.assert(p, 'agents.manage', { branchId: dto.branchId });
    if (await this.prisma.agentArea.findUnique({ where: { branch_id_code: { branch_id: dto.branchId, code: dto.code } } })) {
      throw new AppError('AGENT_AREA_CODE_EXISTS', HttpStatus.CONFLICT);
    }
    const row = await this.prisma.agentArea.create({
      data: {
        branch_id: dto.branchId, code: dto.code, name: dto.name, name_gu: dto.nameGu ?? null, description: dto.description ?? null,
        status: dto.status, created_by: p.userId, updated_by: p.userId,
      },
    });
    await this.audit.record({ action: 'agents.areaCreate', entityType: 'AGENT_AREA', entityId: row.id, after: row });
    return row;
  }

  async updateArea(p: Principal, id: string, dto: AgentAreaInput) {
    const before = await this.prisma.agentArea.findUnique({ where: { id } });
    if (!before) throw notFound('area');
    this.access.assert(p, 'agents.manage', { branchId: before.branch_id });
    if (dto.branchId !== before.branch_id || dto.code !== before.code) {
      throw new AppError('IMMUTABLE_RECORD', HttpStatus.CONFLICT, { reason: 'AREA_CODE_FIXED' });
    }
    const row = await this.prisma.agentArea.update({
      where: { id },
      data: { name: dto.name, name_gu: dto.nameGu ?? null, description: dto.description ?? null, status: dto.status, updated_by: p.userId },
    });
    await this.audit.record({ action: 'agents.areaUpdate', entityType: 'AGENT_AREA', entityId: id, before, after: row });
    return row;
  }

  // ── Commission plans ──────────────────────────────────────────────────────
  async plans() {
    const rows = await this.prisma.commissionPlan.findMany({ orderBy: { code: 'asc' }, include: { _count: { select: { agents: true } } } });
    return rows.map(({ _count, ...r }) => ({ ...r, agent_count: _count.agents }));
  }

  async createPlan(p: Principal, dto: CommissionPlanInput) {
    if (await this.prisma.commissionPlan.findUnique({ where: { code: dto.code } })) throw new AppError('AGENT_PLAN_CODE_EXISTS', HttpStatus.CONFLICT);
    const row = await this.prisma.commissionPlan.create({
      data: {
        code: dto.code, name: dto.name, name_gu: dto.nameGu ?? null, rule: dto.rule as Prisma.InputJsonValue, rounding_mode: dto.roundingMode,
        rounding_unit: dto.roundingUnit, status: dto.status, created_by: p.userId, updated_by: p.userId,
      },
    });
    await this.audit.record({ action: 'agents.planCreate', entityType: 'COMMISSION_PLAN', entityId: row.id, after: row });
    return row;
  }

  /** Plan edits apply to commissions computed afterwards; each commission keeps a snapshot of its rule (rules §7). */
  async updatePlan(p: Principal, id: string, dto: CommissionPlanInput) {
    const before = await this.prisma.commissionPlan.findUnique({ where: { id } });
    if (!before) throw notFound('plan');
    if (dto.code !== before.code) throw new AppError('IMMUTABLE_RECORD', HttpStatus.CONFLICT, { reason: 'PLAN_CODE_FIXED' });
    const row = await this.prisma.commissionPlan.update({
      where: { id },
      data: {
        name: dto.name, name_gu: dto.nameGu ?? null, rule: dto.rule as Prisma.InputJsonValue, rounding_mode: dto.roundingMode,
        rounding_unit: dto.roundingUnit, status: dto.status, updated_by: p.userId,
      },
    });
    await this.audit.record({ action: 'agents.planUpdate', entityType: 'COMMISSION_PLAN', entityId: id, before, after: row });
    return row;
  }

  // ── Agents ────────────────────────────────────────────────────────────────
  private agentInclude = {
    user: { select: { id: true, username: true, full_name: true, full_name_gu: true, mobile: true, status: true } },
    area: { select: { id: true, code: true, name: true, name_gu: true } },
    plan: { select: { id: true, code: true, name: true, name_gu: true } },
    branch: { select: { id: true, code: true, name: true, name_gu: true } },
  } as const;

  async list(p: Principal, q: AgentListQuery) {
    const where: Prisma.AgentWhereInput = {
      ...this.access.branchWhere(p, 'agents.view', q.branchId),
      ...(q.areaId ? { area_id: q.areaId } : {}),
      ...(q.status ? { status: q.status as 'ACTIVE' | 'INACTIVE' } : {}),
      ...(q.q
        ? { OR: [{ agent_code: { contains: q.q, mode: 'insensitive' } }, { user: { full_name: { contains: q.q, mode: 'insensitive' } } }, { user: { username: { contains: q.q, mode: 'insensitive' } } }] }
        : {}),
    };
    const rows = await this.prisma.agent.findMany({
      where, orderBy: { agent_code: 'asc' },
      include: { ...this.agentInclude, _count: { select: { allocations: { where: { active_slot: 1 } } } } },
    });
    const held = await this.cashHeld(this.prisma, rows.map((r) => r.id));
    return rows.map(({ _count, ...r }) => ({ ...r, allocated_accounts: _count.allocations, cash_held: money(held.get(r.id) ?? new Decimal(0)) }));
  }

  async get(p: Principal, id: string) {
    const a = await this.prisma.agent.findUnique({ where: { id }, include: this.agentInclude });
    if (!a) throw notFound('agent');
    this.assertCanView(p, a);
    const [held, shortage, pending, allocated] = await Promise.all([
      this.cashHeld(this.prisma, [id]),
      this.shortageOutstanding(this.prisma, [id]),
      this.prisma.agentSettlement.findFirst({ where: { agent_id: id, status: 'PENDING_APPROVAL' }, select: { id: true, settlement_no: true, expected_amount: true } }),
      this.prisma.agentAllocation.count({ where: { agent_id: id, active_slot: 1 } }),
    ]);
    const pendingDigital = await this.prisma.agentCollection.count({ where: { agent_id: id, status: 'PENDING_VERIFICATION' } });
    return {
      ...a,
      allocated_accounts: allocated,
      cash_held: money(held.get(id) ?? new Decimal(0)),
      shortage_outstanding: money(shortage.get(id) ?? new Decimal(0)),
      pending_settlement: pending,
      pending_digital: pendingDigital,
    };
  }

  /** Staff users with the field agent role (any branch or this one) that have no agent record yet. */
  eligibleUsers(p: Principal, branchId: string) {
    this.access.assert(p, 'agents.manage', { branchId });
    return this.prisma.user.findMany({
      where: {
        status: 'ACTIVE', user_type: 'STAFF', agent: null,
        roles: { some: { role: { code: 'FIELD_AGENT' }, OR: [{ branch_id: null }, { branch_id: branchId }] } },
      },
      select: { id: true, username: true, full_name: true, full_name_gu: true, mobile: true },
      orderBy: { full_name: 'asc' },
    });
  }

  private async assertRefs(db: Db, dto: AgentInput) {
    const branch = await db.branch.findUnique({ where: { id: dto.branchId } });
    if (!branch || branch.status !== 'ACTIVE') throw new AppError('VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY, undefined, [{ field: 'branchId', code: 'validation:invalidOption' }]);
    if (dto.areaId) {
      const area = await db.agentArea.findUnique({ where: { id: dto.areaId } });
      if (!area || area.branch_id !== dto.branchId || area.status !== 'ACTIVE') {
        throw new AppError('VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY, undefined, [{ field: 'areaId', code: 'validation:invalidOption' }]);
      }
    }
    if (dto.commissionPlanId) {
      const plan = await db.commissionPlan.findUnique({ where: { id: dto.commissionPlanId } });
      if (!plan || plan.status !== 'ACTIVE') {
        throw new AppError('VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY, undefined, [{ field: 'commissionPlanId', code: 'validation:invalidOption' }]);
      }
    }
  }

  async create(p: Principal, dto: AgentInput) {
    this.access.assert(p, 'agents.manage', { branchId: dto.branchId });
    const today = await this.clock.today();
    if (dto.joiningDate > today) throw new AppError('VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY, undefined, [{ field: 'joiningDate', code: 'validation:futureDate' }]);
    await this.assertRefs(this.prisma, dto);
    const user = await this.prisma.user.findFirst({
      where: {
        id: dto.userId, status: 'ACTIVE', user_type: 'STAFF',
        roles: { some: { role: { code: 'FIELD_AGENT' }, OR: [{ branch_id: null }, { branch_id: dto.branchId }] } },
      },
      include: { agent: true },
    });
    if (!user) throw new AppError('AGENT_USER_INVALID', HttpStatus.UNPROCESSABLE_ENTITY, { reason: 'NOT_FIELD_AGENT' });
    if (user.agent) throw new AppError('AGENT_USER_INVALID', HttpStatus.CONFLICT, { reason: 'ALREADY_AGENT' });
    const result = await this.prisma.tx(async (tx) => {
      const code = (await tx.$queryRaw<{ n: string }[]>`SELECT cssl_fn_next_number('AGENT_CODE', ${dto.branchId}::uuid, ${today}::date) AS n`)[0].n;
      const agent = await tx.agent.create({
        data: {
          user_id: dto.userId, branch_id: dto.branchId, area_id: dto.areaId ?? null, agent_code: code, commission_plan_id: dto.commissionPlanId ?? null,
          cash_limit: dto.cashLimit ?? null, joining_date: toDbDate(dto.joiningDate), status: dto.status, remarks: dto.remarks ?? null,
          created_by: p.userId, updated_by: p.userId,
        },
      });
      const imported = await this.allocations.importRdAssignments(tx, agent, today, p.userId);
      return { agent, imported };
    });
    await this.audit.record({ action: 'agents.create', entityType: 'AGENT', entityId: result.agent.id, after: result.agent });
    return { ...result.agent, imported_allocations: result.imported };
  }

  async update(p: Principal, id: string, dto: AgentInput) {
    const before = await this.load(this.prisma, id);
    this.access.assert(p, 'agents.manage', { branchId: before.branch_id });
    if (dto.userId !== before.user_id) throw new AppError('IMMUTABLE_RECORD', HttpStatus.CONFLICT, { reason: 'AGENT_USER_FIXED' });
    await this.assertRefs(this.prisma, dto);
    if (dto.branchId !== before.branch_id) {
      this.access.assert(p, 'agents.manage', { branchId: dto.branchId });
      // Accounts, cash and settlements belong to the old branch: they must be cleared first.
      const [allocated, held, pending] = await Promise.all([
        this.prisma.agentAllocation.count({ where: { agent_id: id, active_slot: 1 } }),
        this.cashHeld(this.prisma, [id]),
        this.prisma.agentCollection.count({ where: { agent_id: id, status: 'PENDING_VERIFICATION' } }),
      ]);
      if (allocated || (held.get(id)?.gt(0) ?? false) || pending) {
        throw new AppError('AGENT_ALLOCATION_INVALID', HttpStatus.CONFLICT, { reason: 'BRANCH_CHANGE_BLOCKED' });
      }
    }
    const row = await this.prisma.agent.update({
      where: { id },
      data: {
        branch_id: dto.branchId, area_id: dto.areaId ?? null, commission_plan_id: dto.commissionPlanId ?? null, cash_limit: dto.cashLimit ?? null,
        joining_date: toDbDate(dto.joiningDate), status: dto.status, remarks: dto.remarks ?? null, updated_by: p.userId,
      },
    });
    await this.audit.record({ action: 'agents.update', entityType: 'AGENT', entityId: id, before, after: row });
    return row;
  }

  // ── Allocations ───────────────────────────────────────────────────────────
  async allocationList(p: Principal, agentId: string, all: boolean) {
    const agent = await this.load(this.prisma, agentId);
    this.assertCanView(p, agent);
    const rows = await this.prisma.agentAllocation.findMany({
      where: { agent_id: agentId, ...(all ? {} : { active_slot: 1 }) },
      orderBy: [{ active_slot: { sort: 'asc', nulls: 'last' } }, { from_date: 'desc' }],
    });
    const info = await this.accountsInfo(this.prisma, rows.map((r) => ({ type: r.account_type, id: r.account_id })));
    return rows.map((r) => ({ ...r, account: info.get(r.account_id) ?? null }));
  }

  /** Open accounts of the agent's branch matching the search, with their current agent. */
  async allocatable(p: Principal, agentId: string, type: AgentAccountType, q?: string | null) {
    const agent = await this.load(this.prisma, agentId);
    this.access.assert(p, 'agents.manage', { branchId: agent.branch_id });
    const search = q?.trim();
    const memberMatch = search
      ? { OR: [{ account_no: { contains: search, mode: 'insensitive' as const } }, { member: { member_no: { contains: search, mode: 'insensitive' as const } } }, { member: { full_name: { contains: search, mode: 'insensitive' as const } } }] }
      : {};
    const base = { branch_id: agent.branch_id, account_no: { not: null }, ...memberMatch };
    const select = { id: true } as const;
    const ids =
      type === 'RD' ? await this.prisma.rdAccount.findMany({ where: { ...base, status: { in: ['ACTIVE', 'MATURED'] } }, select, take: 25, orderBy: { account_no: 'asc' } })
        : type === 'LOAN' ? await this.prisma.loanAccount.findMany({ where: { ...base, status: 'ACTIVE' }, select, take: 25, orderBy: { account_no: 'asc' } })
          : await this.prisma.savingsAccount.findMany({ where: { ...base, status: { in: ['ACTIVE', 'FROZEN'] } }, select, take: 25, orderBy: { account_no: 'asc' } });
    const info = await this.accountsInfo(this.prisma, ids.map((r) => ({ type, id: r.id })));
    const current = await this.prisma.agentAllocation.findMany({
      where: { account_type: type, account_id: { in: ids.map((r) => r.id) }, active_slot: 1 },
      include: { agent: { select: { id: true, agent_code: true, user: { select: { full_name: true } } } } },
    });
    const byAccount = new Map(current.map((c) => [c.account_id, c.agent]));
    return ids.map((r) => ({ id: r.id, accountType: type, ...info.get(r.id)!, currentAgent: byAccount.get(r.id) ?? null }));
  }

  async allocate(p: Principal, agentId: string, dto: AgentAllocationInput) {
    const agent = await this.load(this.prisma, agentId);
    this.access.assert(p, 'agents.manage', { branchId: agent.branch_id });
    const today = await this.clock.today();
    const fromDate = dto.fromDate ?? today;
    if (fromDate > today) throw new AppError('VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY, undefined, [{ field: 'fromDate', code: 'validation:futureDate' }]);
    const row = await this.prisma.tx(async (tx) => {
      const acc = await this.allocations.account(tx, dto.accountType, dto.accountId);
      if (!acc) throw notFound('account');
      return this.allocations.allocate(tx, agent, acc, fromDate, dto.reason ?? null, p.userId);
    });
    await this.audit.record({ action: 'agents.allocate', entityType: 'AGENT', entityId: agentId, after: row });
    return row;
  }

  async endAllocation(p: Principal, allocationId: string, dto: AllocationEndInput) {
    const allocation = await this.prisma.agentAllocation.findUnique({ where: { id: allocationId } });
    if (!allocation) throw notFound('allocation');
    this.access.assert(p, 'agents.manage', { branchId: allocation.branch_id });
    const today = await this.clock.today();
    const toDate = dto.toDate ?? today;
    if (toDate > today) throw new AppError('VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY, undefined, [{ field: 'toDate', code: 'validation:futureDate' }]);
    const row = await this.prisma.tx((tx) => this.allocations.end(tx, allocation, toDate, dto.reason ?? null, p.userId));
    await this.audit.record({ action: 'agents.allocationEnd', entityType: 'AGENT', entityId: allocation.agent_id, before: allocation, after: row });
    return row;
  }

  // ── Targets ───────────────────────────────────────────────────────────────
  async targets(p: Principal, agentId: string) {
    const agent = await this.load(this.prisma, agentId);
    this.assertCanView(p, agent);
    return this.prisma.agentTarget.findMany({ where: { agent_id: agentId }, orderBy: { period_start: 'desc' } });
  }

  async setTarget(p: Principal, agentId: string, dto: AgentTargetInput) {
    const agent = await this.load(this.prisma, agentId);
    this.access.assert(p, 'agents.manage', { branchId: agent.branch_id });
    const { start, end } = monthRange(dto.month);
    const row = await this.prisma.agentTarget.upsert({
      where: { agent_id_period_start: { agent_id: agentId, period_start: toDbDate(start) } },
      create: {
        agent_id: agentId, period_start: toDbDate(start), period_end: toDbDate(end), collection_target: dto.collectionTarget,
        account_target: dto.accountTarget, remarks: dto.remarks ?? null, created_by: p.userId, updated_by: p.userId,
      },
      update: { collection_target: dto.collectionTarget, account_target: dto.accountTarget, remarks: dto.remarks ?? null, updated_by: p.userId },
    });
    await this.audit.record({ action: 'agents.target', entityType: 'AGENT', entityId: agentId, after: row });
    return row;
  }

  /** Target vs achievement per agent for a month: posted collections dated in the month (amount, late fee excluded). */
  async targetReport(p: Principal, q: MonthQuery) {
    const month = q.month ?? (await this.clock.today()).slice(0, 7);
    const { start, end } = monthRange(month);
    const agents = await this.prisma.agent.findMany({
      where: { ...this.access.branchWhere(p, 'agents.view', q.branchId), ...(q.agentId ? { id: q.agentId } : {}) },
      include: { user: { select: { full_name: true, full_name_gu: true } }, targets: { where: { period_start: toDbDate(start) } } },
      orderBy: { agent_code: 'asc' },
    });
    const ids = agents.map((a) => a.id);
    const achieved = ids.length
      ? await this.prisma.$queryRaw<{ agent_id: string; amount: string; accounts: bigint; count: bigint }[]>`
          SELECT agent_id, SUM(amount)::text AS amount, COUNT(DISTINCT account_id) AS accounts, COUNT(*) AS count
            FROM cssl_agent_collections
           WHERE agent_id = ANY(${ids}::uuid[]) AND status = 'POSTED' AND value_date BETWEEN ${start}::date AND ${end}::date
           GROUP BY agent_id`
      : [];
    const byAgent = new Map(achieved.map((r) => [r.agent_id, r]));
    return {
      month, from: start, to: end,
      rows: agents.map((a) => {
        const t = a.targets[0];
        const got = byAgent.get(a.id);
        const amount = new Decimal(got?.amount ?? 0);
        const target = t ? dec(t.collection_target) : null;
        return {
          agentId: a.id, agentCode: a.agent_code, name: a.user.full_name, nameGu: a.user.full_name_gu, status: a.status,
          collectionTarget: target ? money(target) : null, collected: money(amount), collections: Number(got?.count ?? 0),
          accountTarget: t?.account_target ?? null, accountsCollected: Number(got?.accounts ?? 0),
          achievementPercent: target && target.gt(0) ? amount.div(target).mul(100).toDecimalPlaces(2).toFixed(2) : null,
        };
      }),
    };
  }

  // ── Attendance ────────────────────────────────────────────────────────────
  /** Every agent in scope for a date, with the recorded status (or none). */
  async attendanceRegister(p: Principal, date: string | null | undefined, branchId: string | null | undefined) {
    const day = date ?? (await this.clock.today());
    const agents = await this.prisma.agent.findMany({
      where: { ...this.access.branchWhere(p, 'agents.view', branchId), status: 'ACTIVE' },
      include: { user: { select: { full_name: true, full_name_gu: true } }, attendance: { where: { attendance_date: toDbDate(day) } } },
      orderBy: { agent_code: 'asc' },
    });
    return {
      date: day,
      rows: agents.map((a) => ({ agentId: a.id, agentCode: a.agent_code, branchId: a.branch_id, name: a.user.full_name, nameGu: a.user.full_name_gu, attendance: a.attendance[0] ?? null })),
    };
  }

  async agentAttendance(p: Principal, agentId: string, month?: string) {
    const agent = await this.load(this.prisma, agentId);
    this.assertCanView(p, agent);
    const { start, end } = monthRange(month ?? (await this.clock.today()).slice(0, 7));
    const rows = await this.prisma.agentAttendance.findMany({
      where: { agent_id: agentId, attendance_date: { gte: toDbDate(start), lte: toDbDate(end) } },
      orderBy: { attendance_date: 'asc' },
    });
    const summary = Object.fromEntries(['PRESENT', 'ABSENT', 'HALF_DAY', 'LEAVE'].map((s) => [s, rows.filter((r) => r.status === s).length]));
    return { from: start, to: end, rows, summary };
  }

  async markAttendance(p: Principal, agentId: string, dto: AgentAttendanceInput) {
    const agent = await this.load(this.prisma, agentId);
    this.access.assert(p, 'agents.attendance.manage', { branchId: agent.branch_id });
    const today = await this.clock.today();
    if (dto.date > today) throw new AppError('VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY, undefined, [{ field: 'date', code: 'validation:futureDate' }]);
    if (dto.date < fromDbDate(agent.joining_date)) throw new AppError('VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY, undefined, [{ field: 'date', code: 'validation:beforeJoining' }]);
    const row = await this.prisma.agentAttendance.upsert({
      where: { agent_id_attendance_date: { agent_id: agentId, attendance_date: toDbDate(dto.date) } },
      create: { agent_id: agentId, attendance_date: toDbDate(dto.date), status: dto.status, remarks: dto.remarks ?? null, recorded_by: p.userId },
      update: { status: dto.status, remarks: dto.remarks ?? null, recorded_by: p.userId },
    });
    await this.audit.record({ action: 'agents.attendance', entityType: 'AGENT', entityId: agentId, after: row });
    return row;
  }

  /** The agent marks the start or end of the working day (mobile app). Check-in records PRESENT. */
  async checkIn(p: Principal, kind: 'IN' | 'OUT') {
    const agent = await this.ownAgent(p);
    if (agent.status !== 'ACTIVE') throw new AppError('AGENT_INACTIVE', HttpStatus.CONFLICT);
    const today = await this.clock.today();
    const key = { agent_id_attendance_date: { agent_id: agent.id, attendance_date: toDbDate(today) } };
    const existing = await this.prisma.agentAttendance.findUnique({ where: key });
    const now = new Date();
    if (kind === 'IN') {
      if (existing?.check_in_at) return existing;
      return this.prisma.agentAttendance.upsert({
        where: key,
        create: { agent_id: agent.id, attendance_date: toDbDate(today), status: 'PRESENT', check_in_at: now, recorded_by: p.userId },
        update: { status: 'PRESENT', check_in_at: now, recorded_by: p.userId },
      });
    }
    if (!existing?.check_in_at) throw new AppError('VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY, undefined, [{ field: 'checkIn', code: 'validation:checkInFirst' }]);
    return this.prisma.agentAttendance.update({ where: key, data: { check_out_at: now, recorded_by: p.userId } });
  }

  // ── The signed-in agent ───────────────────────────────────────────────────
  async me(p: Principal) {
    const agent = await this.ownAgent(p);
    const today = await this.clock.today();
    const [full, todays, attendance] = await Promise.all([
      this.get(p, agent.id),
      this.prisma.agentCollection.groupBy({
        by: ['status', 'payment_mode'], where: { agent_id: agent.id, value_date: toDbDate(today) }, _sum: { amount: true, late_fee: true }, _count: true,
      }),
      this.prisma.agentAttendance.findUnique({ where: { agent_id_attendance_date: { agent_id: agent.id, attendance_date: toDbDate(today) } } }),
    ]);
    return {
      ...full,
      today,
      attendance,
      todays_collections: todays.map((g) => ({
        status: g.status, paymentMode: g.payment_mode, count: g._count, amount: money(dec(g._sum.amount).plus(dec(g._sum.late_fee))),
      })),
    };
  }

  /**
   * Accounts allocated to the signed-in agent, with what is due as of today (business date):
   * RD = unpaid installment amounts due on or before today; LOAN = unsettled installments of the current
   * schedule revision due on or before today (penal interest and charges are added by the server at collection).
   * Computed from the schedules by date, so it does not depend on the status jobs having run.
   */
  async myAccounts(p: Principal) {
    const agent = await this.ownAgent(p);
    const rows = await this.allocationList(p, agent.id, false);
    const today = await this.clock.today();
    const due = await this.accountDues(this.prisma, rows.map((r) => ({ type: r.account_type, id: r.account_id })), today);
    return rows.map((r) => ({ ...r, due: due.get(r.account_id) ?? null }));
  }

  /**
   * What is due on RD and loan accounts on `today` (overdue installments plus the next one), used by the agent app and
   * the branch counter. Savings accounts have no dues and are not in the map.
   */
  async accountDues(db: Db, items: { type: AgentAccountType; id: string }[], today: string): Promise<Map<string, AccountDue>> {
    const ids = (t: AgentAccountType) => items.filter((i) => i.type === t).map((i) => i.id);
    const due = new Map<string, AccountDue>();
    const rdIds = ids('RD');
    if (rdIds.length) {
      const rd = await db.$queryRaw<{ account_id: string; due_amount: string; due_count: number; next_due: Date | null; next_amount: string | null }[]>`
        SELECT i.account_id,
               COALESCE(SUM(i.amount - i.paid_amount) FILTER (WHERE i.due_date <= ${today}::date), 0)::text AS due_amount,
               (COUNT(*) FILTER (WHERE i.due_date <= ${today}::date))::int AS due_count,
               MIN(i.due_date) FILTER (WHERE i.due_date > ${today}::date) AS next_due,
               (ARRAY_AGG((i.amount - i.paid_amount)::text ORDER BY i.due_date) FILTER (WHERE i.due_date > ${today}::date))[1] AS next_amount
          FROM cssl_rd_installments i
         WHERE i.account_id = ANY(${rdIds}::uuid[]) AND i.status <> 'PAID'
         GROUP BY i.account_id`;
      for (const r of rd) due.set(r.account_id, { dueAmount: money(dec(r.due_amount)), dueCount: r.due_count, nextDueDate: r.next_due ? fromDbDate(r.next_due) : null, nextDueAmount: r.next_amount ? money(dec(r.next_amount)) : null });
    }
    const loanIds = ids('LOAN');
    if (loanIds.length) {
      // Upcoming installments in order, with the advance already paid: EMIs paid ahead sit in the advance balance and are
      // applied on their due dates, so the next amount to collect is the first one the advance does not cover in full.
      const ln = await db.$queryRaw<{ account_id: string; due_amount: string; due_count: number; advance: string; upcoming: { d: string; a: string }[] | null }[]>`
        SELECT i.account_id,
               COALESCE(SUM(i.amount - i.principal_paid - i.interest_paid) FILTER (WHERE i.due_date <= ${today}::date), 0)::text AS due_amount,
               (COUNT(*) FILTER (WHERE i.due_date <= ${today}::date))::int AS due_count,
               MAX(a.advance_balance)::text AS advance,
               JSONB_AGG(JSONB_BUILD_OBJECT('d', i.due_date::text, 'a', (i.amount - i.principal_paid - i.interest_paid)::text) ORDER BY i.due_date)
                 FILTER (WHERE i.due_date > ${today}::date) AS upcoming
          FROM cssl_loan_installments i
          JOIN cssl_loan_accounts a ON a.id = i.account_id AND i.revision = a.schedule_revision
         WHERE i.account_id = ANY(${loanIds}::uuid[]) AND i.settled_date IS NULL
         GROUP BY i.account_id`;
      for (const r of ln) {
        const next = nextUncoveredInstallment((r.upcoming ?? []).map((u) => ({ dueDate: u.d, unpaid: dec(u.a) })), dec(r.advance));
        due.set(r.account_id, { dueAmount: money(dec(r.due_amount)), dueCount: r.due_count, nextDueDate: next?.dueDate ?? null, nextDueAmount: next ? money(next.amount) : null });
      }
    }
    return due;
  }
}
