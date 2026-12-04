import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { addDays } from '@cssl/financial-engine';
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

    const [byStatus, byBranch, newThisMonth, ledger, trend, pendingApprovals, fdMaturingSoon, loansOverdue, collections, overdueByBranch] = await Promise.all([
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
               CASE WHEN a.is_cash THEN 'CASH' WHEN a.is_bank THEN 'BANK'
                    WHEN a.id IN (SELECT account_id FROM cssl_accounting_mappings WHERE component = 'SAVINGS_DEPOSIT' AND status = 'ACTIVE') THEN 'SAVINGS'
                    WHEN a.id IN (SELECT account_id FROM cssl_accounting_mappings WHERE component = 'RD_DEPOSIT' AND status = 'ACTIVE') THEN 'RD'
                    WHEN a.id IN (SELECT account_id FROM cssl_accounting_mappings WHERE component = 'FD_DEPOSIT' AND status = 'ACTIVE') THEN 'FD'
                    WHEN a.id IN (SELECT account_id FROM cssl_accounting_mappings WHERE component = 'LOAN_PRINCIPAL' AND status = 'ACTIVE') THEN 'LOAN'
                    ELSE 'SHARE' END AS kind,
               SUM(le.debit - le.credit) AS balance
          FROM cssl_ledger_entries le JOIN cssl_chart_of_accounts a ON a.id = le.account_id
         WHERE (a.is_cash OR a.is_bank
                OR a.id IN (SELECT account_id FROM cssl_accounting_mappings
                             WHERE component IN ('SHARE_CAPITAL', 'SAVINGS_DEPOSIT', 'RD_DEPOSIT', 'FD_DEPOSIT', 'LOAN_PRINCIPAL') AND status = 'ACTIVE'))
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
      // Maturity reminders: live fixed deposits maturing in the next 30 days.
      this.prisma.fdAccount.count({
        where: {
          status: { in: ['ACTIVE', 'MATURED'] },
          maturity_date: { gte: new Date(`${today}T00:00:00Z`), lte: new Date(`${addDays(today, 30)}T00:00:00Z`) },
          ...(branchIds ? { branch_id: { in: branchIds } } : {}),
        },
      }),
      // Overdue loans as of the last position refresh (overdue job or the loan's latest transaction).
      this.prisma.loanAccount.aggregate({
        where: { status: 'ACTIVE', dpd: { gt: 0 }, ...(branchIds ? { branch_id: { in: branchIds } } : {}) },
        _count: { _all: true },
        _sum: { overdue_principal: true, overdue_interest: true },
      }),
      // Field collections (posted or awaiting verification; rejected ones are left out).
      this.prisma.$queryRaw<{ branch_id: string; today: Prisma.Decimal; month: Prisma.Decimal; pending: bigint }[]>`
        SELECT branch_id,
               COALESCE(SUM(amount + late_fee) FILTER (WHERE value_date = ${today}::date), 0) AS today,
               COALESCE(SUM(amount + late_fee), 0) AS month,
               count(*) FILTER (WHERE status = 'PENDING_VERIFICATION') AS pending
          FROM cssl_agent_collections
         WHERE status <> 'REJECTED' AND value_date BETWEEN ${monthStart}::date AND ${today}::date ${branchSql}
         GROUP BY branch_id`,
      this.prisma.loanAccount.groupBy({
        by: ['branch_id'],
        where: { status: 'ACTIVE', dpd: { gt: 0 }, ...(branchIds ? { branch_id: { in: branchIds } } : {}) },
        _sum: { overdue_principal: true, overdue_interest: true },
      }),
    ]);
    const collected = (k: 'today' | 'month', branchId?: string) =>
      collections.filter((c) => !branchId || c.branch_id === branchId).reduce((s, c) => s.plus(c[k]), new Prisma.Decimal(0)).toFixed(2);
    const overdueOf = (branchId: string) => {
      const o = overdueByBranch.find((x) => x.branch_id === branchId);
      return new Prisma.Decimal(o?._sum.overdue_principal ?? 0).plus(o?._sum.overdue_interest ?? 0).toFixed(2);
    };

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
      // Savings deposits are a liability (credit balance); shown as a positive amount.
      savingsDeposits: sum('SAVINGS').negated().toFixed(2),
      rdDeposits: sum('RD').negated().toFixed(2),
      fdDeposits: sum('FD').negated().toFixed(2),
      fdMaturingSoon,
      // Loans to members are an asset (debit balance).
      loansOutstanding: sum('LOAN').toFixed(2),
      loansOverdueCount: loansOverdue._count._all,
      loansOverdueAmount: new Prisma.Decimal(loansOverdue._sum.overdue_principal ?? 0).plus(loansOverdue._sum.overdue_interest ?? 0).toFixed(2),
      collectionsToday: collected('today'),
      collectionsThisMonth: collected('month'),
      collectionsPending: collections.reduce((n, c) => n + Number(c.pending), 0),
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
        savingsDeposits: sum('SAVINGS', b.branch_id).negated().toFixed(2),
        rdDeposits: sum('RD', b.branch_id).negated().toFixed(2),
        fdDeposits: sum('FD', b.branch_id).negated().toFixed(2),
        loansOutstanding: sum('LOAN', b.branch_id).toFixed(2),
        loansOverdue: overdueOf(b.branch_id),
        collectionsThisMonth: collected('month', b.branch_id),
      })),
      admissionsTrend: trend.map((t) => ({ month: t.month, count: Number(t.count) })),
    };
  }
}
