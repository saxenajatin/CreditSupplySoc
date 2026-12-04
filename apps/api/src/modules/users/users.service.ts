import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { hash } from '@node-rs/argon2';
import { randomBytes } from 'node:crypto';
import type { ListQuery, RoleGrantsInput, RoleInput, UserCreateInput, UserUpdateInput } from '@cssl/shared-validation';
import { PERMISSIONS } from '@cssl/shared-types';
import { PrismaService } from '../../prisma/prisma.service';
import { AppError, notFound } from '../../common/errors';
import { Principal } from '../rbac/principal';
import { AuditService } from '../audit/audit.service';
import { AuthService } from '../auth/auth.service';

const userSelect = {
  id: true, username: true, full_name: true, full_name_gu: true, email: true, mobile: true, employee_code: true,
  user_type: true, status: true, home_branch_id: true, preferred_language: true, must_change_password: true,
  last_login_at: true, locked_until: true, created_at: true,
  roles: { select: { id: true, branch_id: true, role: { select: { id: true, code: true, name: true, name_gu: true } } } },
} satisfies Prisma.UserSelect;

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly auth: AuthService,
  ) {}

  async list(q: ListQuery) {
    const where: Prisma.UserWhereInput = {
      user_type: 'STAFF',
      ...(q.status ? { status: q.status as 'ACTIVE' } : {}),
      ...(q.branchId ? { roles: { some: { OR: [{ branch_id: q.branchId }, { branch_id: null }] } } } : {}),
      ...(q.q
        ? { OR: [{ username: { contains: q.q, mode: 'insensitive' } }, { full_name: { contains: q.q, mode: 'insensitive' } }, { mobile: { contains: q.q } }] }
        : {}),
    };
    const [data, total] = await Promise.all([
      this.prisma.user.findMany({ where, select: userSelect, orderBy: { username: 'asc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.user.count({ where }),
    ]);
    return { data, total, page: q.page, pageSize: q.pageSize };
  }

  async get(id: string) {
    const u = await this.prisma.user.findFirst({ where: { id, user_type: 'STAFF' }, select: userSelect });
    if (!u) throw notFound('user');
    return u;
  }

  /** A user may only hand out roles whose permissions they hold themselves (no privilege escalation). */
  private async assertAssignable(actor: Principal, roleIds: string[]) {
    const roles = await this.prisma.role.findMany({
      where: { id: { in: roleIds } },
      include: { permissions: { include: { permission: true } } },
    });
    if (roles.length !== new Set(roleIds).size) throw notFound('role');
    const mine = new Set(actor.permissionCodes());
    const isSuper = actor.roleCodes.includes('SUPER_ADMIN');
    for (const r of roles) {
      if (r.code === 'SUPER_ADMIN' && !isSuper) throw new AppError('FORBIDDEN', HttpStatus.FORBIDDEN, { role: r.code });
      if (r.code === 'CUSTOMER') throw new AppError('VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY, { role: r.code });
      if (!isSuper && r.permissions.some((rp) => !mine.has(rp.permission.code))) {
        throw new AppError('FORBIDDEN', HttpStatus.FORBIDDEN, { role: r.code });
      }
    }
  }

  async create(actor: Principal, dto: UserCreateInput) {
    await this.assertAssignable(actor, dto.roles.map((r) => r.roleId));
    const tempPassword = `${randomBytes(9).toString('base64url')}#7a`;
    const user = await this.prisma.user.create({
      data: {
        user_type: 'STAFF',
        username: dto.username,
        full_name: dto.fullName,
        full_name_gu: dto.fullNameGu ?? null,
        email: dto.email ?? null,
        mobile: dto.mobile ?? null,
        employee_code: dto.employeeCode ?? null,
        home_branch_id: dto.homeBranchId ?? null,
        preferred_language: dto.preferredLanguage,
        password_hash: await hash(tempPassword),
        must_change_password: true,
        created_by: actor.userId,
        roles: {
          create: dto.roles.map((r) => ({ role_id: r.roleId, branch_id: r.branchId ?? null, scope_key: r.branchId ?? '*', created_by: actor.userId })),
        },
      },
      select: userSelect,
    });
    // The temporary password is shown once to the administrator and never stored in clear text.
    return { ...user, temporaryPassword: tempPassword };
  }

  async update(actor: Principal, id: string, dto: UserUpdateInput) {
    const before = await this.get(id);
    const rolesChanged =
      JSON.stringify(before.roles.map((r) => `${r.role.id}:${r.branch_id ?? '*'}`).sort()) !==
      JSON.stringify(dto.roles.map((r) => `${r.roleId}:${r.branchId ?? '*'}`).sort());
    if (rolesChanged) {
      if (id === actor.userId) throw new AppError('FORBIDDEN', HttpStatus.FORBIDDEN, { reason: 'SELF_ROLE_CHANGE' });
      await this.assertAssignable(actor, dto.roles.map((r) => r.roleId));
      if (before.roles.some((r) => r.role.code === 'SUPER_ADMIN') && !actor.roleCodes.includes('SUPER_ADMIN')) {
        throw new AppError('FORBIDDEN', HttpStatus.FORBIDDEN, { role: 'SUPER_ADMIN' });
      }
    }
    if (id === actor.userId && dto.status !== 'ACTIVE') {
      throw new AppError('FORBIDDEN', HttpStatus.FORBIDDEN, { reason: 'SELF_DISABLE' });
    }
    const after = await this.prisma.$transaction(async (tx) => {
      if (rolesChanged) {
        await tx.userRole.deleteMany({ where: { user_id: id } });
        await tx.userRole.createMany({
          data: dto.roles.map((r) => ({ user_id: id, role_id: r.roleId, branch_id: r.branchId ?? null, scope_key: r.branchId ?? '*', created_by: actor.userId })),
        });
      }
      return tx.user.update({
        where: { id },
        data: {
          full_name: dto.fullName,
          full_name_gu: dto.fullNameGu ?? null,
          email: dto.email ?? null,
          mobile: dto.mobile ?? null,
          employee_code: dto.employeeCode ?? null,
          home_branch_id: dto.homeBranchId ?? null,
          preferred_language: dto.preferredLanguage,
          status: dto.status,
          ...(dto.status === 'ACTIVE' && before.status === 'LOCKED' ? { locked_until: null, failed_login_count: 0 } : {}),
          updated_by: actor.userId,
        },
        select: userSelect,
      });
    });
    if (dto.status !== 'ACTIVE' || rolesChanged) await this.auth.revokeAllSessions(id, 'ACCESS_CHANGED');
    await this.audit.record({ action: 'users.update', entityType: 'USER', entityId: id, before, after });
    return after;
  }

  async resetPassword(actor: Principal, id: string) {
    const u = await this.get(id);
    if (u.roles.some((r) => r.role.code === 'SUPER_ADMIN') && !actor.roleCodes.includes('SUPER_ADMIN')) {
      throw new AppError('FORBIDDEN', HttpStatus.FORBIDDEN);
    }
    const temporaryPassword = await this.auth.resetPassword(id);
    return { id, temporaryPassword };
  }

  async unlock(id: string) {
    await this.get(id);
    await this.prisma.user.update({ where: { id }, data: { locked_until: null, failed_login_count: 0, status: 'ACTIVE' } });
    return { id, ok: true };
  }

  loginHistory(q: ListQuery & { userId?: string }) {
    const where: Prisma.LoginHistoryWhereInput = {
      ...(q.userId ? { user_id: q.userId } : {}),
      ...(q.q ? { username: { contains: q.q, mode: 'insensitive' } } : {}),
      ...(q.status === 'FAILED' ? { success: false } : q.status === 'SUCCESS' ? { success: true } : {}),
    };
    return this.page(this.prisma.loginHistory, where, { occurred_at: 'desc' }, q);
  }

  activity(q: ListQuery & { userId?: string; entityType?: string; entityId?: string }) {
    const where: Prisma.AuditLogWhereInput = {
      ...(q.userId ? { user_id: q.userId } : {}),
      ...(q.entityType ? { entity_type: q.entityType } : {}),
      ...(q.entityId ? { entity_id: q.entityId } : {}),
      ...(q.q ? { action: { contains: q.q, mode: 'insensitive' } } : {}),
      ...(q.from || q.to
        ? { occurred_at: { ...(q.from ? { gte: new Date(`${q.from}T00:00:00+05:30`) } : {}), ...(q.to ? { lte: new Date(`${q.to}T23:59:59.999+05:30`) } : {}) } }
        : {}),
    };
    return this.page(this.prisma.auditLog, where, { occurred_at: 'desc' }, q);
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private async page(delegate: any, where: unknown, orderBy: unknown, q: ListQuery) {
    const [data, total] = await Promise.all([
      delegate.findMany({ where, orderBy, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      delegate.count({ where }),
    ]);
    return { data, total, page: q.page, pageSize: q.pageSize };
  }

  // ── Roles ──────────────────────────────────────────────────────────────────
  roles() {
    return this.prisma.role.findMany({
      orderBy: { code: 'asc' },
      include: { permissions: { include: { permission: { select: { code: true } } } }, _count: { select: { users: true } } },
    });
  }

  permissions() {
    return PERMISSIONS;
  }

  async createRole(dto: RoleInput) {
    return this.prisma.role.create({
      data: { code: dto.code, name: dto.name, name_gu: dto.nameGu ?? null, description: dto.description ?? null, is_read_only: dto.isReadOnly, status: dto.status },
    });
  }

  async updateRole(actor: Principal, id: string, dto: RoleInput) {
    const role = await this.prisma.role.findUnique({ where: { id } });
    if (!role) throw notFound('role');
    if (role.code === 'SUPER_ADMIN' && !actor.roleCodes.includes('SUPER_ADMIN')) throw new AppError('FORBIDDEN', HttpStatus.FORBIDDEN);
    return this.prisma.role.update({
      where: { id },
      data: {
        name: dto.name,
        name_gu: dto.nameGu ?? null,
        description: dto.description ?? null,
        // System roles keep their code and read-only nature.
        ...(role.is_system ? {} : { code: dto.code, is_read_only: dto.isReadOnly }),
        status: dto.status,
      },
    });
  }

  /** Replace a role's grants. Granting requires holding the permission; read-only roles accept read permissions only. */
  async setGrants(actor: Principal, roleId: string, dto: RoleGrantsInput) {
    const role = await this.prisma.role.findUnique({ where: { id: roleId } });
    if (!role) throw notFound('role');
    if (role.code === 'SUPER_ADMIN') throw new AppError('FORBIDDEN', HttpStatus.FORBIDDEN, { reason: 'SUPER_ADMIN_FIXED' });
    const isSuper = actor.roleCodes.includes('SUPER_ADMIN');
    const mine = new Set(actor.permissionCodes());
    const perms = await this.prisma.permission.findMany();
    const byCode = new Map(perms.map((p) => [p.code, p]));
    const before = await this.prisma.rolePermission.findMany({ where: { role_id: roleId }, include: { permission: true } });
    for (const g of dto.grants) {
      const p = byCode.get(g.permissionCode);
      if (!p) throw new AppError('VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY, { permission: g.permissionCode });
      if (role.is_read_only && p.is_write) throw new AppError('READ_ONLY_ROLE', HttpStatus.UNPROCESSABLE_ENTITY, { permission: p.code });
      if (!isSuper && !mine.has(p.code)) throw new AppError('FORBIDDEN', HttpStatus.FORBIDDEN, { permission: p.code });
      if (g.maxAmount && !p.amount_scoped) throw new AppError('VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY, { permission: p.code });
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.rolePermission.deleteMany({ where: { role_id: roleId } });
      await tx.rolePermission.createMany({
        data: dto.grants.map((g) => ({
          role_id: roleId,
          permission_id: byCode.get(g.permissionCode)!.id,
          max_amount: g.maxAmount ?? null,
          approval_level: g.approvalLevel ?? null,
        })),
      });
    });
    const sessions = await this.prisma.userRole.findMany({ where: { role_id: roleId }, select: { user_id: true } });
    await this.audit.record({
      action: 'roles.setGrants',
      entityType: 'ROLE',
      entityId: roleId,
      before: before.map((b) => ({ code: b.permission.code, maxAmount: b.max_amount?.toFixed(), level: b.approval_level })),
      after: dto.grants,
    });
    return { roleId, affectedUsers: new Set(sessions.map((s) => s.user_id)).size };
  }
}
