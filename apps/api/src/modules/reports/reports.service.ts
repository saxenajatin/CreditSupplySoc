import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import Decimal from 'decimal.js';
import type { ReportDefinitionInfo, ReportResult, ReportRow } from '@cssl/shared-types';
import type { ReportQuery } from '@cssl/shared-validation';
import { PrismaService } from '../../prisma/prisma.service';
import { AppError } from '../../common/errors';
import { Principal } from '../rbac/principal';
import { AccessService } from '../rbac/access.service';
import { SocietyClock } from '../society/society-clock.service';
import { BooksService } from '../accounting/books.service';
import { LoansService } from '../loans/loans.service';
import { ReportTemplatesService } from './report-templates.service';
import {
  col, columnTotals, dec, loc, MAX_REPORT_ROWS, money, ReportData, ReportDefinition, STYLE, tk,
} from './report-model';

type Q = ReportQuery & { asOf: string };
type Raw = Record<string, string | null>;

const MEMBER_STATUSES = ['PENDING_APPROVAL', 'ACTIVE', 'SUSPENDED', 'TRANSFERRED', 'CLOSED', 'DECEASED'];
const SAVINGS_STATUSES = ['ACTIVE', 'FROZEN', 'CLOSED'];
const RD_FD_STATUSES = ['ACTIVE', 'MATURED', 'CLOSED'];
const LOAN_STATUSES = ['ACTIVE', 'CLOSED'];
const COLLECTION_STATUSES = ['PENDING_VERIFICATION', 'POSTED', 'REJECTED'];
const TEMPLATE_PREFIX = 'template:';

/**
 * Registers and reports (Phase 17). Every report is one definition: which filters it takes, the module permission it
 * reads under (whose branch scope limits the rows), and a query. Registers are read from the product transaction
 * tables, independently of the ledger, so their totals reconcile against the trial balance (see reports.e2e.test.ts).
 * Statements and configurable templates are a configurable template, subject to review by the society's auditor
 * and legal advisor.
 */
