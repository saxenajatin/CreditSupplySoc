import { HttpStatus, Injectable, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ACCOUNTING_EVENTS } from '@cssl/shared-types';
import { toDbDate } from '@cssl/database';
import { PrismaService } from '../../prisma/prisma.service';
import { AppError, notFound } from '../../common/errors';
import { Principal } from '../rbac/principal';
import { AccessService } from '../rbac/access.service';
import { ApprovalsService } from '../approvals/approvals.service';
import { AuditService } from '../audit/audit.service';
import { SocietyClock } from '../society/society-clock.service';
import { PostingService } from './posting.service';

export interface AccountInput {
  code: string;
  name: string;
  nameGu?: string | null;
  groupId: string;
  isPostable: boolean;
  allowManualPosting: boolean;
  isCash?: boolean;
  status: 'ACTIVE' | 'INACTIVE';
  description?: string | null;
}

@Injectable()
export class AccountingService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly approvals: ApprovalsService,
    private readonly posting: PostingService,
    private readonly audit: AuditService,
    private readonly clock: SocietyClock,
  ) {}

  onModuleInit() {
    this.approvals.register('VOUCHER_REVERSAL', {
      execute: async (tx, req, checkerId) => {
        const p = req.payload as { voucherId: string; reason: string; valueDate: string };
        const reversalId = await this.posting.reverse(tx, p.voucherId, p.reason, checkerId ?? req.maker_id, req.id, p.valueDate);
        // A reversed manual voucher keeps its request for audit, marked REVERSED (rules §6: status kept separately).
        await tx.manualVoucher.updateMany({ where: { voucher_id: p.voucherId }, data: { transaction_status: 'REVERSED' } });
        return { reversalVoucherId: reversalId };
      },
    });
  }

  // ── Chart of accounts ─────────────────────────────────────────────────────
  groups() {
    return this.prisma.accountGroup.findMany({ orderBy: [{ sort_order: 'asc' }, { code: 'asc' }] });
  }

  accounts(q: { q?: string | null; groupId?: string | null; postableOnly?: boolean }) {
    return this.prisma.ledgerAccount.findMany({
      where: {
        ...(q.groupId ? { group_id: q.groupId } : {}),
        ...(q.postableOnly ? { is_postable: true, status: 'ACTIVE' } : {}),
        ...(q.q ? { OR: [{ code: { contains: q.q } }, { name: { contains: q.q, mode: 'insensitive' } }] } : {}),
      },
      orderBy: { code: 'asc' },
      include: { group: { select: { code: true, name: true, name_gu: true } } },
    });
  }

  async createAccount(p: Principal, dto: AccountInput) {
    const group = await this.prisma.accountGroup.findUnique({ where: { id: dto.groupId } });
    if (!group) throw notFound('accountGroup');
    return this.prisma.ledgerAccount.create({
      data: {
        code: dto.code, name: dto.name, name_gu: dto.nameGu ?? null, group_id: group.id, nature: group.nature,
        is_postable: dto.isPostable, allow_manual_posting: dto.allowManualPosting, is_cash: dto.isCash ?? false,
        status: dto.status, description: dto.description ?? null, created_by: p.userId,
      },
    });
  }

  async updateAccount(id: string, dto: AccountInput) {
    const acc = await this.prisma.ledgerAccount.findUnique({ where: { id } });
    if (!acc) throw notFound('account');
    const used = (await this.prisma.ledgerEntry.count({ where: { account_id: id } })) > 0;
    const group = await this.prisma.accountGroup.findUnique({ where: { id: dto.groupId } });
    if (!group) throw notFound('accountGroup');
    // Once posted to, an account's code and nature are fixed so history stays consistent.
    if (used && (dto.code !== acc.code || group.nature !== acc.nature || !dto.isPostable)) {
      throw new AppError('IMMUTABLE_RECORD', HttpStatus.CONFLICT, { reason: 'ACCOUNT_IN_USE' });
    }
    if (acc.is_system && dto.status === 'INACTIVE') throw new AppError('IMMUTABLE_RECORD', HttpStatus.CONFLICT, { reason: 'SYSTEM_ACCOUNT' });
    const after = await this.prisma.ledgerAccount.update({
      where: { id },
      data: {
        code: dto.code, name: dto.name, name_gu: dto.nameGu ?? null, group_id: group.id, nature: group.nature,
        is_postable: dto.isPostable, allow_manual_posting: dto.allowManualPosting, is_cash: dto.isCash ?? acc.is_cash,
        status: dto.status, description: dto.description ?? null,
      },
    });
    await this.audit.record({ action: 'coa.update', entityType: 'ACCOUNT', entityId: id, before: acc, after });
    return after;
  }

  // ── Accounting mappings ───────────────────────────────────────────────────
  async mappings() {
    const rows = await this.prisma.accountingMapping.findMany({ orderBy: [{ event_code: 'asc' }, { component: 'asc' }, { effective_from: 'desc' }] });
    const accounts = await this.prisma.ledgerAccount.findMany({ where: { id: { in: rows.map((r) => r.account_id) } }, select: { id: true, code: true, name: true, name_gu: true } });
    const byId = new Map(accounts.map((a) => [a.id, a]));
    const configured = new Set(rows.filter((r) => r.status === 'ACTIVE').map((r) => `${r.event_code}/${r.component}`));
    const missing = Object.entries(ACCOUNTING_EVENTS).flatMap(([event, comps]) =>
      comps.filter((c) => !configured.has(`${event}/${c}`)).map((c) => ({ eventCode: event, component: c })),
    );
    return { events: ACCOUNTING_EVENTS, mappings: rows.map((r) => ({ ...r, account: byId.get(r.account_id) ?? null })), missing };
  }

  /** Mappings are effective-dated: a change adds a new version from a date, history is kept. */
  async saveMapping(p: Principal, dto: { eventCode: string; schemeKey?: string | null; component: string; accountId: string; effectiveFrom: string }) {
    const comps = (ACCOUNTING_EVENTS as Record<string, readonly string[]>)[dto.eventCode];
    if (!comps || !comps.includes(dto.component)) throw new AppError('VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY, { field: 'component' });
    const acc = await this.prisma.ledgerAccount.findUnique({ where: { id: dto.accountId } });
    if (!acc || !acc.is_postable || acc.status !== 'ACTIVE') throw new AppError('ACCOUNT_NOT_POSTABLE', HttpStatus.UNPROCESSABLE_ENTITY);
    return this.prisma.accountingMapping.upsert({
      where: {
        event_code_scheme_key_component_effective_from: {
          event_code: dto.eventCode, scheme_key: dto.schemeKey ?? '*', component: dto.component, effective_from: toDbDate(dto.effectiveFrom),
        },
      },
      create: { event_code: dto.eventCode, scheme_key: dto.schemeKey ?? '*', component: dto.component, account_id: acc.id, effective_from: toDbDate(dto.effectiveFrom), created_by: p.userId },
      update: { account_id: acc.id, created_by: p.userId, status: 'ACTIVE' },
    });
  }

  // ── Bank accounts ─────────────────────────────────────────────────────────
  bankAccounts(p: Principal) {
    return this.prisma.bankAccount.findMany({ where: this.access.branchFilter(p, 'members.view'), orderBy: { bank_name: 'asc' } });
  }

  async createBankAccount(p: Principal, dto: { branchId: string; glAccountId: string; bankName: string; bankBranch?: string | null; accountNo: string; ifsc?: string | null; accountType: string }) {
    const gl = await this.prisma.ledgerAccount.findUnique({ where: { id: dto.glAccountId }, include: { group: true } });
    if (!gl || gl.group.code !== 'AS_BANK' || !gl.is_postable) {
      throw new AppError('VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY, { field: 'glAccountId', reason: 'BANK_GROUP_REQUIRED' });
    }
    await this.prisma.ledgerAccount.update({ where: { id: gl.id }, data: { is_bank: true } });
    return this.prisma.bankAccount.create({
      data: {
        branch_id: dto.branchId, gl_account_id: gl.id, bank_name: dto.bankName, bank_branch: dto.bankBranch ?? null,
        account_no: dto.accountNo, ifsc: dto.ifsc ?? null, account_type: dto.accountType, created_by: p.userId,
      },
    });
  }

  // ── Vouchers ──────────────────────────────────────────────────────────────
  async vouchers(p: Principal, q: { page: number; pageSize: number; branchId?: string | null; from?: string | null; to?: string | null; q?: string | null; sourceType?: string; sourceId?: string; memberId?: string }) {
    const where: Prisma.VoucherWhereInput = {
      ...this.access.branchFilter(p, 'accounting.vouchers.view'),
      ...(q.branchId ? { branch_id: q.branchId } : {}),
      ...(q.from || q.to ? { value_date: { ...(q.from ? { gte: toDbDate(q.from) } : {}), ...(q.to ? { lte: toDbDate(q.to) } : {}) } } : {}),
      ...(q.q ? { OR: [{ voucher_no: { contains: q.q, mode: 'insensitive' } }, { narration: { contains: q.q, mode: 'insensitive' } }] } : {}),
      ...(q.sourceType ? { source_type: q.sourceType } : {}),
      ...(q.sourceId ? { source_id: q.sourceId } : {}),
      ...(q.memberId ? { lines: { some: { member_id: q.memberId } } } : {}),
    };
    const [data, total] = await Promise.all([
      this.prisma.voucher.findMany({ where, orderBy: [{ value_date: 'desc' }, { posted_at: 'desc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.voucher.count({ where }),
    ]);
    const reversed = await this.prisma.voucher.findMany({ where: { reverses_voucher_id: { in: data.map((v) => v.id) } }, select: { reverses_voucher_id: true, voucher_no: true } });
    const revMap = new Map(reversed.map((r) => [r.reverses_voucher_id, r.voucher_no]));
    return { data: data.map((v) => ({ ...v, reversedBy: revMap.get(v.id) ?? null })), total, page: q.page, pageSize: q.pageSize };
  }

  async voucher(p: Principal, id: string) {
    const v = await this.prisma.voucher.findUnique({ where: { id }, include: { lines: { orderBy: { line_no: 'asc' } } } });
    if (!v) throw notFound('voucher');
    this.access.assert(p, 'accounting.vouchers.view', { branchId: v.branch_id });
    const accounts = await this.prisma.ledgerAccount.findMany({ where: { id: { in: v.lines.map((l) => l.account_id) } }, select: { id: true, code: true, name: true, name_gu: true } });
    const byId = new Map(accounts.map((a) => [a.id, a]));
    const reversal = await this.prisma.voucher.findFirst({ where: { reverses_voucher_id: id }, select: { id: true, voucher_no: true } });
    return { ...v, lines: v.lines.map((l) => ({ ...l, account: byId.get(l.account_id) })), reversal };
  }

  /** Correction by reversal (never by editing). Goes through maker-checker (VOUCHER_REVERSAL). */
  async requestReversal(p: Principal, id: string, reason: string, valueDate?: string | null) {
    const v = await this.prisma.voucher.findUnique({ where: { id } });
    if (!v) throw notFound('voucher');
    this.access.assert(p, 'accounting.vouchers.reverse', { branchId: v.branch_id, amount: v.total_amount.toFixed() });
    if (v.voucher_type === 'REVERSAL') throw new AppError('CANNOT_REVERSE_REVERSAL', HttpStatus.CONFLICT);
    if (await this.prisma.voucher.findFirst({ where: { reverses_voucher_id: id } })) throw new AppError('ALREADY_REVERSED', HttpStatus.CONFLICT);
    // Business documents (member admission, share txns…) are reversed through their own module so that
    // the business record and the ledger stay in step; only manual vouchers are reversed here.
    if (!['MANUAL', 'TEST'].includes(v.source_type)) {
      throw new AppError('IMMUTABLE_RECORD', HttpStatus.CONFLICT, { reason: 'REVERSE_FROM_SOURCE_MODULE', sourceType: v.source_type });
    }
    const date = valueDate ?? (await this.clock.today());
    return this.prisma.tx((tx) =>
      this.approvals.submit(tx, p, {
        actionCode: 'VOUCHER_REVERSAL',
        entityType: 'VOUCHER',
        entityId: id,
        branchId: v.branch_id,
        amount: v.total_amount.toFixed(),
        payload: { voucherId: id, reason, valueDate: date },
        summary: { voucherNo: v.voucher_no, amount: v.total_amount.toFixed(2), reason },
        remarks: reason,
      }),
    );
  }
}
