import { HttpStatus, Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';
import { PrismaService } from '../../prisma/prisma.service';
import { AppError } from '../../common/errors';
import { Grant, Principal } from './principal';

@Injectable()
export class AccessService {
  constructor(private readonly prisma: PrismaService) {}

  async loadPrincipal(userId: string, sessionId: string): Promise<Principal | null> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        roles: {
          include: { role: { include: { permissions: { include: { permission: true } } } } },
        },
      },
    });
    if (!user || user.status !== 'ACTIVE') return null;
    const grants: Grant[] = [];
    for (const ur of user.roles) {
      if (ur.role.status !== 'ACTIVE') continue;
      for (const rp of ur.role.permissions) {
        grants.push({
          permission: rp.permission.code,
          branchId: ur.branch_id ?? '*',
          maxAmount: rp.max_amount === null ? null : new Decimal(rp.max_amount.toFixed()),
          approvalLevel: rp.approval_level,
          isWrite: rp.permission.is_write,
          amountScoped: rp.permission.amount_scoped,
          fromReadOnlyRole: ur.role.is_read_only,
        });
      }
    }
    return new Principal(
      user.id,
      user.user_type,
      sessionId,
      user.username,
      user.full_name,
      user.member_id,
      user.home_branch_id,
      user.roles.filter((r) => r.role.status === 'ACTIVE').map((r) => r.role.code),
      grants,
      user.must_change_password,
      user.preferred_language,
    );
  }

  /** Throw unless the principal holds `permission` in `branchId` (and within `amount`, if given). */
  assert(p: Principal, permission: string, opts: { branchId?: string | null; amount?: Decimal.Value | null } = {}) {
    if (!p.hasAny(permission)) {
      throw new AppError(p.blockedByReadOnly(permission) ? 'READ_ONLY_ROLE' : 'FORBIDDEN', HttpStatus.FORBIDDEN, { permission });
    }
    if (opts.branchId !== undefined && !p.canInBranch(permission, opts.branchId)) {
      throw new AppError('FORBIDDEN_BRANCH', HttpStatus.FORBIDDEN, { permission });
    }
    if (opts.amount !== undefined && opts.amount !== null) {
      const ceiling = p.amountCeiling(permission, opts.branchId ?? null);
      if (ceiling !== null && ceiling !== undefined && new Decimal(opts.amount).gt(ceiling)) {
        throw new AppError('FORBIDDEN_AMOUNT', HttpStatus.FORBIDDEN, { permission, limit: ceiling.toFixed(2) });
      }
    }
  }

  /** Prisma `where` fragment restricting rows to branches the principal may see for `permission`. */
  branchFilter(p: Principal, permission: string, field = 'branch_id'): Record<string, unknown> {
    const scope = p.branchScope(permission);
    return scope === '*' ? {} : { [field]: { in: scope } };
  }

  /**
   * `where` fragment for a list the caller may narrow to one branch: the principal's branch scope, or the
   * requested branch when it lies inside that scope. A branch outside the scope is refused (FORBIDDEN_BRANCH)
   * rather than allowed to replace the scope.
   */
  branchWhere(p: Principal, permission: string, requestedBranchId?: string | null, field = 'branch_id'): Record<string, unknown> {
    if (!requestedBranchId) return this.branchFilter(p, permission, field);
    if (!p.canInBranch(permission, requestedBranchId)) {
      throw new AppError('FORBIDDEN_BRANCH', HttpStatus.FORBIDDEN, { permission });
    }
    return { [field]: requestedBranchId };
  }
}
