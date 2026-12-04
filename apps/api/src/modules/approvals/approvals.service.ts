import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma, type ApprovalRequest } from '@prisma/client';
import Decimal from 'decimal.js';
import { APPROVAL_ACTION_PERMISSION, type ApprovalActionCode } from '@cssl/shared-types';
import type { ListQuery } from '@cssl/shared-validation';
import { PrismaService, Tx } from '../../prisma/prisma.service';
import { AppError, notFound } from '../../common/errors';
import { Principal } from '../rbac/principal';
import { AccessService } from '../rbac/access.service';
import { SettingsService } from '../settings/settings.service';
import { SocietyClock } from '../society/society-clock.service';
import { AuditService } from '../audit/audit.service';

export interface ApprovalHandler {
  /** Execute the approved operation inside the approval transaction. */
  execute(tx: Tx, request: ApprovalRequest, checkerId: string | null): Promise<unknown>;
  /** Called when the request is rejected or cancelled (e.g. mark the entity as rejected). */
  onReject?(tx: Tx, request: ApprovalRequest, checkerId: string): Promise<void>;
}

export interface SubmitInput {
  actionCode: ApprovalActionCode;
  entityType: string;
  entityId?: string | null;
  branchId?: string | null;
  amount?: Decimal.Value | null;
  payload: Record<string, unknown>;
  summary?: Record<string, unknown>;
  remarks?: string | null;
}

/**
 * Maker-checker engine (rules §8).
 * - Policies (`approval.policies`) decide whether an action needs approval and how many levels, by amount tier.
 * - The checker must differ from the maker (also enforced by a DB trigger), hold approvals.decide plus the
 *   action permission in the request's branch, a high-enough approval level and amount ceiling.
 * - The approved operation runs inside the same DB transaction as the final approval.
 */
