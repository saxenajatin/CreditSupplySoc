import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import Decimal from 'decimal.js';
import { addDaysIso, toDbDate } from '@cssl/database';
import { PrismaService } from '../../prisma/prisma.service';
import { AppError, notFound } from '../../common/errors';
import { Principal } from '../rbac/principal';
import { AccessService } from '../rbac/access.service';

const PERM = 'accounting.books.view';

/** Prisma returns NUMERIC as its own Decimal; convert at the boundary (rules §3). */
const dec = (v: Prisma.Decimal | Decimal | string | number | null | undefined) => new Decimal(v === null || v === undefined ? 0 : v.toString());
const money = (v: Decimal) => v.toFixed(2);
/** Debit-positive balance split into the debit / credit column. */
const split = (bal: Decimal) => ({ dr: money(bal.gt(0) ? bal : new Decimal(0)), cr: money(bal.lt(0) ? bal.neg() : new Decimal(0)) });

export interface AccountRow {
  account_id: string; code: string; name: string; name_gu: string | null; nature: string;
  group_id: string; group_code: string; group_name: string; group_name_gu: string | null; sort_order: number;
}

/**
 * Books of account and financial statements, read straight from the ledger (rules §5.9). Every query is limited
 * to the branches the user may see for `accounting.books.view`; a selected branch is checked explicitly.
 * Statements are a configurable template, subject to review by the society's auditor and legal advisor.
 */