@Injectable()
export class ReportsService {
  private readonly defs: ReportDefinition[];

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly clock: SocietyClock,
    private readonly books: BooksService,
    private readonly loans: LoansService,
    private readonly templates: ReportTemplatesService,
  ) {
    this.defs = this.definitions();
  }

  // ── Catalogue ─────────────────────────────────────────────────────────────
  async catalogue(p: Principal): Promise<ReportDefinitionInfo[]> {
    const fixed = this.defs.filter((d) => p.hasAny(d.permission)).map(({ run: _run, permission: _perm, ...info }) => info);
    if (!p.hasAny('accounting.books.view')) return fixed;
    const templates = await this.prisma.reportTemplate.findMany({ where: { status: 'ACTIVE' }, orderBy: { code: 'asc' } });
    return [
      ...fixed,
      ...templates.map((t): ReportDefinitionInfo => ({
        code: `${TEMPLATE_PREFIX}${t.code}`,
        category: 'templates',
        title: { en: t.name, gu: t.name_gu },
        filters: t.basis === 'BALANCE' ? ['asOf', 'branch'] : ['period', 'branch'],
        required: t.basis === 'BALANCE' ? [] : ['period'],
      })),
    ];
  }

  async run(p: Principal, code: string, query: ReportQuery): Promise<ReportResult> {
    const today = await this.clock.today();
    if (code.startsWith(TEMPLATE_PREFIX)) {
      this.access.assert(p, 'accounting.books.view', query.branchId ? { branchId: query.branchId } : {});
      const t = await this.prisma.reportTemplate.findUnique({ where: { code: code.slice(TEMPLATE_PREFIX.length) } });
      if (!t || t.status !== 'ACTIVE') throw new AppError('REPORT_NOT_FOUND', HttpStatus.NOT_FOUND);
      if (t.basis === 'MOVEMENT' && (!query.from || !query.to)) throw new AppError('REPORT_FILTER_REQUIRED', 422, { filter: 'period' });
      const data = await this.templates.evaluate(p, t, { asOf: query.asOf ?? today, from: query.from, to: query.to, branchId: query.branchId });
      return { code, title: { en: t.name, gu: t.name_gu }, ...this.finish(data, { ...query, asOf: query.asOf ?? today }, t.basis === 'BALANCE' ? ['asOf', 'branch'] : ['period', 'branch']) };
    }
    const def = this.defs.find((d) => d.code === code);
    if (!def) throw new AppError('REPORT_NOT_FOUND', HttpStatus.NOT_FOUND);
    this.access.assert(p, def.permission, query.branchId ? { branchId: query.branchId } : {});
    for (const f of def.required) {
      if (f === 'period' && (!query.from || !query.to)) throw new AppError('REPORT_FILTER_REQUIRED', 422, { filter: f });
      if (f === 'account' && !query.accountId) throw new AppError('REPORT_FILTER_REQUIRED', 422, { filter: f });
    }
    if (query.status && def.statuses && !def.statuses.includes(query.status)) throw new AppError('VALIDATION_FAILED', 422, { field: 'status' });
    const q: Q = { ...query, asOf: query.asOf ?? today };
    const data = await def.run(p, q);
    if (data.rows.length > MAX_REPORT_ROWS) throw new AppError('REPORT_TOO_LARGE', 422, { max: MAX_REPORT_ROWS });
    return { code, title: def.title, ...this.finish(data, q, def.filters, def.statusKeys) };
  }

  /** Applied filters, columns, rows, totals and notes of a report run. */
  private finish(data: ReportData, q: Q, filters: string[], statusKeys?: string): Omit<ReportResult, 'code' | 'title'> {
    const params: Record<string, string | null> = {};
    if (filters.includes('period')) Object.assign(params, { from: q.from ?? null, to: q.to ?? null });
    if (filters.includes('asOf')) params.asOf = q.asOf;
    for (const [f, k] of [['branch', 'branchId'], ['agent', 'agentId'], ['member', 'memberId'], ['account', 'accountId'], ['product', 'productId'], ['status', 'status']] as const) {
      if (filters.includes(f)) params[k] = (q[k] as string | undefined) ?? null;
    }
    if (params.status && statusKeys) params.statusLabel = `${statusKeys}.${params.status}`;
    return {
      params: { ...params, ...(data.params ?? {}) },
      columns: data.columns,
      rows: data.rows,
      totals: data.totals === undefined ? columnTotals(data.columns, data.rows) : data.totals,
      notes: data.notes ?? [],
    };
  }

  // ── SQL helpers ───────────────────────────────────────────────────────────
  /** Rows limited to the branches the user may read for `permission` (and to the selected branch, already checked). */
  private branchSql(p: Principal, permission: string, branchId: string | null | undefined, column: string): Prisma.Sql {
    const c = Prisma.raw(column);
    // A selected branch is checked against this permission too (summaries read several modules).
    if (branchId) return p.canInBranch(permission, branchId) ? Prisma.sql`${c} = ${branchId}::uuid` : Prisma.sql`FALSE`;
    const scope = p.branchScope(permission);
    if (scope === '*') return Prisma.sql`TRUE`;
    if (!scope.length) return Prisma.sql`FALSE`;
    return Prisma.sql`${c} IN (${Prisma.join(scope.map((b) => Prisma.sql`${b}::uuid`))})`;
  }

  private eq(column: string, value: string | null | undefined, cast = 'uuid'): Prisma.Sql {
    return value ? Prisma.sql`${Prisma.raw(column)} = ${value}::${Prisma.raw(cast)}` : Prisma.sql`TRUE`;
  }

  /** Accounts allocated to the agent on the date (field collection). */
  private agentSql(type: 'SAVINGS' | 'RD' | 'LOAN', column: string, agentId: string | null | undefined, asOf: string): Prisma.Sql {
    if (!agentId) return Prisma.sql`TRUE`;
    return Prisma.sql`EXISTS (SELECT 1 FROM cssl_agent_allocations al
       WHERE al.account_type = ${type}::cssl_enum_agent_account_type AND al.account_id = ${Prisma.raw(column)} AND al.agent_id = ${agentId}::uuid
         AND al.from_date <= ${asOf}::date AND (al.to_date IS NULL OR al.to_date >= ${asOf}::date))`;
  }

  private member = (r: Raw) => loc(r.full_name, r.full_name_gu);
  private branch = (r: Raw) => loc(r.branch_name, r.branch_name_gu);

  // ── Registers ─────────────────────────────────────────────────────────────
  /** Member register with each member's share holding as of the date (from the share transactions). */
  private async memberRegister(p: Principal, q: Q): Promise<ReportData> {
    const rows = await this.prisma.$queryRaw<Raw[]>`
      SELECT m.member_no, m.full_name, m.full_name_gu, m.member_type::text, m.admission_date::text, m.status::text,
             b.name AS branch_name, b.name_gu AS branch_name_gu,
             COALESCE(s.shares, 0)::text AS shares, COALESCE(s.amount, 0)::text AS amount
        FROM cssl_members m
        JOIN cssl_branches b ON b.id = m.branch_id
        LEFT JOIN (SELECT member_id,
                          SUM(CASE WHEN txn_type = 'REFUND' THEN -share_count ELSE share_count END) AS shares,
                          SUM(CASE WHEN txn_type = 'REFUND' THEN -amount ELSE amount END) AS amount
                     FROM cssl_share_capital WHERE txn_status = 'POSTED' AND value_date <= ${q.asOf}::date
                    GROUP BY member_id) s ON s.member_id = m.id
       WHERE m.member_no IS NOT NULL AND m.admission_date <= ${q.asOf}::date
         AND ${this.branchSql(p, 'members.view', q.branchId, 'm.branch_id')}
         AND ${this.eq('m.id', q.memberId)} AND ${this.eq('m.status', q.status, 'cssl_enum_member_status')}
       ORDER BY m.member_no`;
    return {
      columns: [
        col('memberNo', 'reports:col.memberNo', 'text'), col('name', 'reports:col.name', 'text'), col('branch', 'reports:col.branch', 'text'),
        col('memberType', 'reports:col.memberType', 'text'), col('admissionDate', 'reports:col.admissionDate', 'date'),
        col('status', 'reports:col.status', 'text'), col('shares', 'reports:col.shares', 'int', true), col('shareCapital', 'reports:col.shareCapital', 'money', true),
      ],
      rows: rows.map((r) => ({
        memberNo: r.member_no, name: this.member(r), branch: this.branch(r), memberType: tk(`members:memberTypes.${r.member_type}`),
        admissionDate: r.admission_date, status: tk(`members:statuses.${r.status}`), shares: r.shares, shareCapital: money(dec(r.amount)),
      })),
      notes: ['reports:notes.currentStatus'],
    };
  }

  private async shareRegister(p: Principal, q: Q): Promise<ReportData> {
    const rows = await this.prisma.$queryRaw<Raw[]>`
      SELECT s.value_date::text, s.txn_type::text, s.certificate_no, s.payment_mode::text,
             (CASE WHEN s.txn_type = 'REFUND' THEN -s.share_count ELSE s.share_count END)::text AS shares,
             (CASE WHEN s.txn_type = 'REFUND' THEN -s.amount ELSE s.amount END)::text AS amount,
             m.member_no, m.full_name, m.full_name_gu
        FROM cssl_share_capital s JOIN cssl_members m ON m.id = s.member_id
       WHERE s.txn_status = 'POSTED' AND s.value_date BETWEEN ${q.from}::date AND ${q.to}::date
         AND ${this.branchSql(p, 'members.view', q.branchId, 's.branch_id')} AND ${this.eq('s.member_id', q.memberId)}
       ORDER BY s.value_date, s.created_at`;
    return {
      columns: [
        col('valueDate', 'reports:col.date', 'date'), col('memberNo', 'reports:col.memberNo', 'text'), col('name', 'reports:col.name', 'text'),
        col('txnType', 'reports:col.txnType', 'text'), col('certificateNo', 'reports:col.certificateNo', 'text'),
        col('paymentMode', 'reports:col.paymentMode', 'text'), col('shares', 'reports:col.shares', 'int', true), col('amount', 'reports:col.amount', 'money', true),
      ],
      rows: rows.map((r) => ({
        valueDate: r.value_date, memberNo: r.member_no, name: this.member(r), txnType: tk(`members:txnTypes.${r.txn_type}`),
        certificateNo: r.certificate_no, paymentMode: tk(`common:paymentModes.${r.payment_mode}`), shares: r.shares, amount: money(dec(r.amount)),
      })),
      notes: ['reports:notes.refundsNegative'],
    };
  }

  /** Savings balances as of the date: the signed sum of posted transactions (credits may be back-dated). */
  private async savingsRows(p: Principal, q: Q): Promise<Raw[]> {
    return this.prisma.$queryRaw<Raw[]>`
      SELECT a.id, a.account_no, a.opened_date::text, a.status::text, a.branch_id::text,
             s.name AS scheme_name, s.name_gu AS scheme_name_gu, b.name AS branch_name, b.name_gu AS branch_name_gu,
             m.member_no, m.full_name, m.full_name_gu,
             COALESCE((SELECT SUM(CASE WHEN t.txn_type IN ('WITHDRAWAL', 'CLOSURE') THEN -t.amount ELSE t.amount END)
                         FROM cssl_savings_transactions t
                        WHERE t.account_id = a.id AND t.txn_status = 'POSTED' AND t.value_date <= ${q.asOf}::date), 0)::text AS balance
        FROM cssl_savings_accounts a
        JOIN cssl_members m ON m.id = a.member_id
        JOIN cssl_savings_schemes s ON s.id = a.scheme_id
        JOIN cssl_branches b ON b.id = a.branch_id
       WHERE a.account_no IS NOT NULL AND a.opened_date <= ${q.asOf}::date AND (a.closed_date IS NULL OR a.closed_date > ${q.asOf}::date)
         AND ${this.branchSql(p, 'savings.view', q.branchId, 'a.branch_id')} AND ${this.eq('a.member_id', q.memberId)}
         AND ${this.eq('a.scheme_id', q.productId)} AND ${this.eq('a.status', q.status, 'cssl_enum_savings_account_status')}
         AND ${this.agentSql('SAVINGS', 'a.id', q.agentId, q.asOf)}
       ORDER BY a.account_no`;
  }

  private async savingsRegister(p: Principal, q: Q): Promise<ReportData> {
    const rows = await this.savingsRows(p, q);
    return {
      columns: [
        col('accountNo', 'reports:col.accountNo', 'text'), col('memberNo', 'reports:col.memberNo', 'text'), col('name', 'reports:col.name', 'text'),
        col('scheme', 'reports:col.scheme', 'text'), col('openedDate', 'reports:col.openedDate', 'date'), col('status', 'reports:col.status', 'text'),
        col('balance', 'reports:col.balance', 'money', true),
      ],
      rows: rows.map((r) => ({
        accountNo: r.account_no, memberNo: r.member_no, name: this.member(r), scheme: loc(r.scheme_name, r.scheme_name_gu),
        openedDate: r.opened_date, status: tk(`savings:statuses.${r.status}`), balance: money(dec(r.balance)),
      })),
      notes: ['reports:notes.currentStatus'],
    };
  }

  /** RD balances as of the date: the balance after the last posted transaction on or before it (posted in date order). */
  private async rdRows(p: Principal, q: Q): Promise<Raw[]> {
    return this.prisma.$queryRaw<Raw[]>`
      SELECT a.id, a.account_no, a.opened_date::text, a.maturity_date::text, a.status::text, a.branch_id::text,
             a.installment_amount::text, a.installment_count::text, a.projected_maturity::text,
             s.name AS scheme_name, s.name_gu AS scheme_name_gu, b.name AS branch_name, b.name_gu AS branch_name_gu,
             m.member_no, m.full_name, m.full_name_gu,
             COALESCE((SELECT t.balance_after FROM cssl_rd_transactions t
                        WHERE t.account_id = a.id AND t.txn_status = 'POSTED' AND t.value_date <= ${q.asOf}::date
                        ORDER BY t.value_date DESC, t.posted_at DESC, (t.txn_type = 'CLOSURE') DESC LIMIT 1), 0)::text AS balance
        FROM cssl_rd_accounts a
        JOIN cssl_members m ON m.id = a.member_id
        JOIN cssl_rd_schemes s ON s.id = a.scheme_id
        JOIN cssl_branches b ON b.id = a.branch_id
       WHERE a.account_no IS NOT NULL AND a.opened_date <= ${q.asOf}::date AND (a.closed_date IS NULL OR a.closed_date > ${q.asOf}::date)
         AND ${this.branchSql(p, 'rd.view', q.branchId, 'a.branch_id')} AND ${this.eq('a.member_id', q.memberId)}
         AND ${this.eq('a.scheme_id', q.productId)} AND ${this.eq('a.status', q.status, 'cssl_enum_rd_account_status')}
         AND ${this.agentSql('RD', 'a.id', q.agentId, q.asOf)}
       ORDER BY a.account_no`;
  }

  private async rdRegister(p: Principal, q: Q): Promise<ReportData> {
    const rows = await this.rdRows(p, q);
    return {
      columns: [
        col('accountNo', 'reports:col.accountNo', 'text'), col('memberNo', 'reports:col.memberNo', 'text'), col('name', 'reports:col.name', 'text'),
        col('scheme', 'reports:col.scheme', 'text'), col('openedDate', 'reports:col.openedDate', 'date'),
        col('installmentAmount', 'reports:col.installmentAmount', 'money'), col('installments', 'reports:col.installments', 'int'),
        col('maturityDate', 'reports:col.maturityDate', 'date'), col('status', 'reports:col.status', 'text'), col('balance', 'reports:col.balance', 'money', true),
      ],
      rows: rows.map((r) => ({
        accountNo: r.account_no, memberNo: r.member_no, name: this.member(r), scheme: loc(r.scheme_name, r.scheme_name_gu), openedDate: r.opened_date,
        installmentAmount: money(dec(r.installment_amount)), installments: r.installment_count, maturityDate: r.maturity_date,
        status: tk(`rd:statuses.${r.status}`), balance: money(dec(r.balance)),
      })),
      notes: ['reports:notes.currentStatus'],
    };
  }

  /** FD deposit balance and interest payable as of the date (FD transactions are posted in date order). */
  private async fdRows(p: Principal, q: Q): Promise<Raw[]> {
    return this.prisma.$queryRaw<Raw[]>`
      SELECT a.id, a.account_no, a.opened_date::text, a.maturity_date::text, a.status::text, a.branch_id::text,
             a.principal::text, a.interest_rate::text, a.maturity_amount::text, a.interest_type::text,
             s.name AS scheme_name, s.name_gu AS scheme_name_gu, b.name AS branch_name, b.name_gu AS branch_name_gu,
             m.member_no, m.full_name, m.full_name_gu,
             COALESCE(last.balance_after, 0)::text AS balance, COALESCE(last.payable_after, 0)::text AS payable
        FROM cssl_fd_accounts a
        JOIN cssl_members m ON m.id = a.member_id
        JOIN cssl_fd_schemes s ON s.id = a.scheme_id
        JOIN cssl_branches b ON b.id = a.branch_id
        LEFT JOIN LATERAL (SELECT t.balance_after, t.payable_after FROM cssl_fd_transactions t
                            WHERE t.account_id = a.id AND t.txn_status = 'POSTED' AND t.value_date <= ${q.asOf}::date
                            ORDER BY t.value_date DESC, t.posted_at DESC, (t.txn_type = 'CLOSURE') DESC LIMIT 1) last ON TRUE
       WHERE a.account_no IS NOT NULL AND a.opened_date <= ${q.asOf}::date AND (a.closed_date IS NULL OR a.closed_date > ${q.asOf}::date)
         AND ${this.branchSql(p, 'fd.view', q.branchId, 'a.branch_id')} AND ${this.eq('a.member_id', q.memberId)}
         AND ${this.eq('a.scheme_id', q.productId)} AND ${this.eq('a.status', q.status, 'cssl_enum_fd_account_status')}
       ORDER BY a.account_no`;
  }

  private async fdRegister(p: Principal, q: Q): Promise<ReportData> {
    const rows = await this.fdRows(p, q);
    return {
      columns: [
        col('accountNo', 'reports:col.accountNo', 'text'), col('memberNo', 'reports:col.memberNo', 'text'), col('name', 'reports:col.name', 'text'),
        col('scheme', 'reports:col.scheme', 'text'), col('interestType', 'reports:col.interestType', 'text'), col('openedDate', 'reports:col.openedDate', 'date'),
        col('maturityDate', 'reports:col.maturityDate', 'date'), col('rate', 'reports:col.rate', 'percent'), col('principal', 'reports:col.principal', 'money', true),
        col('balance', 'reports:col.depositBalance', 'money', true), col('interestPayable', 'reports:col.interestPayable', 'money', true),
        col('status', 'reports:col.status', 'text'),
      ],
      rows: rows.map((r) => ({
        accountNo: r.account_no, memberNo: r.member_no, name: this.member(r), scheme: loc(r.scheme_name, r.scheme_name_gu),
        interestType: tk(`fd:interestTypes.${r.interest_type}`), openedDate: r.opened_date, maturityDate: r.maturity_date, rate: dec(r.interest_rate).toFixed(2),
        principal: money(dec(r.principal)), balance: money(dec(r.balance)), interestPayable: money(dec(r.payable)), status: tk(`fd:statuses.${r.status}`),
      })),
      notes: ['reports:notes.currentStatus'],
    };
  }

  /** Loan principal outstanding as of the date (loan transactions are posted in date order). */
  private async loanRows(p: Principal, q: Q): Promise<Raw[]> {
    return this.prisma.$queryRaw<Raw[]>`
      SELECT a.id, a.account_no, a.disbursement_date::text, a.maturity_date::text, a.status::text, a.branch_id::text,
             a.loan_amount::text, a.interest_rate::text, a.installment_count::text, a.member_id::text,
             pr.name AS product_name, pr.name_gu AS product_name_gu, b.name AS branch_name, b.name_gu AS branch_name_gu,
             m.member_no, m.full_name, m.full_name_gu,
             COALESCE((SELECT t.principal_after FROM cssl_loan_transactions t
                        WHERE t.account_id = a.id AND t.txn_status = 'POSTED' AND t.value_date <= ${q.asOf}::date
                        ORDER BY t.value_date DESC, t.posted_at DESC, (t.txn_type = 'FORECLOSURE') DESC LIMIT 1), 0)::text AS outstanding
        FROM cssl_loan_accounts a
        JOIN cssl_members m ON m.id = a.member_id
        JOIN cssl_loan_products pr ON pr.id = a.product_id
        JOIN cssl_branches b ON b.id = a.branch_id
       WHERE a.account_no IS NOT NULL AND a.disbursement_date <= ${q.asOf}::date AND (a.closed_date IS NULL OR a.closed_date > ${q.asOf}::date)
         AND ${this.branchSql(p, 'loans.view', q.branchId, 'a.branch_id')} AND ${this.eq('a.member_id', q.memberId)}
         AND ${this.eq('a.product_id', q.productId)} AND ${this.eq('a.status', q.status, 'cssl_enum_loan_status')}
         AND ${this.agentSql('LOAN', 'a.id', q.agentId, q.asOf)}
       ORDER BY a.account_no`;
  }

  private async loanRegister(p: Principal, q: Q): Promise<ReportData> {
    const rows = await this.loanRows(p, q);
    return {
      columns: [
        col('accountNo', 'reports:col.accountNo', 'text'), col('memberNo', 'reports:col.memberNo', 'text'), col('name', 'reports:col.name', 'text'),
        col('product', 'reports:col.product', 'text'), col('disbursementDate', 'reports:col.disbursementDate', 'date'),
        col('loanAmount', 'reports:col.loanAmount', 'money', true), col('rate', 'reports:col.rate', 'percent'), col('installments', 'reports:col.installments', 'int'),
        col('maturityDate', 'reports:col.maturityDate', 'date'), col('outstanding', 'reports:col.principalOutstanding', 'money', true),
        col('status', 'reports:col.status', 'text'),
      ],
      rows: rows.map((r) => ({
        accountNo: r.account_no, memberNo: r.member_no, name: this.member(r), product: loc(r.product_name, r.product_name_gu),
        disbursementDate: r.disbursement_date, loanAmount: money(dec(r.loan_amount)), rate: dec(r.interest_rate).toFixed(2), installments: r.installment_count,
        maturityDate: r.maturity_date, outstanding: money(dec(r.outstanding)), status: tk(`loans:statuses.${r.status}`),
      })),
      notes: ['reports:notes.currentStatus'],
    };
  }

  // ── Summaries ─────────────────────────────────────────────────────────────
  private async depositSummary(p: Principal, q: Q): Promise<ReportData> {
    const parts: [string, Raw[]][] = [];
    if (p.hasAny('savings.view')) parts.push(['SAVINGS', await this.savingsRows(p, q)]);
    if (p.hasAny('rd.view')) parts.push(['RD', await this.rdRows(p, q)]);
    if (p.hasAny('fd.view')) parts.push(['FD', await this.fdRows(p, q)]);
    const groups = new Map<string, { branch: Raw; product: string; scheme: Raw; accounts: number; balance: Decimal; payable: Decimal }>();
    for (const [product, rows] of parts) {
      for (const r of rows) {
        const k = `${r.branch_name}|${product}|${r.scheme_name}`;
        const g = groups.get(k) ?? { branch: r, product, scheme: r, accounts: 0, balance: new Decimal(0), payable: new Decimal(0) };
        g.accounts++;
        g.balance = g.balance.plus(dec(r.balance));
        g.payable = g.payable.plus(dec(r.payable ?? 0));
        groups.set(k, g);
      }
    }
    const order = ['SAVINGS', 'RD', 'FD'];
    const rows = [...groups.values()].sort((a, b) =>
      String(a.branch.branch_name).localeCompare(String(b.branch.branch_name)) || order.indexOf(a.product) - order.indexOf(b.product)
      || String(a.scheme.scheme_name).localeCompare(String(b.scheme.scheme_name)));
    return {
      columns: [
        col('branch', 'reports:col.branch', 'text'), col('productType', 'reports:col.productType', 'text'), col('scheme', 'reports:col.scheme', 'text'),
        col('accounts', 'reports:col.accounts', 'int', true), col('balance', 'reports:col.balance', 'money', true),
        col('interestPayable', 'reports:col.interestPayable', 'money', true),
      ],
      rows: rows.map((g) => ({
        branch: this.branch(g.branch), productType: tk(`reports:products.${g.product}`), scheme: loc(g.scheme.scheme_name, g.scheme.scheme_name_gu),
        accounts: String(g.accounts), balance: money(g.balance), interestPayable: money(g.payable),
      })),
    };
  }

  private async loanPortfolio(p: Principal, q: Q): Promise<ReportData> {
    const groups = new Map<string, { r: Raw; accounts: number; sanctioned: Decimal; outstanding: Decimal }>();
    for (const r of await this.loanRows(p, q)) {
      const k = `${r.branch_name}|${r.product_name}`;
      const g = groups.get(k) ?? { r, accounts: 0, sanctioned: new Decimal(0), outstanding: new Decimal(0) };
      g.accounts++;
      g.sanctioned = g.sanctioned.plus(dec(r.loan_amount));
      g.outstanding = g.outstanding.plus(dec(r.outstanding));
      groups.set(k, g);
    }
    const rows = [...groups.values()].sort((a, b) => `${a.r.branch_name}|${a.r.product_name}`.localeCompare(`${b.r.branch_name}|${b.r.product_name}`));
    return {
      columns: [
        col('branch', 'reports:col.branch', 'text'), col('product', 'reports:col.product', 'text'), col('accounts', 'reports:col.accounts', 'int', true),
        col('loanAmount', 'reports:col.loanAmount', 'money', true), col('outstanding', 'reports:col.principalOutstanding', 'money', true),
      ],
      rows: rows.map((g) => ({
        branch: this.branch(g.r), product: loc(g.r.product_name, g.r.product_name_gu), accounts: String(g.accounts),
        loanAmount: money(g.sanctioned), outstanding: money(g.outstanding),
      })),
    };
  }

  /** Live overdue position and asset classification of every active loan (the loans module's own calculation). */
  private async loanOverdue(p: Principal, q: Q): Promise<ReportData> {
    const r = await this.loans.overdueReport(p, { asOf: q.asOf, branchId: q.branchId ?? undefined, productId: q.productId ?? undefined });
    let rows = r.rows;
    if (q.memberId) rows = rows.filter((x) => x.member.id === q.memberId);
    if (q.agentId) {
      const allocated = await this.prisma.agentAllocation.findMany({
        where: { agent_id: q.agentId, account_type: 'LOAN', from_date: { lte: new Date(`${q.asOf}T00:00:00Z`) }, OR: [{ to_date: null }, { to_date: { gte: new Date(`${q.asOf}T00:00:00Z`) } }] },
        select: { account_id: true },
      });
      const ids = new Set(allocated.map((a) => a.account_id));
      rows = rows.filter((x) => ids.has(x.accountId));
    }
    const buckets = new Map(r.summary.map((b) => [b.code, b]));
    return {
      columns: [
        col('accountNo', 'reports:col.accountNo', 'text'), col('memberNo', 'reports:col.memberNo', 'text'), col('name', 'reports:col.name', 'text'),
        col('product', 'reports:col.product', 'text'), col('outstanding', 'reports:col.principalOutstanding', 'money', true), col('dpd', 'reports:col.dpd', 'int'),
        col('overduePrincipal', 'reports:col.overduePrincipal', 'money', true), col('overdueInterest', 'reports:col.overdueInterest', 'money', true),
        col('penalDue', 'reports:col.penalDue', 'money', true), col('assetClass', 'reports:col.assetClass', 'text'), col('nextDueDate', 'reports:col.nextDueDate', 'date'),
      ],
      rows: rows.map((x) => {
        const b = buckets.get(x.assetClass);
        return {
          accountNo: x.accountNo, memberNo: x.member.member_no, name: loc(x.member.full_name, x.member.full_name_gu), product: loc(x.product.name, x.product.name_gu),
          outstanding: x.principalOutstanding, dpd: String(x.dpd), overduePrincipal: money(dec(x.overduePrincipal)), overdueInterest: money(dec(x.overdueInterest)),
          penalDue: money(dec(x.penalDue)), assetClass: b ? loc(b.label, b.labelGu) : x.assetClass, nextDueDate: x.nextDueDate ?? null,
        };
      }),
      notes: ['reports:notes.classificationTemplate'],
    };
  }

  private async maturities(p: Principal, q: Q): Promise<ReportData> {
    const parts: Raw[] = [];
    const between = Prisma.sql`a.maturity_date BETWEEN ${q.from}::date AND ${q.to}::date`;
    if (p.hasAny('fd.view')) {
      parts.push(...(await this.prisma.$queryRaw<Raw[]>`
        SELECT 'FD' AS product, a.account_no, a.maturity_date::text, a.maturity_amount::text AS amount, a.status::text,
               m.member_no, m.full_name, m.full_name_gu, b.name AS branch_name, b.name_gu AS branch_name_gu
          FROM cssl_fd_accounts a JOIN cssl_members m ON m.id = a.member_id JOIN cssl_branches b ON b.id = a.branch_id
         WHERE a.account_no IS NOT NULL AND ${between} AND a.status IN ('ACTIVE', 'MATURED', 'CLOSED')
           AND ${this.branchSql(p, 'fd.view', q.branchId, 'a.branch_id')} AND ${this.eq('a.member_id', q.memberId)}`));
    }
    if (p.hasAny('rd.view')) {
      parts.push(...(await this.prisma.$queryRaw<Raw[]>`
        SELECT 'RD' AS product, a.account_no, a.maturity_date::text, a.projected_maturity::text AS amount, a.status::text,
               m.member_no, m.full_name, m.full_name_gu, b.name AS branch_name, b.name_gu AS branch_name_gu
          FROM cssl_rd_accounts a JOIN cssl_members m ON m.id = a.member_id JOIN cssl_branches b ON b.id = a.branch_id
         WHERE a.account_no IS NOT NULL AND ${between} AND a.status IN ('ACTIVE', 'MATURED', 'CLOSED')
           AND ${this.branchSql(p, 'rd.view', q.branchId, 'a.branch_id')} AND ${this.eq('a.member_id', q.memberId)}`));
    }
    parts.sort((a, b) => String(a.maturity_date).localeCompare(String(b.maturity_date)) || String(a.account_no).localeCompare(String(b.account_no)));
    return {
      columns: [
        col('maturityDate', 'reports:col.maturityDate', 'date'), col('productType', 'reports:col.productType', 'text'), col('accountNo', 'reports:col.accountNo', 'text'),
        col('memberNo', 'reports:col.memberNo', 'text'), col('name', 'reports:col.name', 'text'), col('branch', 'reports:col.branch', 'text'),
        col('maturityAmount', 'reports:col.maturityAmount', 'money', true), col('status', 'reports:col.status', 'text'),
      ],
      rows: parts.map((r) => ({
        maturityDate: r.maturity_date, productType: tk(`reports:products.${r.product}`), accountNo: r.account_no, memberNo: r.member_no, name: this.member(r),
        branch: this.branch(r), maturityAmount: money(dec(r.amount)), status: tk(`${r.product === 'FD' ? 'fd' : 'rd'}:statuses.${r.status}`),
      })),
      notes: ['reports:notes.projectedMaturity'],
    };
  }

  // ── Collections ───────────────────────────────────────────────────────────
  private async collectionRegister(p: Principal, q: Q): Promise<ReportData> {
    const rows = await this.prisma.$queryRaw<Raw[]>`
      SELECT c.value_date::text, c.receipt_no, c.account_type::text, c.payment_mode::text, c.status::text,
             c.amount::text, c.late_fee::text, ag.agent_code, u.full_name AS agent_name,
             m.member_no, m.full_name, m.full_name_gu,
             COALESCE(sa.account_no, ra.account_no, la.account_no) AS account_no
        FROM cssl_agent_collections c
        JOIN cssl_agents ag ON ag.id = c.agent_id
        JOIN cssl_users u ON u.id = ag.user_id
        JOIN cssl_members m ON m.id = c.member_id
        LEFT JOIN cssl_savings_accounts sa ON c.account_type = 'SAVINGS' AND sa.id = c.account_id
        LEFT JOIN cssl_rd_accounts ra ON c.account_type = 'RD' AND ra.id = c.account_id
        LEFT JOIN cssl_loan_accounts la ON c.account_type = 'LOAN' AND la.id = c.account_id
       WHERE c.value_date BETWEEN ${q.from}::date AND ${q.to}::date
         AND ${this.branchSql(p, 'agents.view', q.branchId, 'c.branch_id')} AND ${this.eq('c.agent_id', q.agentId)}
         AND ${this.eq('c.member_id', q.memberId)} AND ${this.eq('c.status', q.status, 'cssl_enum_agent_collection_status')}
       ORDER BY c.value_date, c.collected_at`;
    return {
      columns: [
        col('valueDate', 'reports:col.date', 'date'), col('receiptNo', 'reports:col.receiptNo', 'text'), col('agent', 'reports:col.agent', 'text'),
        col('memberNo', 'reports:col.memberNo', 'text'), col('name', 'reports:col.name', 'text'), col('accountType', 'reports:col.accountType', 'text'),
        col('accountNo', 'reports:col.accountNo', 'text'), col('paymentMode', 'reports:col.paymentMode', 'text'),
        col('amount', 'reports:col.amount', 'money', true), col('lateFee', 'reports:col.lateFee', 'money', true), col('status', 'reports:col.status', 'text'),
      ],
      rows: rows.map((r) => ({
        valueDate: r.value_date, receiptNo: r.receipt_no, agent: `${r.agent_code} · ${r.agent_name}`, memberNo: r.member_no, name: this.member(r),
        accountType: tk(`agents:accountTypes.${r.account_type}`), accountNo: r.account_no, paymentMode: tk(`common:paymentModes.${r.payment_mode}`),
        amount: money(dec(r.amount)), lateFee: money(dec(r.late_fee)), status: tk(`agents:collectionStatuses.${r.status}`),
      })),
    };
  }

  // ── Books ─────────────────────────────────────────────────────────────────
  private async dayBook(p: Principal, q: Q): Promise<ReportData> {
    const rows = await this.prisma.$queryRaw<Raw[]>`
      SELECT le.value_date::text, v.voucher_no, v.voucher_type::text, COALESCE(vl.narration, v.narration) AS narration,
             a.code, a.name, a.name_gu, le.debit::text, le.credit::text
        FROM cssl_ledger_entries le
        JOIN cssl_accounting_vouchers v ON v.id = le.voucher_id
        JOIN cssl_accounting_voucher_lines vl ON vl.id = le.voucher_line_id
        JOIN cssl_chart_of_accounts a ON a.id = le.account_id
       WHERE le.value_date BETWEEN ${q.from}::date AND ${q.to}::date
         AND ${this.branchSql(p, 'accounting.books.view', q.branchId, 'le.branch_id')}
       ORDER BY le.value_date, v.posted_at, v.voucher_no, vl.line_no
       LIMIT ${MAX_REPORT_ROWS + 1}`;
    return {
      columns: [
        col('valueDate', 'reports:col.date', 'date'), col('voucherNo', 'reports:col.voucherNo', 'text'), col('voucherType', 'reports:col.voucherType', 'text'),
        col('accountCode', 'reports:col.accountCode', 'text'), col('account', 'reports:col.account', 'text'), col('narration', 'reports:col.narration', 'text'),
        col('debit', 'reports:col.debit', 'money', true), col('credit', 'reports:col.credit', 'money', true),
      ],
      rows: rows.map((r) => ({
        valueDate: r.value_date, voucherNo: r.voucher_no, voucherType: tk(`accounting:voucherTypes.${r.voucher_type}`), accountCode: r.code,
        account: loc(r.name, r.name_gu), narration: r.narration, debit: money(dec(r.debit)), credit: money(dec(r.credit)),
      })),
    };
  }

  /** Cash book (all cash accounts) or the ledger of one account, with opening, running and closing balances. */
  private async ledgerBook(p: Principal, q: Q, kind: 'CASH' | 'ACCOUNT'): Promise<ReportData> {
    const branch = this.branchSql(p, 'accounting.books.view', q.branchId, 'le.branch_id');
    let accounts: Prisma.Sql;
    const params: Record<string, string | null> = {};
    if (kind === 'CASH') {
      accounts = Prisma.sql`SELECT id FROM cssl_chart_of_accounts WHERE is_cash`;
    } else {
      const a = await this.prisma.ledgerAccount.findUnique({ where: { id: q.accountId! } });
      if (!a) throw new AppError('REPORT_FILTER_REQUIRED', 422, { filter: 'account' });
      accounts = Prisma.sql`SELECT ${a.id}::uuid`;
      params.account = `${a.code} · ${a.name}`;
    }
    const [open] = await this.prisma.$queryRaw<{ b: string | null }[]>`
      SELECT SUM(le.debit - le.credit)::text AS b FROM cssl_ledger_entries le
       WHERE le.account_id IN (${accounts}) AND le.value_date < ${q.from}::date AND ${branch}`;
    const entries = await this.prisma.$queryRaw<Raw[]>`
      SELECT le.value_date::text, v.voucher_no, v.voucher_type::text, COALESCE(vl.narration, v.narration) AS narration,
             le.debit::text, le.credit::text
        FROM cssl_ledger_entries le
        JOIN cssl_accounting_vouchers v ON v.id = le.voucher_id
        JOIN cssl_accounting_voucher_lines vl ON vl.id = le.voucher_line_id
       WHERE le.account_id IN (${accounts}) AND le.value_date BETWEEN ${q.from}::date AND ${q.to}::date AND ${branch}
       ORDER BY le.value_date, le.posted_at, le.id
       LIMIT ${MAX_REPORT_ROWS + 1}`;
    let bal = dec(open?.b);
    const rows: ReportRow[] = [{ [STYLE]: 'balance', valueDate: q.from ?? null, narration: tk('reports:openingBalance'), balance: money(bal) }];
    for (const e of entries) {
      bal = bal.plus(dec(e.debit)).minus(dec(e.credit));
      rows.push({
        valueDate: e.value_date, voucherNo: e.voucher_no, voucherType: tk(`accounting:voucherTypes.${e.voucher_type}`), narration: e.narration,
        debit: money(dec(e.debit)), credit: money(dec(e.credit)), balance: money(bal),
      });
    }
    rows.push({ [STYLE]: 'balance', valueDate: q.to ?? null, narration: tk('reports:closingBalance'), balance: money(bal) });
    const cash = kind === 'CASH';
    return {
      columns: [
        col('valueDate', 'reports:col.date', 'date'), col('voucherNo', 'reports:col.voucherNo', 'text'), col('voucherType', 'reports:col.voucherType', 'text'),
        col('narration', 'reports:col.narration', 'text'), col('debit', cash ? 'reports:col.receipts' : 'reports:col.debit', 'money', true),
        col('credit', cash ? 'reports:col.payments' : 'reports:col.credit', 'money', true), col('balance', 'reports:col.balance', 'money'),
      ],
      rows,
      params,
      notes: ['reports:notes.balanceSign'],
    };
  }

  private async trialBalance(p: Principal, q: Q): Promise<ReportData> {
    const tb = await this.books.trialBalance(p, { from: q.from!, to: q.to!, branchId: q.branchId });
    const keys = ['openingDr', 'openingCr', 'debit', 'credit', 'closingDr', 'closingCr'] as const;
    return {
      columns: [
        col('code', 'reports:col.accountCode', 'text'), col('account', 'reports:col.account', 'text'), col('group', 'reports:col.group', 'text'),
        ...keys.map((k) => col(k, `reports:col.${k}`, 'money', true)),
      ],
      rows: tb.rows.map((r) => ({ code: r.code, account: loc(r.name, r.nameGu), group: loc(r.groupName, r.groupNameGu), ...Object.fromEntries(keys.map((k) => [k, r[k]])) })),
      totals: tb.totals,
      notes: [tb.balanced ? 'reports:notes.balanced' : 'reports:notes.notBalanced', 'reports:notes.template'],
    };
  }

  private groupRows(groups: { name: string; nameGu: string | null; total: string; accounts: { code: string; name: string; name_gu: string | null; amount: string }[] }[]): ReportRow[] {
    return groups.flatMap((g) => [
      { [STYLE]: 'heading', line: loc(g.name, g.nameGu), amount: g.total },
      ...g.accounts.map((a) => ({ code: a.code, line: loc(a.name, a.name_gu), amount: a.amount })),
    ]);
  }

  private async profitAndLoss(p: Principal, q: Q): Promise<ReportData> {
    const r = await this.books.profitAndLoss(p, { from: q.from!, to: q.to!, branchId: q.branchId });
    const surplus = dec(r.surplus);
    return {
      columns: [col('code', 'reports:col.accountCode', 'text'), col('line', 'reports:col.particulars', 'text'), col('amount', 'reports:col.amount', 'money')],
      rows: [
        { [STYLE]: 'heading', line: tk('accounting:statements.income') },
        ...this.groupRows(r.income),
        { [STYLE]: 'total', line: tk('accounting:statements.totalIncome'), amount: r.totalIncome },
        { [STYLE]: 'heading', line: tk('accounting:statements.expenditure') },
        ...this.groupRows(r.expenditure),
        { [STYLE]: 'total', line: tk('accounting:statements.totalExpenditure'), amount: r.totalExpenditure },
        { [STYLE]: 'total', line: tk(surplus.isNegative() ? 'accounting:statements.deficit' : 'accounting:statements.surplus'), amount: money(surplus.abs()) },
      ],
      totals: null,
      notes: ['reports:notes.template'],
    };
  }

  private async balanceSheet(p: Principal, q: Q): Promise<ReportData> {
    const r = await this.books.balanceSheet(p, { asOf: q.asOf, branchId: q.branchId });
    return {
      columns: [col('code', 'reports:col.accountCode', 'text'), col('line', 'reports:col.particulars', 'text'), col('amount', 'reports:col.amount', 'money')],
      rows: [
        { [STYLE]: 'heading', line: tk('accounting:statements.liabilities') },
        ...this.groupRows(r.liabilities),
        { [STYLE]: 'total', line: tk('accounting:statements.totalLiabilities'), amount: r.totalLiabilities },
        { [STYLE]: 'heading', line: tk('accounting:statements.ownedFunds') },
        ...this.groupRows(r.equity),
        { line: tk('accounting:statements.currentSurplus'), amount: r.currentSurplus },
        { [STYLE]: 'total', line: tk('accounting:statements.totalOwnedFunds'), amount: r.totalEquity },
        { [STYLE]: 'total', line: tk('accounting:statements.totalLiabilitiesAndFunds'), amount: r.totalLiabilitiesAndEquity },
        { [STYLE]: 'heading', line: tk('accounting:statements.assets') },
        ...this.groupRows(r.assets),
        { [STYLE]: 'total', line: tk('accounting:statements.totalAssets'), amount: r.totalAssets },
      ],
      totals: null,
      notes: [r.balanced ? 'reports:notes.balanced' : 'reports:notes.notBalanced', 'reports:notes.template'],
    };
  }

  // ── Catalogue definitions ─────────────────────────────────────────────────
  private definitions(): ReportDefinition[] {
    const d = (def: Omit<ReportDefinition, 'title'>): ReportDefinition => ({ ...def, title: `reports:titles.${def.code}` });
    return [
      d({ code: 'member-register', category: 'registers', permission: 'members.view', filters: ['asOf', 'branch', 'member', 'status'], required: [],
        statuses: MEMBER_STATUSES, statusKeys: 'members:statuses', run: (p, q) => this.memberRegister(p, q) }),
      d({ code: 'share-register', category: 'registers', permission: 'members.view', filters: ['period', 'branch', 'member'], required: ['period'],
        run: (p, q) => this.shareRegister(p, q) }),
      d({ code: 'savings-register', category: 'deposits', permission: 'savings.view', filters: ['asOf', 'branch', 'agent', 'member', 'product', 'status'], required: [],
        statuses: SAVINGS_STATUSES, statusKeys: 'savings:statuses', productKind: 'savings', run: (p, q) => this.savingsRegister(p, q) }),
      d({ code: 'rd-register', category: 'deposits', permission: 'rd.view', filters: ['asOf', 'branch', 'agent', 'member', 'product', 'status'], required: [],
        statuses: RD_FD_STATUSES, statusKeys: 'rd:statuses', productKind: 'rd', run: (p, q) => this.rdRegister(p, q) }),
      d({ code: 'fd-register', category: 'deposits', permission: 'fd.view', filters: ['asOf', 'branch', 'member', 'product', 'status'], required: [],
        statuses: RD_FD_STATUSES, statusKeys: 'fd:statuses', productKind: 'fd', run: (p, q) => this.fdRegister(p, q) }),
      d({ code: 'deposit-summary', category: 'deposits', permission: 'reports.view', filters: ['asOf', 'branch'], required: [],
        run: (p, q) => this.depositSummary(p, q) }),
      d({ code: 'maturity-register', category: 'deposits', permission: 'reports.view', filters: ['period', 'branch', 'member'], required: ['period'],
        run: (p, q) => this.maturities(p, q) }),
      d({ code: 'loan-register', category: 'loans', permission: 'loans.view', filters: ['asOf', 'branch', 'agent', 'member', 'product', 'status'], required: [],
        statuses: LOAN_STATUSES, statusKeys: 'loans:statuses', productKind: 'loan', run: (p, q) => this.loanRegister(p, q) }),
      d({ code: 'loan-portfolio', category: 'loans', permission: 'loans.view', filters: ['asOf', 'branch', 'product'], required: [], productKind: 'loan',
        run: (p, q) => this.loanPortfolio(p, q) }),
      d({ code: 'loan-overdue', category: 'loans', permission: 'loans.view', filters: ['asOf', 'branch', 'agent', 'member', 'product'], required: [], productKind: 'loan',
        run: (p, q) => this.loanOverdue(p, q) }),
      d({ code: 'collection-register', category: 'collections', permission: 'agents.view', filters: ['period', 'branch', 'agent', 'member', 'status'], required: ['period'],
        statuses: COLLECTION_STATUSES, statusKeys: 'agents:collectionStatuses', run: (p, q) => this.collectionRegister(p, q) }),
      d({ code: 'day-book', category: 'accounting', permission: 'accounting.books.view', filters: ['period', 'branch'], required: ['period'],
        run: (p, q) => this.dayBook(p, q) }),
      d({ code: 'cash-book', category: 'accounting', permission: 'accounting.books.view', filters: ['period', 'branch'], required: ['period'],
        run: (p, q) => this.ledgerBook(p, q, 'CASH') }),
      d({ code: 'general-ledger', category: 'accounting', permission: 'accounting.books.view', filters: ['period', 'branch', 'account'], required: ['period', 'account'],
        accountKind: 'ledger', run: (p, q) => this.ledgerBook(p, q, 'ACCOUNT') }),
      d({ code: 'trial-balance', category: 'accounting', permission: 'accounting.books.view', filters: ['period', 'branch'], required: ['period'],
        run: (p, q) => this.trialBalance(p, q) }),
      d({ code: 'profit-and-loss', category: 'accounting', permission: 'accounting.books.view', filters: ['period', 'branch'], required: ['period'],
        run: (p, q) => this.profitAndLoss(p, q) }),
      d({ code: 'balance-sheet', category: 'accounting', permission: 'accounting.books.view', filters: ['asOf', 'branch'], required: [],
        run: (p, q) => this.balanceSheet(p, q) }),
    ];
  }
}
