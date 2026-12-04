import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import Decimal from 'decimal.js';
import { toDbDate } from '@cssl/database';
import { PrismaService, Tx } from '../../prisma/prisma.service';
import { AppError, notFound } from '../../common/errors';
import { Principal } from '../rbac/principal';
import { AccessService } from '../rbac/access.service';
import { AuditService } from '../audit/audit.service';
import { SocietyClock } from '../society/society-clock.service';

type Db = PrismaService | Tx;
const dec = (v: Prisma.Decimal | null | undefined) => new Decimal(v ? v.toString() : 0);

/**
 * Branch day-close. The branch counts its cash at the end of the business day; it must equal the book cash
 * (any difference is first posted, e.g. to the suspense account, by a manual voucher). Once closed, the database
 * rejects every voucher for that branch and date until the day is reopened with a reason by a user with
 * society-wide day-close permission.
 */
@Injectable()
export class DayCloseService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly clock: SocietyClock,
  ) {}

  private async figures(db: Db, branchId: string, date: string) {
    const [cash] = await db.$queryRaw<{ opening: Prisma.Decimal | null; receipts: Prisma.Decimal | null; payments: Prisma.Decimal | null }[]>`
      SELECT SUM(le.debit - le.credit) FILTER (WHERE le.value_date < ${date}::date) AS opening,
             SUM(le.debit) FILTER (WHERE le.value_date = ${date}::date) AS receipts,
             SUM(le.credit) FILTER (WHERE le.value_date = ${date}::date) AS payments
        FROM cssl_ledger_entries le
        JOIN cssl_chart_of_accounts a ON a.id = le.account_id
       WHERE a.is_cash AND le.branch_id = ${branchId}::uuid AND le.value_date <= ${date}::date`;
    const opening = dec(cash?.opening);
    const receipts = dec(cash?.receipts);
    const payments = dec(cash?.payments);
    const voucherCount = await db.voucher.count({ where: { branch_id: branchId, value_date: toDbDate(date) } });
    return { opening, receipts, payments, book: opening.plus(receipts).minus(payments), voucherCount };
  }

  /** Figures for the day plus items that usually should be cleared before closing (shown as warnings). */
  async summary(p: Principal, branchId: string, date: string) {
    this.access.assert(p, 'accounting.books.view', { branchId });
    const branch = await this.prisma.branch.findUnique({ where: { id: branchId } });
    if (!branch) throw notFound('branch');
    const f = await this.figures(this.prisma, branchId, date);
    const close = await this.prisma.branchDayClose.findUnique({ where: { branch_id_business_date: { branch_id: branchId, business_date: toDbDate(date) } } });
    const pendingApprovals = await this.prisma.approvalRequest.count({ where: { branch_id: branchId, status: 'PENDING' } });
    const pendingManualVouchers = await this.prisma.manualVoucher.count({ where: { branch_id: branchId, value_date: toDbDate(date), approval_status: 'SUBMITTED' } });
    // Cash still with agents (agent clearing) for the branch, if the mapping exists.
    const [agent] = await this.prisma.$queryRaw<{ b: Prisma.Decimal | null }[]>`
      SELECT SUM(le.debit - le.credit) AS b
        FROM cssl_ledger_entries le
       WHERE le.branch_id = ${branchId}::uuid AND le.value_date <= ${date}::date
         AND le.account_id IN (SELECT account_id FROM cssl_accounting_mappings
                                WHERE event_code = 'AGENT_COLLECTION' AND component = 'AGENT_CLEARING' AND status = 'ACTIVE')`;
    return {
      branchId, businessDate: date,
      openingCash: f.opening.toFixed(2), cashReceipts: f.receipts.toFixed(2), cashPayments: f.payments.toFixed(2), bookCash: f.book.toFixed(2),
      voucherCount: f.voucherCount,
      warnings: { pendingApprovals, pendingManualVouchers, agentCashUnsettled: dec(agent?.b).toFixed(2) },
      close,
    };
  }

  async history(p: Principal, q: { branchId?: string | null; from: string; to: string }) {
    if (q.branchId) this.access.assert(p, 'accounting.books.view', { branchId: q.branchId });
    return this.prisma.branchDayClose.findMany({
      where: {
        ...this.access.branchFilter(p, 'accounting.books.view'),
        ...(q.branchId ? { branch_id: q.branchId } : {}),
        business_date: { gte: toDbDate(q.from), lte: toDbDate(q.to) },
      },
      orderBy: [{ business_date: 'desc' }],
    });
  }

  async close(p: Principal, dto: { branchId: string; businessDate: string; physicalCash: string; remarks?: string | null }) {
    this.access.assert(p, 'accounting.dayClose.manage', { branchId: dto.branchId });
    if (dto.businessDate > (await this.clock.today())) throw new AppError('DAY_CLOSE_FUTURE_DATE', HttpStatus.UNPROCESSABLE_ENTITY);
    const branch = await this.prisma.branch.findUnique({ where: { id: dto.branchId } });
    if (!branch) throw notFound('branch');

    const row = await this.prisma.tx(async (tx) => {
      // Exclusive lock: vouchers for this branch and date wait (or are rejected afterwards) while we count.
      await tx.$executeRaw`SELECT cssl_sp_lock_branch_day(${dto.branchId}::uuid, ${dto.businessDate}::date)`;
      const existing = await tx.branchDayClose.findUnique({ where: { branch_id_business_date: { branch_id: dto.branchId, business_date: toDbDate(dto.businessDate) } } });
      if (existing?.status === 'CLOSED') throw new AppError('DAY_ALREADY_CLOSED', HttpStatus.CONFLICT);
      const f = await this.figures(tx, dto.branchId, dto.businessDate);
      if (!f.book.eq(dto.physicalCash)) {
        throw new AppError('DAY_CLOSE_CASH_MISMATCH', HttpStatus.UNPROCESSABLE_ENTITY, { book: f.book.toFixed(2), physical: new Decimal(dto.physicalCash).toFixed(2) });
      }
      const data = {
        status: 'CLOSED' as const,
        opening_cash: f.opening.toFixed(2), cash_receipts: f.receipts.toFixed(2), cash_payments: f.payments.toFixed(2),
        book_cash: f.book.toFixed(2), physical_cash: new Decimal(dto.physicalCash).toFixed(2), voucher_count: f.voucherCount,
        remarks: dto.remarks ?? null, closed_by: p.userId, closed_at: new Date(),
      };
      return existing
        ? tx.branchDayClose.update({ where: { id: existing.id }, data })
        : tx.branchDayClose.create({ data: { ...data, branch_id: dto.branchId, business_date: toDbDate(dto.businessDate) } });
    });
    await this.audit.record({ action: 'dayClose.close', entityType: 'BRANCH_DAY_CLOSE', entityId: row.id, after: row });
    return row;
  }

  async reopen(p: Principal, id: string, reason: string) {
    const row = await this.prisma.branchDayClose.findUnique({ where: { id } });
    if (!row) throw notFound('dayClose');
    this.access.assert(p, 'accounting.dayClose.manage', { branchId: row.branch_id });
    // Reopening re-allows postings into a counted day: only users with society-wide permission may do it.
    if (p.branchScope('accounting.dayClose.manage') !== '*') throw new AppError('FORBIDDEN_BRANCH', HttpStatus.FORBIDDEN, { permission: 'accounting.dayClose.manage' });
    if (row.status !== 'CLOSED') throw new AppError('DAY_NOT_CLOSED', HttpStatus.CONFLICT);
    const after = await this.prisma.branchDayClose.update({
      where: { id },
      data: { status: 'REOPENED', reopened_by: p.userId, reopened_at: new Date(), reopen_reason: reason },
    });
    await this.audit.record({ action: 'dayClose.reopen', entityType: 'BRANCH_DAY_CLOSE', entityId: id, before: row, after });
    return after;
  }
}
