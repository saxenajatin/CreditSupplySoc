import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma, ReportTemplate } from '@prisma/client';
import Decimal from 'decimal.js';
import type { ReportRow } from '@cssl/shared-types';
import { reportTemplateLineSchema, type ReportTemplateInput, type ReportTemplateLine } from '@cssl/shared-validation';
import { PrismaService } from '../../prisma/prisma.service';
import { AppError, notFound } from '../../common/errors';
import { Principal } from '../rbac/principal';
import { col, dec, loc, money, ReportData, STYLE } from './report-model';

const PERM = 'accounting.books.view';

/**
 * Configurable report templates: a configurable template, subject to review by the society's auditor and legal
 * advisor. Each line adds up the ledger balances of account groups (with their sub-groups) and accounts; total lines
 * add or subtract earlier lines. The system never decides what a line means, it only adds up the ledger.
 */
@Injectable()
export class ReportTemplatesService {
  constructor(private readonly prisma: PrismaService) {}

  list() {
    return this.prisma.reportTemplate.findMany({ orderBy: [{ status: 'asc' }, { code: 'asc' }] });
  }

  async get(id: string) {
    const t = await this.prisma.reportTemplate.findUnique({ where: { id } });
    if (!t) throw notFound('reportTemplate');
    return t;
  }

  /** Every group and account code a template names must exist in the chart of accounts. */
  private async assertCodes(lines: ReportTemplateLine[]) {
    const groupCodes = [...new Set(lines.flatMap((l) => l.groupCodes))];
    const accountCodes = [...new Set(lines.flatMap((l) => l.accountCodes))];
    const [groups, accounts] = await Promise.all([
      this.prisma.accountGroup.findMany({ where: { code: { in: groupCodes } }, select: { code: true } }),
      this.prisma.ledgerAccount.findMany({ where: { code: { in: accountCodes } }, select: { code: true } }),
    ]);
    const known = new Set([...groups.map((g) => g.code), ...accounts.map((a) => a.code)]);
    const missing = [...groupCodes, ...accountCodes].find((c) => !known.has(c));
    if (missing) throw new AppError('REPORT_TEMPLATE_UNKNOWN_CODE', 422, { code: missing });
  }

  async create(p: Principal, dto: ReportTemplateInput) {
    await this.assertCodes(dto.lines);
    try {
      return await this.prisma.reportTemplate.create({
        data: {
          code: dto.code, name: dto.name, name_gu: dto.nameGu ?? null, description: dto.description ?? null, basis: dto.basis,
          lines: dto.lines as unknown as Prisma.InputJsonValue, created_by: p.userId, updated_by: p.userId,
        },
      });
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') throw new AppError('REPORT_TEMPLATE_EXISTS', HttpStatus.CONFLICT, { code: dto.code });
      throw e;
    }
  }

  /** The code is fixed once created (it names the report); everything else may change and the version goes up. */
  async update(p: Principal, id: string, dto: ReportTemplateInput) {
    const t = await this.get(id);
    if (dto.code !== t.code) throw new AppError('VALIDATION_FAILED', 422, { field: 'code' });
    await this.assertCodes(dto.lines);
    return this.prisma.reportTemplate.update({
      where: { id },
      data: {
        name: dto.name, name_gu: dto.nameGu ?? null, description: dto.description ?? null, basis: dto.basis,
        lines: dto.lines as unknown as Prisma.InputJsonValue, version: { increment: 1 }, updated_by: p.userId,
      },
    });
  }

  async setStatus(p: Principal, id: string, status: 'ACTIVE' | 'INACTIVE') {
    await this.get(id);
    return this.prisma.reportTemplate.update({ where: { id }, data: { status, updated_by: p.userId } });
  }

  private branchSql(p: Principal, branchId: string | null | undefined): Prisma.Sql {
    if (branchId) return Prisma.sql`le.branch_id = ${branchId}::uuid`;
    const scope = p.branchScope(PERM);
    if (scope === '*') return Prisma.sql`TRUE`;
    if (!scope.length) return Prisma.sql`FALSE`;
    return Prisma.sql`le.branch_id IN (${Prisma.join(scope.map((b) => Prisma.sql`${b}::uuid`))})`;
  }

  /**
   * BALANCE templates add up balances as of `asOf`; MOVEMENT templates the movement between `from` and `to`, leaving
   * out year-end closing vouchers (as the income and expenditure statement does).
   */
  async evaluate(p: Principal, t: ReportTemplate, q: { asOf: string; from?: string | null; to?: string | null; branchId?: string | null }): Promise<ReportData> {
    const lines = (t.lines as unknown[]).map((l) => reportTemplateLineSchema.parse(l));
    const branch = this.branchSql(p, q.branchId);
    const balances = t.basis === 'BALANCE'
      ? await this.prisma.$queryRaw<{ account_id: string; net: string }[]>`
          SELECT le.account_id, SUM(le.debit - le.credit)::text AS net FROM cssl_ledger_entries le
           WHERE le.value_date <= ${q.asOf}::date AND ${branch} GROUP BY le.account_id`
      : await this.prisma.$queryRaw<{ account_id: string; net: string }[]>`
          SELECT le.account_id, SUM(le.debit - le.credit)::text AS net FROM cssl_ledger_entries le
            JOIN cssl_accounting_vouchers v ON v.id = le.voucher_id
           WHERE le.value_date BETWEEN ${q.from}::date AND ${q.to}::date AND v.source_type <> 'FY_CLOSING' AND ${branch}
           GROUP BY le.account_id`;
    const net = new Map(balances.map((b) => [b.account_id, dec(b.net)]));

    const [groups, accounts] = await Promise.all([
      this.prisma.accountGroup.findMany({ select: { id: true, code: true, parent_id: true } }),
      this.prisma.ledgerAccount.findMany({ select: { id: true, code: true, group_id: true } }),
    ]);
    const groupById = new Map(groups.map((g) => [g.id, g]));
    /** Codes of a group and all its ancestors. */
    const lineage = (groupId: string) => {
      const codes: string[] = [];
      for (let g = groupById.get(groupId); g; g = g.parent_id ? groupById.get(g.parent_id) : undefined) codes.push(g.code);
      return codes;
    };
    const accountLineage = new Map(accounts.map((a) => [a.id, { code: a.code, groups: lineage(a.group_id) }]));

    const values = new Map<string, Decimal>();
    const rows: ReportRow[] = [];
    for (const l of lines) {
      const label = loc(l.label, l.labelGu ?? null);
      if (l.type === 'HEADING') {
        rows.push({ [STYLE]: 'heading', line: label, amount: null });
        continue;
      }
      let v = new Decimal(0);
      if (l.type === 'LINE') {
        for (const [id, a] of accountLineage) {
          if (!l.accountCodes.includes(a.code) && !a.groups.some((g) => l.groupCodes.includes(g))) continue;
          const n = net.get(id);
          if (n) v = v.plus(l.side === 'DEBIT' ? n : n.neg());
        }
      } else {
        for (const ref of l.totalOf) v = ref.startsWith('-') ? v.minus(values.get(ref.slice(1)) ?? 0) : v.plus(values.get(ref) ?? 0);
      }
      values.set(l.key, v);
      rows.push({ ...(l.type === 'TOTAL' ? { [STYLE]: 'total' } : {}), line: label, amount: money(v) });
    }
    return {
      columns: [col('line', 'reports:col.particulars', 'text'), col('amount', 'reports:col.amount', 'money')],
      rows,
      totals: null,
      params: { template: `${t.code} v${t.version}` },
      notes: ['reports:notes.template'],
    };
  }
}