@Injectable()
export class ApprovalsService {
  private readonly handlers = new Map<string, ApprovalHandler>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly settings: SettingsService,
    private readonly clock: SocietyClock,
    private readonly audit: AuditService,
  ) {}

  register(action: ApprovalActionCode, handler: ApprovalHandler) {
    this.handlers.set(action, handler);
  }

  private handler(action: string): ApprovalHandler {
    const h = this.handlers.get(action);
    if (!h) throw new AppError('INTERNAL', HttpStatus.INTERNAL_SERVER_ERROR, { reason: `No approval handler for ${action}` });
    return h;
  }

  async requiredLevels(action: ApprovalActionCode, amount: Decimal.Value | null | undefined, tx?: Tx): Promise<number> {
    const policies = await this.settings.get('approval.policies', await this.clock.today(), null, tx);
    const policy = policies[action];
    // Fail safe: an action with no configured policy (e.g. introduced by a newer release) needs one checker.
    if (!policy) return 1;
    if (!policy.enabled) return 0;
    const amt = new Decimal(amount ?? 0);
    const tier = [...policy.tiers]
      .sort((a, b) => new Decimal(a.minAmount).cmp(b.minAmount))
      .filter((t) => amt.gte(t.minAmount))
      .pop();
    return tier?.levels ?? policy.tiers[0].levels;
  }

  /**
   * Submit an operation. If the policy requires no approval it is executed immediately (still in `tx`);
   * otherwise a PENDING request is stored for checkers.
   */
  async submit(tx: Tx, maker: Principal, input: SubmitInput): Promise<{ status: 'PENDING' | 'EXECUTED'; approvalId: string; result?: unknown }> {
    if (input.entityId) {
      const pending = await tx.approvalRequest.findFirst({
        where: { action_code: input.actionCode, entity_type: input.entityType, entity_id: input.entityId, status: 'PENDING' },
      });
      if (pending) throw new AppError('APPROVAL_PENDING_EXISTS', HttpStatus.CONFLICT, { approvalId: pending.id });
    }
    const levels = await this.requiredLevels(input.actionCode, input.amount, tx);
    const request = await tx.approvalRequest.create({
      data: {
        action_code: input.actionCode,
        entity_type: input.entityType,
        entity_id: input.entityId ?? null,
        branch_id: input.branchId ?? null,
        amount: input.amount === undefined || input.amount === null ? null : new Decimal(input.amount).toFixed(2),
        payload: input.payload as Prisma.InputJsonValue,
        summary: (input.summary ?? {}) as Prisma.InputJsonValue,
        maker_id: maker.userId,
        maker_remarks: input.remarks ?? null,
        required_levels: Math.max(levels, 1),
        status: levels === 0 ? 'APPROVED' : 'PENDING',
        decided_at: levels === 0 ? new Date() : null,
      },
    });
    if (levels === 0) {
      const result = await this.handler(input.actionCode).execute(tx, request, null);
      return { status: 'EXECUTED', approvalId: request.id, result };
    }
    return { status: 'PENDING', approvalId: request.id };
  }

  /** Requests the principal may decide: pending, not made by them, in their branch scope, at their level. */
  async inbox(p: Principal, q: ListQuery & { mine?: boolean }) {
    const where: Prisma.ApprovalRequestWhereInput = q.mine
      ? { maker_id: p.userId, ...(q.status ? { status: q.status as 'PENDING' } : {}) }
      : {
          status: (q.status as 'PENDING') ?? 'PENDING',
          ...(q.status && q.status !== 'PENDING' ? {} : { maker_id: { not: p.userId } }),
          ...this.access.branchFilter(p, 'approvals.view'),
          ...(q.q ? { action_code: { contains: q.q.toUpperCase() } } : {}),
        };
    const [rows, total] = await Promise.all([
      this.prisma.approvalRequest.findMany({
        where,
        orderBy: { created_at: 'desc' },
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
        include: { actions: true },
      }),
      this.prisma.approvalRequest.count({ where }),
    ]);
    const makers = await this.prisma.user.findMany({
      where: { id: { in: [...new Set(rows.map((r) => r.maker_id))] } },
      select: { id: true, full_name: true, username: true },
    });
    const makerMap = new Map(makers.map((m) => [m.id, m]));
    const data = rows.map((r) => ({
      ...r,
      maker: makerMap.get(r.maker_id) ?? null,
      canDecide: !q.mine && r.status === 'PENDING' && this.canDecide(p, r) === null,
    }));
    return { data, total, page: q.page, pageSize: q.pageSize };
  }

  async get(p: Principal, id: string) {
    const r = await this.prisma.approvalRequest.findUnique({ where: { id }, include: { actions: { orderBy: { level: 'asc' } } } });
    if (!r) throw notFound('approval');
    if (r.maker_id !== p.userId && r.branch_id && !p.canInBranch('approvals.view', r.branch_id)) {
      throw new AppError('FORBIDDEN_BRANCH', HttpStatus.FORBIDDEN);
    }
    const users = await this.prisma.user.findMany({
      where: { id: { in: [r.maker_id, ...r.actions.map((a) => a.checker_id)] } },
      select: { id: true, full_name: true, username: true },
    });
    return { ...r, users, canDecide: r.status === 'PENDING' && this.canDecide(p, r) === null };
  }

  /** Returns null when allowed, otherwise the error code explaining why not. */
  private canDecide(p: Principal, r: ApprovalRequest) {
    if (r.maker_id === p.userId) return 'MAKER_CANNOT_CHECK' as const;
    const actionPerm = APPROVAL_ACTION_PERMISSION[r.action_code as ApprovalActionCode];
    if (!p.hasAny('approvals.decide') || !actionPerm || !p.hasAny(actionPerm)) return 'FORBIDDEN' as const;
    // Society-level requests (no branch) need an all-branch checker; branch requests need that branch.
    if (r.branch_id ? !p.canInBranch('approvals.decide', r.branch_id) : p.branchScope('approvals.decide') !== '*') {
      return 'FORBIDDEN_BRANCH' as const;
    }
    if (r.branch_id && !p.canInBranch(actionPerm, r.branch_id)) return 'FORBIDDEN_BRANCH' as const;
    const level = r.approved_levels + 1;
    if (p.approvalLevel('approvals.decide', r.branch_id) < level) return 'APPROVAL_LEVEL_NOT_ALLOWED' as const;
    if (r.amount) {
      const ceiling = p.amountCeiling('approvals.decide', r.branch_id);
      if (ceiling !== null && ceiling !== undefined && new Decimal(r.amount.toFixed()).gt(ceiling)) return 'FORBIDDEN_AMOUNT' as const;
    }
    return null;
  }

  async decide(p: Principal, id: string, decision: 'APPROVE' | 'REJECT', remarks?: string | null) {
    const result = await this.prisma.tx(async (tx) => {
      // Lock the request so two checkers cannot decide the same level concurrently.
      await tx.$queryRaw`SELECT id FROM cssl_approvals WHERE id = ${id}::uuid FOR UPDATE`;
      const r = await tx.approvalRequest.findUnique({ where: { id }, include: { actions: true } });
      if (!r) throw notFound('approval');
      if (r.status !== 'PENDING') throw new AppError('APPROVAL_NOT_PENDING', HttpStatus.CONFLICT);
      if (r.actions.some((a) => a.checker_id === p.userId)) throw new AppError('APPROVAL_ALREADY_DECIDED_BY_USER', HttpStatus.CONFLICT);
      const denied = this.canDecide(p, r);
      if (denied) throw new AppError(denied, HttpStatus.FORBIDDEN);

      const level = r.approved_levels + 1;
      await tx.approvalAction.create({ data: { approval_id: id, level, checker_id: p.userId, decision, remarks: remarks ?? null } });

      if (decision === 'REJECT') {
        await this.handler(r.action_code).onReject?.(tx, r, p.userId);
        return tx.approvalRequest.update({ where: { id }, data: { status: 'REJECTED', decided_at: new Date() } });
      }
      if (level < r.required_levels) {
        return tx.approvalRequest.update({ where: { id }, data: { approved_levels: level } });
      }
      const updated = await tx.approvalRequest.update({
        where: { id },
        data: { approved_levels: level, status: 'APPROVED', decided_at: new Date() },
      });
      const executed = await this.handler(r.action_code).execute(tx, updated, p.userId);
      return { ...updated, result: executed };
    });
    await this.audit.record({ action: `approvals.${decision.toLowerCase()}`, entityType: 'APPROVAL', entityId: id, after: { decision, remarks } });
    return result;
  }

  /** The maker may withdraw a pending request. */
  async cancel(p: Principal, id: string) {
    return this.prisma.tx(async (tx) => {
      const r = await tx.approvalRequest.findUnique({ where: { id } });
      if (!r) throw notFound('approval');
      if (r.maker_id !== p.userId) throw new AppError('FORBIDDEN', HttpStatus.FORBIDDEN);
      if (r.status !== 'PENDING') throw new AppError('APPROVAL_NOT_PENDING', HttpStatus.CONFLICT);
      await this.handler(r.action_code).onReject?.(tx, r, p.userId);
      return tx.approvalRequest.update({ where: { id }, data: { status: 'CANCELLED', decided_at: new Date() } });
    });
  }
}