@Injectable()
export class BooksService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
  ) {}

  /** SQL condition restricting `column` to the requested / permitted branches. */
  private branchSql(p: Principal, branchId: string | null | undefined, column: string): Prisma.Sql {
    const col = Prisma.raw(column);
    if (branchId) {
      this.access.assert(p, PERM, { branchId });
      return Prisma.sql`${col} = ${branchId}::uuid`;
    }
    const scope = p.branchScope(PERM);
    if (scope === '*') return Prisma.sql`TRUE`;
    if (!scope.length) return Prisma.sql`FALSE`;
    return Prisma.sql`${col} IN (${Prisma.join(scope.map((b) => Prisma.sql`${b}::uuid`))})`;
  }

  private group<T extends AccountRow>(rows: T[], amount: (r: T) => Decimal) {
    const groups = new Map<string, { groupId: string; code: string; name: string; nameGu: string | null; sortOrder: number; total: Decimal; accounts: (T & { amount: string })[] }>();
    for (const r of rows) {
      const g = groups.get(r.group_id) ?? { groupId: r.group_id, code: r.group_code, name: r.group_name, nameGu: r.group_name_gu, sortOrder: r.sort_order, total: new Decimal(0), accounts: [] };
      g.total = g.total.plus(amount(r));
      g.accounts.push({ ...r, amount: money(amount(r)) });
      groups.set(r.group_id, g);
    }
    return [...groups.values()].sort((a, b) => a.sortOrder - b.sortOrder || a.code.localeCompare(b.code)).map((g) => ({ ...g, total: money(g.total) }));
  }

  // ── Trial balance ─────────────────────────────────────────────────────────
  async trialBalance(p: Principal, q: { from: string; to: string; branchId?: string | null }) {
    const branch = this.branchSql(p, q.branchId, 'le.branch_id');
    const rows = await this.prisma.$queryRaw<(AccountRow & { opening: Prisma.Decimal; debit: Prisma.Decimal; credit: Prisma.Decimal })[]>`
      SELECT a.id AS account_id, a.code, a.name, a.name_gu, a.nature::text AS nature,
             g.id AS group_id, g.code AS group_code, g.name AS group_name, g.name_gu AS group_name_gu, g.sort_order,
             COALESCE(SUM(le.debit - le.credit) FILTER (WHERE le.value_date < ${q.from}::date), 0) AS opening,
             COALESCE(SUM(le.debit) FILTER (WHERE le.value_date >= ${q.from}::date), 0) AS debit,
             COALESCE(SUM(le.credit) FILTER (WHERE le.value_date >= ${q.from}::date), 0) AS credit
        FROM cssl_ledger_entries le
        JOIN cssl_chart_of_accounts a ON a.id = le.account_id
        JOIN cssl_account_groups g ON g.id = a.group_id
       WHERE le.value_date <= ${q.to}::date AND ${branch}
       GROUP BY a.id, g.id
      HAVING COALESCE(SUM(le.debit - le.credit) FILTER (WHERE le.value_date < ${q.from}::date), 0) <> 0
          OR COALESCE(SUM(le.debit + le.credit) FILTER (WHERE le.value_date >= ${q.from}::date), 0) <> 0
       ORDER BY g.sort_order, a.code`;

    const t = { openingDr: new Decimal(0), openingCr: new Decimal(0), debit: new Decimal(0), credit: new Decimal(0), closingDr: new Decimal(0), closingCr: new Decimal(0) };
    const data = rows.map((r) => {
      const opening = dec(r.opening);
      const closing = opening.plus(dec(r.debit)).minus(dec(r.credit));
      const o = split(opening);
      const c = split(closing);
      t.openingDr = t.openingDr.plus(o.dr); t.openingCr = t.openingCr.plus(o.cr);
      t.debit = t.debit.plus(dec(r.debit)); t.credit = t.credit.plus(dec(r.credit));
      t.closingDr = t.closingDr.plus(c.dr); t.closingCr = t.closingCr.plus(c.cr);
      return {
        accountId: r.account_id, code: r.code, name: r.name, nameGu: r.name_gu, nature: r.nature,
        groupCode: r.group_code, groupName: r.group_name, groupNameGu: r.group_name_gu,
        openingDr: o.dr, openingCr: o.cr, debit: money(dec(r.debit)), credit: money(dec(r.credit)), closingDr: c.dr, closingCr: c.cr,
      };
    });
    const totals = Object.fromEntries(Object.entries(t).map(([k, v]) => [k, money(v)])) as Record<keyof typeof t, string>;
    const balanced = t.openingDr.eq(t.openingCr) && t.debit.eq(t.credit) && t.closingDr.eq(t.closingCr);
    return { from: q.from, to: q.to, branchId: q.branchId ?? null, rows: data, totals, balanced };
  }

  // ── Income and expenditure (profit and loss) ──────────────────────────────
  /** Movements of the period; the year-end closing vouchers are left out so a closed year still shows its result. */
  async profitAndLoss(p: Principal, q: { from: string; to: string; branchId?: string | null }) {
    const branch = this.branchSql(p, q.branchId, 'le.branch_id');
    const rows = await this.prisma.$queryRaw<(AccountRow & { net: Prisma.Decimal })[]>`
      SELECT a.id AS account_id, a.code, a.name, a.name_gu, a.nature::text AS nature,
             g.id AS group_id, g.code AS group_code, g.name AS group_name, g.name_gu AS group_name_gu, g.sort_order,
             SUM(le.credit - le.debit) AS net
        FROM cssl_ledger_entries le
        JOIN cssl_accounting_vouchers v ON v.id = le.voucher_id
        JOIN cssl_chart_of_accounts a ON a.id = le.account_id
        JOIN cssl_account_groups g ON g.id = a.group_id
       WHERE a.nature IN ('INCOME', 'EXPENSE')
         AND le.value_date BETWEEN ${q.from}::date AND ${q.to}::date
         AND v.source_type <> 'FY_CLOSING'
         AND ${branch}
       GROUP BY a.id, g.id
      HAVING SUM(le.credit - le.debit) <> 0
       ORDER BY g.sort_order, a.code`;
    const income = this.group(rows.filter((r) => r.nature === 'INCOME'), (r) => dec(r.net));
    const expenditure = this.group(rows.filter((r) => r.nature === 'EXPENSE'), (r) => dec(r.net).neg());
    const totalIncome = rows.filter((r) => r.nature === 'INCOME').reduce((s, r) => s.plus(dec(r.net)), new Decimal(0));
    const totalExpenditure = rows.filter((r) => r.nature === 'EXPENSE').reduce((s, r) => s.minus(dec(r.net)), new Decimal(0));
    return {
      from: q.from, to: q.to, branchId: q.branchId ?? null,
      income, expenditure,
      totalIncome: money(totalIncome), totalExpenditure: money(totalExpenditure),
      /** Positive = surplus (net profit), negative = deficit. */
      surplus: money(totalIncome.minus(totalExpenditure)),
    };
  }

  // ── Balance sheet ─────────────────────────────────────────────────────────
  /** Cumulative balances as of a date; income and expenditure not yet closed appear as the current surplus. */
  async balanceSheet(p: Principal, q: { asOf: string; branchId?: string | null }) {
    const branch = this.branchSql(p, q.branchId, 'le.branch_id');
    const rows = await this.prisma.$queryRaw<(AccountRow & { balance: Prisma.Decimal })[]>`
      SELECT a.id AS account_id, a.code, a.name, a.name_gu, a.nature::text AS nature,
             g.id AS group_id, g.code AS group_code, g.name AS group_name, g.name_gu AS group_name_gu, g.sort_order,
             SUM(le.debit - le.credit) AS balance
        FROM cssl_ledger_entries le
        JOIN cssl_chart_of_accounts a ON a.id = le.account_id
        JOIN cssl_account_groups g ON g.id = a.group_id
       WHERE le.value_date <= ${q.asOf}::date AND ${branch}
       GROUP BY a.id, g.id
      HAVING SUM(le.debit - le.credit) <> 0
       ORDER BY g.sort_order, a.code`;
    const of = (n: string) => rows.filter((r) => r.nature === n);
    const assets = of('ASSET');
    const liabilities = of('LIABILITY');
    const equity = of('EQUITY');
    const plBalance = [...of('INCOME'), ...of('EXPENSE')].reduce((s, r) => s.plus(dec(r.balance)), new Decimal(0));
    const surplus = plBalance.neg();
    const totalAssets = assets.reduce((s, r) => s.plus(dec(r.balance)), new Decimal(0));
    const totalLiabilities = liabilities.reduce((s, r) => s.minus(dec(r.balance)), new Decimal(0));
    const totalEquity = equity.reduce((s, r) => s.minus(dec(r.balance)), new Decimal(0)).plus(surplus);
    return {
      asOf: q.asOf, branchId: q.branchId ?? null,
      assets: this.group(assets, (r) => dec(r.balance)),
      liabilities: this.group(liabilities, (r) => dec(r.balance).neg()),
      equity: this.group(equity, (r) => dec(r.balance).neg()),
      currentSurplus: money(surplus),
      totalAssets: money(totalAssets),
      totalLiabilities: money(totalLiabilities),
      totalEquity: money(totalEquity),
      totalLiabilitiesAndEquity: money(totalLiabilities.plus(totalEquity)),
      balanced: totalAssets.eq(totalLiabilities.plus(totalEquity)),
    };
  }

  // ── Cash flow (direct method) ─────────────────────────────────────────────
  /**
   * Every voucher that moves cash or bank money is attributed to its other lines: a credit to a non-cash account is
   * an inflow, a debit an outflow. Because each voucher balances, inflows − outflows equals the change in cash and
   * bank balances exactly. Sections come from the account group's configurable cash-flow category.
   */
  async cashFlow(p: Principal, q: { from: string; to: string; branchId?: string | null }) {
    const branch = this.branchSql(p, q.branchId, 'le.branch_id');
    const rows = await this.prisma.$queryRaw<{ category: string; group_id: string; group_code: string; group_name: string; group_name_gu: string | null; sort_order: number; inflow: Prisma.Decimal; outflow: Prisma.Decimal }[]>`
      WITH cash_vouchers AS (
        SELECT DISTINCT le.voucher_id
          FROM cssl_ledger_entries le
          JOIN cssl_chart_of_accounts a ON a.id = le.account_id
         WHERE (a.is_cash OR a.is_bank)
           AND le.value_date BETWEEN ${q.from}::date AND ${q.to}::date
           AND ${branch}
      )
      SELECT g.cash_flow_category::text AS category, g.id AS group_id, g.code AS group_code, g.name AS group_name,
             g.name_gu AS group_name_gu, g.sort_order,
             SUM(le.credit) AS inflow, SUM(le.debit) AS outflow
        FROM cssl_ledger_entries le
        JOIN cash_vouchers cv ON cv.voucher_id = le.voucher_id
        JOIN cssl_chart_of_accounts a ON a.id = le.account_id AND NOT (a.is_cash OR a.is_bank)
        JOIN cssl_account_groups g ON g.id = a.group_id
       GROUP BY g.id
       ORDER BY g.sort_order, g.code`;
    const cashBalance = async (before: string) => {
      const r = await this.prisma.$queryRaw<{ b: Prisma.Decimal | null }[]>`
        SELECT SUM(le.debit - le.credit) AS b
          FROM cssl_ledger_entries le
          JOIN cssl_chart_of_accounts a ON a.id = le.account_id
         WHERE (a.is_cash OR a.is_bank) AND le.value_date < ${before}::date AND ${branch}`;
      return dec(r[0]?.b);
    };
    const opening = await cashBalance(q.from);
    const closing = await cashBalance(addDaysIso(q.to, 1));
    const sections = (['OPERATING', 'INVESTING', 'FINANCING'] as const).map((category) => {
      const items = rows.filter((r) => r.category === category);
      const inflow = items.reduce((s, r) => s.plus(dec(r.inflow)), new Decimal(0));
      const outflow = items.reduce((s, r) => s.plus(dec(r.outflow)), new Decimal(0));
      return {
        category,
        items: items.map((r) => ({
          groupId: r.group_id, code: r.group_code, name: r.group_name, nameGu: r.group_name_gu,
          inflow: money(dec(r.inflow)), outflow: money(dec(r.outflow)), net: money(dec(r.inflow).minus(dec(r.outflow))),
        })),
        inflow: money(inflow), outflow: money(outflow), net: money(inflow.minus(outflow)),
      };
    });
    const net = sections.reduce((s, x) => s.plus(x.net), new Decimal(0));
    return {
      from: q.from, to: q.to, branchId: q.branchId ?? null,
      openingCash: money(opening), sections, netChange: money(net), closingCash: money(closing),
      reconciles: opening.plus(net).eq(closing),
    };
  }

  // ── Day book ──────────────────────────────────────────────────────────────
  async dayBook(p: Principal, q: { from: string; to: string; branchId?: string | null; page: number; pageSize: number }) {
    if (q.branchId) this.access.assert(p, PERM, { branchId: q.branchId });
    const where: Prisma.VoucherWhereInput = {
      ...this.access.branchFilter(p, PERM),
      ...(q.branchId ? { branch_id: q.branchId } : {}),
      value_date: { gte: toDbDate(q.from), lte: toDbDate(q.to) },
    };
    const [vouchers, total, sum] = await Promise.all([
      this.prisma.voucher.findMany({
        where, orderBy: [{ value_date: 'asc' }, { posted_at: 'asc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize,
        include: { lines: { orderBy: { line_no: 'asc' } } },
      }),
      this.prisma.voucher.count({ where }),
      this.prisma.voucher.aggregate({ where, _sum: { total_amount: true } }),
    ]);
    const accounts = await this.prisma.ledgerAccount.findMany({
      where: { id: { in: [...new Set(vouchers.flatMap((v) => v.lines.map((l) => l.account_id)))] } },
      select: { id: true, code: true, name: true, name_gu: true },
    });
    const byId = new Map(accounts.map((a) => [a.id, a]));
    return {
      data: vouchers.map((v) => ({ ...v, lines: v.lines.map((l) => ({ ...l, account: byId.get(l.account_id) ?? null })) })),
      total, page: q.page, pageSize: q.pageSize,
      totalAmount: money(dec(sum._sum.total_amount)),
    };
  }

  // ── Ledgers: general ledger account, cash book, bank book ─────────────────
  async ledger(p: Principal, q: { book: 'ACCOUNT' | 'CASH' | 'BANK'; accountId?: string | null; bankAccountId?: string | null; from: string; to: string; branchId?: string | null; page: number; pageSize: number }) {
    let accountIds: string[];
    let title: { code: string; name: string; nameGu: string | null } | null = null;
    let branchId = q.branchId ?? null;
    if (q.book === 'ACCOUNT') {
      const a = await this.prisma.ledgerAccount.findUnique({ where: { id: q.accountId! } });
      if (!a) throw notFound('account');
      accountIds = [a.id];
      title = { code: a.code, name: a.name, nameGu: a.name_gu };
    } else if (q.book === 'CASH') {
      accountIds = (await this.prisma.ledgerAccount.findMany({ where: { is_cash: true }, select: { id: true } })).map((a) => a.id);
    } else {
      const bank = await this.prisma.bankAccount.findUnique({ where: { id: q.bankAccountId! } });
      if (!bank) throw notFound('bankAccount');
      // A bank account belongs to one branch: its book is that branch's.
      branchId = bank.branch_id;
      accountIds = [bank.gl_account_id];
      title = { code: bank.account_no, name: bank.bank_name, nameGu: null };
    }
    if (!accountIds.length) throw new AppError('ACCOUNT_NOT_FOUND', HttpStatus.NOT_FOUND);
    const branch = this.branchSql(p, branchId, 'le.branch_id');
    const accounts = Prisma.join(accountIds.map((id) => Prisma.sql`${id}::uuid`));

    const [openingRow] = await this.prisma.$queryRaw<{ b: Prisma.Decimal | null }[]>`
      SELECT SUM(le.debit - le.credit) AS b FROM cssl_ledger_entries le
       WHERE le.account_id IN (${accounts}) AND le.value_date < ${q.from}::date AND ${branch}`;
    const [totalsRow] = await this.prisma.$queryRaw<{ debit: Prisma.Decimal | null; credit: Prisma.Decimal | null; n: bigint }[]>`
      SELECT SUM(le.debit) AS debit, SUM(le.credit) AS credit, COUNT(*) AS n FROM cssl_ledger_entries le
       WHERE le.account_id IN (${accounts}) AND le.value_date BETWEEN ${q.from}::date AND ${q.to}::date AND ${branch}`;
    const entries = await this.prisma.$queryRaw<{
      id: string; value_date: Date; posted_at: Date; debit: Prisma.Decimal; credit: Prisma.Decimal; running: Prisma.Decimal;
      voucher_id: string; voucher_no: string; voucher_type: string; narration: string; line_narration: string | null;
      account_id: string; member_id: string | null; branch_id: string; counter_accounts: { code: string; name: string; nameGu: string | null }[] | null;
    }[]>`
      WITH e AS (
        SELECT le.id, le.value_date, le.posted_at, le.debit, le.credit, le.voucher_id, le.voucher_line_id, le.account_id, le.member_id, le.branch_id,
               SUM(le.debit - le.credit) OVER (ORDER BY le.value_date, le.posted_at, le.id ROWS UNBOUNDED PRECEDING) AS running
          FROM cssl_ledger_entries le
         WHERE le.account_id IN (${accounts}) AND le.value_date BETWEEN ${q.from}::date AND ${q.to}::date AND ${branch}
      )
      SELECT e.*, v.voucher_no, v.voucher_type::text AS voucher_type, v.narration, vl.narration AS line_narration,
             (SELECT jsonb_agg(DISTINCT jsonb_build_object('code', a2.code, 'name', a2.name, 'nameGu', a2.name_gu))
                FROM cssl_accounting_voucher_lines vl2
                JOIN cssl_chart_of_accounts a2 ON a2.id = vl2.account_id
               WHERE vl2.voucher_id = e.voucher_id AND vl2.account_id NOT IN (${accounts})) AS counter_accounts
        FROM e
        JOIN cssl_accounting_vouchers v ON v.id = e.voucher_id
        JOIN cssl_accounting_voucher_lines vl ON vl.id = e.voucher_line_id
       ORDER BY e.value_date, e.posted_at, e.id
       LIMIT ${q.pageSize} OFFSET ${(q.page - 1) * q.pageSize}`;

    const opening = dec(openingRow?.b);
    const debit = dec(totalsRow?.debit);
    const credit = dec(totalsRow?.credit);
    return {
      book: q.book, account: title, branchId, from: q.from, to: q.to,
      opening: money(opening), debit: money(debit), credit: money(credit), closing: money(opening.plus(debit).minus(credit)),
      data: entries.map((e) => ({
        id: e.id, valueDate: e.value_date.toISOString().slice(0, 10), postedAt: e.posted_at, voucherId: e.voucher_id, voucherNo: e.voucher_no,
        voucherType: e.voucher_type, narration: e.line_narration ?? e.narration, memberId: e.member_id, branchId: e.branch_id,
        counterAccounts: e.counter_accounts ?? [],
        debit: money(dec(e.debit)), credit: money(dec(e.credit)), balance: money(opening.plus(dec(e.running))),
      })),
      total: Number(totalsRow?.n ?? 0), page: q.page, pageSize: q.pageSize,
    };
  }
}
