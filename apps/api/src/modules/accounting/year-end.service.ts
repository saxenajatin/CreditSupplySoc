import { HttpStatus, Injectable, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { addDaysIso, createFinancialYear, toDbDate } from '@cssl/database';
import { PrismaService, Tx } from '../../prisma/prisma.service';
import { AppError, notFound } from '../../common/errors';
import { Principal } from '../rbac/principal';
import { AccessService } from '../rbac/access.service';
import { ApprovalsService } from '../approvals/approvals.service';
import { SocietyClock } from '../society/society-clock.service';
import { PostingService } from './posting.service';

const PERM = 'financialYears.close';
const iso = (d: Date) => d.toISOString().slice(0, 10);

interface CloseResult { closingId: string; netSurplus: string; voucherCount: number; voucherIds: string[]; carriedForward: number }

/** Thrown to roll back a preview transaction while carrying its result out. */
class PreviewRollback extends Error {
  constructor(public readonly result: unknown) {
    super('preview');
  }
}

/**
 * Financial-year closing (rules §5.6, §6). The close itself runs in the database (cssl_sp_close_financial_year):
 * one closing journal per branch moves income and expenditure to the surplus / deficit account (mapping
 * FY_CLOSING / SURPLUS), the balances carried forward are snapshotted, the periods are locked and the year is closed,
 * after which the database rejects every posting dated in it. The next year is created if it does not exist.
 *
 * The preview runs exactly the same routine inside a transaction that is rolled back, so what the checker approves
 * is what the close will post ("repeatable on a copy").
 */
@Injectable()
export class YearEndService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly approvals: ApprovalsService,
    private readonly posting: PostingService,
    private readonly clock: SocietyClock,
  ) {}

  onModuleInit() {
    this.approvals.register('FY_CLOSING', {
      execute: (tx, req, checkerId) => this.run(tx, req.entity_id!, checkerId ?? req.maker_id, req.id),
    });
  }

  private async year(id: string) {
    const fy = await this.prisma.financialYear.findUnique({ where: { id }, include: { periods: { orderBy: { period_no: 'asc' } } } });
    if (!fy) throw notFound('financialYear');
    return fy;
  }

  /** Preconditions shown before closing. `canClose` is true when the routine would accept the year. */
  async status(p: Principal, id: string) {
    this.access.assert(p, 'financialYears.view');
    const fy = await this.year(id);
    const end = iso(fy.end_date);
    const previousOpen = await this.prisma.financialYear.findFirst({ where: { start_date: { lt: fy.start_date }, status: 'OPEN' }, select: { code: true } });
    const next = await this.prisma.financialYear.findUnique({ where: { start_date: toDbDate(addDaysIso(end, 1)) }, select: { id: true, code: true } });
    const surplusMapping = await this.prisma.$queryRaw<{ id: string; code: string; name: string; name_gu: string | null }[]>`
      SELECT a.id, a.code, a.name, a.name_gu FROM cssl_chart_of_accounts a
       WHERE a.id = (SELECT account_id FROM cssl_accounting_mappings
                      WHERE event_code = 'FY_CLOSING' AND component = 'SURPLUS' AND scheme_key = '*' AND status = 'ACTIVE'
                        AND effective_from <= ${end}::date
                      ORDER BY effective_from DESC LIMIT 1)`;
    const pendingManualVouchers = await this.prisma.manualVoucher.count({
      where: { approval_status: 'SUBMITTED', value_date: { gte: fy.start_date, lte: fy.end_date } },
    });
    const [ledger] = await this.prisma.$queryRaw<{ dr: Prisma.Decimal | null; cr: Prisma.Decimal | null }[]>`
      SELECT SUM(debit) AS dr, SUM(credit) AS cr FROM cssl_ledger_entries WHERE value_date <= ${end}::date`;
    const ledgerBalanced = (ledger?.dr?.toString() ?? '0') === (ledger?.cr?.toString() ?? '0');
    const closing = await this.prisma.financialYearClosing.findUnique({ where: { financial_year_id: id } });
    const periodsOpen = fy.periods.filter((x) => x.status === 'OPEN').length;
    const ended = end < (await this.clock.today());
    return {
      financialYear: { id: fy.id, code: fy.code, startDate: iso(fy.start_date), endDate: end, status: fy.status },
      checks: {
        ended,
        periodsOpen,
        previousOpen: previousOpen?.code ?? null,
        nextYear: next?.code ?? null,
        surplusAccount: surplusMapping[0] ?? null,
        pendingManualVouchers,
        ledgerBalanced,
      },
      canClose: fy.status === 'OPEN' && ended && periodsOpen === 0 && !previousOpen && !!surplusMapping[0] && ledgerBalanced,
      closing,
    };
  }

  /** Create the next year if needed, resolve the surplus account and run the closing routine in `tx`. */
  private async run(tx: Tx, financialYearId: string, userId: string, approvalId: string | null): Promise<CloseResult> {
    const fy = await tx.financialYear.findUnique({ where: { id: financialYearId } });
    if (!fy) throw notFound('financialYear');
    const nextStart = addDaysIso(iso(fy.end_date), 1);
    let next = await tx.financialYear.findUnique({ where: { start_date: toDbDate(nextStart) } });
    if (!next) {
      const society = await tx.society.findFirstOrThrow();
      try {
        next = await createFinancialYear(tx, { societyId: society.id, startDate: nextStart, fyStartMonth: society.fy_start_month, createdBy: userId });
      } catch (e) {
        const code = (e as { code?: string }).code;
        if (code === 'FINANCIAL_YEAR_OVERLAP' || code === 'VALIDATION_FAILED') throw new AppError('FY_NEXT_MISSING', HttpStatus.CONFLICT);
        throw e;
      }
    }
    const surplusId = await this.posting.resolveAccount(tx, 'FY_CLOSING', null, 'SURPLUS', iso(fy.end_date));
    const rows = await tx.$queryRaw<{ r: CloseResult }[]>`
      SELECT cssl_sp_close_financial_year(${fy.id}::uuid, ${next.id}::uuid, ${surplusId}::uuid, ${userId}::uuid, ${approvalId}::uuid) AS r`;
    return rows[0].r;
  }

  private async describe(tx: Tx, financialYearId: string, result: CloseResult) {
    const vouchers = await tx.voucher.findMany({
      where: { source_type: 'FY_CLOSING', source_id: financialYearId },
      include: { lines: { orderBy: { line_no: 'asc' } } },
      orderBy: { voucher_no: 'asc' },
    });
    const accounts = await tx.ledgerAccount.findMany({
      where: { id: { in: [...new Set(vouchers.flatMap((v) => v.lines.map((l) => l.account_id)))] } },
      select: { id: true, code: true, name: true, name_gu: true },
    });
    const branches = await tx.branch.findMany({ where: { id: { in: vouchers.map((v) => v.branch_id) } }, select: { id: true, code: true, name: true, name_gu: true } });
    const acc = new Map(accounts.map((a) => [a.id, a]));
    const br = new Map(branches.map((b) => [b.id, b]));
    return {
      ...result,
      vouchers: vouchers.map((v) => ({
        id: v.id, voucherNo: v.voucher_no, valueDate: iso(v.value_date), totalAmount: v.total_amount, branch: br.get(v.branch_id) ?? null,
        lines: v.lines.map((l) => ({ lineNo: l.line_no, drCr: l.dr_cr, amount: l.amount, account: acc.get(l.account_id) ?? null })),
      })),
    };
  }

  /** What the close would post, computed by the real routine in a rolled-back transaction. */
  async preview(p: Principal, id: string) {
    this.access.assert(p, PERM);
    await this.year(id);
    try {
      await this.prisma.tx(async (tx) => {
        const result = await this.run(tx, id, p.userId, null);
        throw new PreviewRollback(await this.describe(tx, id, result));
      }, { timeout: 120_000 });
    } catch (e) {
      if (e instanceof PreviewRollback) return { preview: true, ...(e.result as object) };
      throw e;
    }
    throw new AppError('INTERNAL', HttpStatus.INTERNAL_SERVER_ERROR);
  }

  /** Submit the close for approval (FY_CLOSING). The preview figures go into the request for the checker. */
  async requestClose(p: Principal, id: string, remarks?: string | null) {
    this.access.assert(p, PERM);
    const fy = await this.year(id);
    if (fy.status !== 'OPEN') throw new AppError('FINANCIAL_YEAR_CLOSED', HttpStatus.CONFLICT);
    // A year is closed only after its last day (business date in the society's timezone).
    if (iso(fy.end_date) >= (await this.clock.today())) throw new AppError('FY_NOT_ENDED', HttpStatus.UNPROCESSABLE_ENTITY, { endDate: iso(fy.end_date) });
    const preview = (await this.preview(p, id)) as unknown as CloseResult & { vouchers: unknown[] };
    return this.prisma.tx((tx) =>
      this.approvals.submit(tx, p, {
        actionCode: 'FY_CLOSING',
        entityType: 'FINANCIAL_YEAR',
        entityId: id,
        payload: { financialYearId: id },
        summary: { financialYear: fy.code, netSurplus: preview.netSurplus, voucherCount: preview.voucherCount, carriedForward: preview.carriedForward },
        remarks: remarks ?? null,
      }),
    );
  }

  async result(p: Principal, id: string) {
    this.access.assert(p, 'financialYears.view');
    const closing = await this.prisma.financialYearClosing.findUnique({ where: { financial_year_id: id } });
    if (!closing || closing.status !== 'COMPLETED') throw notFound('closing');
    return this.prisma.tx((tx) =>
      this.describe(tx, id, {
        closingId: closing.id, netSurplus: closing.net_surplus.toFixed(2), voucherCount: closing.voucher_count, voucherIds: [], carriedForward: 0,
      }),
    );
  }

  /** Balances carried forward into a year, with a check against the ledger (the view must be empty). */
  async openingBalances(p: Principal, id: string) {
    this.access.assert(p, 'accounting.books.view');
    await this.year(id);
    const rows = await this.prisma.$queryRaw<{ account_id: string; code: string; name: string; name_gu: string | null; nature: string; branch_id: string; branch_code: string; balance: Prisma.Decimal }[]>`
      SELECT ob.account_id, a.code, a.name, a.name_gu, a.nature::text AS nature, ob.branch_id, b.code AS branch_code, ob.balance
        FROM cssl_fy_opening_balances ob
        JOIN cssl_chart_of_accounts a ON a.id = ob.account_id
        JOIN cssl_branches b ON b.id = ob.branch_id
       WHERE ob.financial_year_id = ${id}::uuid
       ORDER BY b.code, a.code`;
    const [m] = await this.prisma.$queryRaw<{ n: bigint }[]>`SELECT COUNT(*) AS n FROM cssl_vw_fy_opening_balance_mismatches WHERE financial_year_id = ${id}::uuid`;
    return { rows, mismatches: Number(m?.n ?? 0) };
  }
}
