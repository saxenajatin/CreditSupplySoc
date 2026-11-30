import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentUser, RequirePermission } from '../../common/decorators';
import { AppError } from '../../common/errors';
import { PrismaService } from '../../prisma/prisma.service';
import { Principal } from '../rbac/principal';
import { SocietyClock } from '../society/society-clock.service';

class DashboardQueryDto extends createZodDto(z.object({ branchId: z.string().uuid().optional() })) {}

/** KPIs computed from live data only. Balances come from the ledger, never from cached totals. */
@ApiTags('dashboard')
@ApiBearerAuth()
@Controller('dashboard')
export class DashboardController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: SocietyClock,
  ) {}

  @Get('summary')
  @RequirePermission('dashboard.view')
  async summary(@CurrentUser() p: Principal, @Query() q: DashboardQueryDto) {
    const scope = p.branchScope('dashboard.view');
    if (q.branchId && scope !== '*' && !scope.includes(q.branchId)) throw new AppError('FORBIDDEN_BRANCH', 403);
    const branchIds: string[] | null = q.branchId ? [q.branchId] : scope === '*' ? null : scope;
    const today = await this.clock.today();
    const monthStart = `${today.slice(0, 7)}-01`;
    const branchSql = branchIds ? Prisma.sql`AND branch_id = ANY(${branchIds}::uuid[])` : Prisma.empty;

    const [byStatus, byBranch, newThisMonth, ledger, trend, pendingApprovals] = await Promise.all([
      this.prisma.$queryRaw<{ status: string; count: bigint }[]>`
        SELECT status::text, count(*) FROM cssl_members WHERE true ${branchSql} GROUP BY status`,
      this.prisma.$queryRaw<{ branch_id: string; code: string; name: string; name_gu: string | null; members: bigint; active: bigint }[]>`
        SELECT b.id AS branch_id, b.code, b.name, b.name_gu,
               count(m.id) FILTER (WHERE m.status <> 'REJECTED') AS members,
               count(m.id) FILTER (WHERE m.status = 'ACTIVE') AS active
          FROM cssl_branches b LEFT JOIN cssl_members m ON m.branch_id = b.id
         WHERE b.status = 'ACTIVE' ${branchIds ? Prisma.sql`AND b.id = ANY(${branchIds}::uuid[])` : Prisma.empty}
         GROUP BY b.id ORDER BY b.code`,
      this.prisma.member.count({
        where: { admission_date: { gte: new Date(`${monthStart}T00:00:00Z`) }, ...(branchIds ? { branch_id: { in: branchIds } } : {}) },
      }),
      this.prisma.$queryRaw<{ branch_id: string; kind: string; balance: Prisma.Decimal }[]>`
        SELECT le.branch_id,
               CASE WHEN a.is_cash THEN 'CASH' WHEN a.is_bank THEN 'BANK' ELSE 'SHARE' END AS kind,
               SUM(le.debit - le.credit) AS balance
          FROM cssl_ledger_entries le JOIN cssl_chart_of_accounts a ON a.id = le.account_id
         WHERE (a.is_cash OR a.is_bank OR a.id IN (SELECT account_id FROM cssl_accounting_mappings WHERE component = 'SHARE_CAPITAL' AND status = 'ACTIVE'))
           AND le.value_date <= ${today}::date
           ${branchIds ? Prisma.sql`AND le.branch_id = ANY(${branchIds}::uuid[])` : Prisma.empty}
         GROUP BY le.branch_id, kind`,
      this.prisma.$queryRaw<{ month: string; count: bigint }[]>`
        SELECT to_char(date_trunc('month', admission_date), 'YYYY-MM') AS month, count(*)
          FROM cssl_members
         WHERE admission_date >= (date_trunc('month', ${today}::date) - interval '11 months') ${branchSql}
         GROUP BY 1 ORDER BY 1`,
      this.prisma.approvalRequest.count({
        where: { status: 'PENDING', maker_id: { not: p.userId }, ...(branchIds ? { branch_id: { in: branchIds } } : {}) },
      }),
    ]);

    const sum = (kind: string, branchId?: string) =>
      ledger
        .filter((r) => r.kind === kind && (!branchId || r.branch_id === branchId))
        .reduce((s, r) => s.plus(r.balance), new Prisma.Decimal(0));
    const statusCounts = Object.fromEntries(byStatus.map((s) => [s.status, Number(s.count)]));
    return {
      asOf: today,
      totalMembers: byStatus.filter((s) => s.status !== 'REJECTED').reduce((n, s) => n + Number(s.count), 0),
      activeMembers: statusCounts.ACTIVE ?? 0,
      pendingApplications: statusCounts.PENDING_APPROVAL ?? 0,
      newMembersThisMonth: newThisMonth,
      pendingApprovals,
      // Share capital is a credit balance; present it as a positive amount.
      shareCapital: sum('SHARE').negated().toFixed(2),
      cashInHand: sum('CASH').toFixed(2),
      bankBalance: sum('BANK').toFixed(2),
      membersByStatus: statusCounts,
      branches: byBranch.map((b) => ({
        branchId: b.branch_id,
        code: b.code,
        name: b.name,
        nameGu: b.name_gu,
        members: Number(b.members),
        activeMembers: Number(b.active),
        shareCapital: sum('SHARE', b.branch_id).negated().toFixed(2),
      })),
      admissionsTrend: trend.map((t) => ({ month: t.month, count: Number(t.count) })),
    };
  }
}
