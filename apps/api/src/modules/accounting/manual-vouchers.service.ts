import { HttpStatus, Injectable, OnModuleInit } from '@nestjs/common';
import type { ApprovalRequest, Prisma } from '@prisma/client';
import Decimal from 'decimal.js';
import type { ManualVoucherInput, ManualVoucherType } from '@cssl/shared-validation';
import { toDbDate } from '@cssl/database';
import { PrismaService, Tx } from '../../prisma/prisma.service';
import { AppError, notFound } from '../../common/errors';
import { Principal } from '../rbac/principal';
import { AccessService } from '../rbac/access.service';
import { ApprovalsService } from '../approvals/approvals.service';
import { SocietyClock } from '../society/society-clock.service';
import { PostingService } from './posting.service';

type Db = PrismaService | Tx;
type Line = ManualVoucherInput['lines'][number];

const invalid = (code: ConstructorParameters<typeof AppError>[0], params?: Record<string, unknown>) =>
  new AppError(code, HttpStatus.UNPROCESSABLE_ENTITY, params);

/**
 * Vouchers entered by hand (rules §5): journal, receipt, payment, contra and the opening-balance voucher.
 * Every request goes through maker-checker (MANUAL_VOUCHER) and is posted by cssl_sp_post_voucher with
 * source MANUAL / request id, so it can later be corrected only by a reversal.
 *
 * Line rules by type (cash-like = a cash account or a bank account's ledger account):
 *  - RECEIPT: every debit line is cash-like, no credit line is;   - PAYMENT: the reverse;
 *  - CONTRA: every line is cash-like;                            - JOURNAL: no line is cash-like;
 *  - OPENING: dated the first day of the first financial year, balance-sheet accounts only, and may use
 *    accounts closed to manual vouchers (it is the only way to bring in opening balances).
 */
@Injectable()
export class ManualVouchersService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly approvals: ApprovalsService,
    private readonly posting: PostingService,
    private readonly clock: SocietyClock,
  ) {}

  onModuleInit() {
    this.approvals.register('MANUAL_VOUCHER', {
      execute: (tx, req, checkerId) => this.postApproved(tx, req, checkerId),
      onReject: async (tx, req) => {
        await tx.manualVoucher.updateMany({
          where: { id: req.entity_id!, approval_status: 'SUBMITTED' },
          data: { approval_status: 'REJECTED', transaction_status: 'FAILED', decided_at: new Date() },
        });
      },
    });
  }

  static permissionFor(type: ManualVoucherType) {
    return type === 'OPENING' ? 'accounting.openingBalances.manage' : 'accounting.vouchers.create';
  }

  async create(p: Principal, dto: ManualVoucherInput) {
    const total = dto.lines.filter((l) => l.drCr === 'DR').reduce((s, l) => s.plus(l.amount), new Decimal(0));
    const perm = ManualVouchersService.permissionFor(dto.voucherType);
    this.access.assert(p, perm, { branchId: dto.branchId, amount: perm === 'accounting.vouchers.create' ? total : undefined });
    await this.validate(this.prisma, dto);

    return this.prisma.tx(async (tx) => {
      const requestNo = (await tx.$queryRaw<{ n: string }[]>`
        SELECT cssl_fn_next_number('MANUAL_VOUCHER', ${dto.branchId}::uuid, ${dto.valueDate}::date) AS n`)[0].n;
      const mv = await tx.manualVoucher.create({
        data: {
          request_no: requestNo,
          voucher_type: dto.voucherType,
          branch_id: dto.branchId,
          value_date: toDbDate(dto.valueDate),
          narration: dto.narration,
          lines: dto.lines.map((l) => ({ accountId: l.accountId, drCr: l.drCr, amount: new Decimal(l.amount).toFixed(2), memberId: l.memberId ?? null, narration: l.narration ?? null })),
          total_amount: total.toFixed(2),
          created_by: p.userId,
        },
      });
      const res = await this.approvals.submit(tx, p, {
        actionCode: 'MANUAL_VOUCHER',
        entityType: 'MANUAL_VOUCHER',
        entityId: mv.id,
        branchId: dto.branchId,
        amount: total,
        payload: { manualVoucherId: mv.id },
        summary: { requestNo, voucherType: dto.voucherType, valueDate: dto.valueDate, total: total.toFixed(2), narration: dto.narration, lineCount: dto.lines.length },
      });
      await tx.manualVoucher.update({ where: { id: mv.id }, data: { approval_id: res.approvalId } });
      return { ...res, manualVoucherId: mv.id, requestNo };
    });
  }

  async list(p: Principal, q: { page: number; pageSize: number; branchId?: string | null; status?: string | null }) {
    const where: Prisma.ManualVoucherWhereInput = {
      ...this.access.branchFilter(p, 'accounting.vouchers.view'),
      ...(q.branchId ? { branch_id: q.branchId } : {}),
      ...(q.status ? { approval_status: q.status as Prisma.ManualVoucherWhereInput['approval_status'] } : {}),
    };
    const [data, total] = await Promise.all([
      this.prisma.manualVoucher.findMany({ where, orderBy: { created_at: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.manualVoucher.count({ where }),
    ]);
    const vouchers = await this.prisma.voucher.findMany({ where: { id: { in: data.flatMap((m) => (m.voucher_id ? [m.voucher_id] : [])) } }, select: { id: true, voucher_no: true } });
    const noById = new Map(vouchers.map((v) => [v.id, v.voucher_no]));
    return { data: data.map((m) => ({ ...m, voucherNo: m.voucher_id ? noById.get(m.voucher_id) ?? null : null })), total, page: q.page, pageSize: q.pageSize };
  }

  async get(p: Principal, id: string) {
    const mv = await this.prisma.manualVoucher.findUnique({ where: { id } });
    if (!mv) throw notFound('manualVoucher');
    this.access.assert(p, 'accounting.vouchers.view', { branchId: mv.branch_id });
    const lines = mv.lines as unknown as Line[];
    const accounts = await this.prisma.ledgerAccount.findMany({ where: { id: { in: lines.map((l) => l.accountId) } }, select: { id: true, code: true, name: true, name_gu: true } });
    const byId = new Map(accounts.map((a) => [a.id, a]));
    const voucher = mv.voucher_id ? await this.prisma.voucher.findUnique({ where: { id: mv.voucher_id }, select: { id: true, voucher_no: true } }) : null;
    return { ...mv, lines: lines.map((l) => ({ ...l, account: byId.get(l.accountId) ?? null })), voucher };
  }

  /** Runs inside the final approval's transaction. */
  private async postApproved(tx: Tx, req: ApprovalRequest, checkerId: string | null) {
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM cssl_manual_vouchers WHERE id = ${req.entity_id}::uuid FOR UPDATE`;
    if (!rows.length) throw notFound('manualVoucher');
    const mv = await tx.manualVoucher.findUniqueOrThrow({ where: { id: rows[0].id } });
    if (mv.approval_status !== 'SUBMITTED') throw new AppError('MANUAL_VOUCHER_NOT_PENDING', HttpStatus.CONFLICT);
    const valueDate = mv.value_date.toISOString().slice(0, 10);
    const lines = mv.lines as unknown as Line[];
    const dto: ManualVoucherInput = { voucherType: mv.voucher_type as ManualVoucherType, branchId: mv.branch_id, valueDate, narration: mv.narration, lines };
    // Re-check: accounts, bank accounts or the calendar may have changed while the request was pending.
    await this.validate(tx, dto);
    const voucherId = await this.posting.post(tx, {
      eventCode: 'MANUAL_VOUCHER',
      voucherType: dto.voucherType,
      branchId: mv.branch_id,
      valueDate,
      narration: mv.narration,
      source: { type: 'MANUAL', id: mv.id, purpose: 'POST' },
      createdBy: mv.created_by,
      approvedBy: checkerId,
      approvalId: req.id,
      manual: dto.voucherType !== 'OPENING',
      lines: lines.map((l) => ({ accountId: l.accountId, drCr: l.drCr, amount: l.amount, memberId: l.memberId ?? null, narration: l.narration ?? null })),
    });
    await tx.manualVoucher.update({
      where: { id: mv.id },
      data: { approval_status: 'APPROVED', transaction_status: 'POSTED', voucher_id: voucherId, decided_at: new Date() },
    });
    return { voucherId, manualVoucherId: mv.id };
  }

  private async validate(db: Db, dto: ManualVoucherInput) {
    const today = await this.clock.today();
    if (dto.valueDate > today) throw invalid('VOUCHER_FUTURE_DATE');
    const branch = await db.branch.findUnique({ where: { id: dto.branchId } });
    if (!branch || branch.status !== 'ACTIVE') throw notFound('branch');

    const ids = [...new Set(dto.lines.map((l) => l.accountId))];
    const accounts = await db.ledgerAccount.findMany({ where: { id: { in: ids } } });
    const byId = new Map(accounts.map((a) => [a.id, a]));
    for (const id of ids) {
      const a = byId.get(id);
      if (!a) throw new AppError('ACCOUNT_NOT_FOUND', HttpStatus.NOT_FOUND);
      if (!a.is_postable || a.status !== 'ACTIVE') throw invalid('ACCOUNT_NOT_POSTABLE', { account: a.code });
      if (dto.voucherType !== 'OPENING' && !a.allow_manual_posting) throw invalid('ACCOUNT_MANUAL_POSTING_BLOCKED', { account: a.code });
    }
    const cashLike = (l: Line) => byId.get(l.accountId)!.is_cash || byId.get(l.accountId)!.is_bank;
    const dr = dto.lines.filter((l) => l.drCr === 'DR');
    const cr = dto.lines.filter((l) => l.drCr === 'CR');
    switch (dto.voucherType) {
      case 'RECEIPT':
        if (!dr.every(cashLike) || cr.some(cashLike)) throw invalid('VOUCHER_RULE_RECEIPT');
        break;
      case 'PAYMENT':
        if (!cr.every(cashLike) || dr.some(cashLike)) throw invalid('VOUCHER_RULE_PAYMENT');
        break;
      case 'CONTRA':
        if (!dto.lines.every(cashLike)) throw invalid('VOUCHER_RULE_CONTRA');
        break;
      case 'JOURNAL':
        if (dto.lines.some(cashLike)) throw invalid('VOUCHER_RULE_JOURNAL');
        break;
      case 'OPENING': {
        const pl = dto.lines.find((l) => ['INCOME', 'EXPENSE'].includes(byId.get(l.accountId)!.nature));
        if (pl) throw invalid('VOUCHER_RULE_OPENING', { account: byId.get(pl.accountId)!.code });
        const first = await db.financialYear.findFirst({ orderBy: { start_date: 'asc' } });
        if (!first || first.start_date.toISOString().slice(0, 10) !== dto.valueDate) {
          throw invalid('OPENING_DATE_INVALID', { date: first ? first.start_date.toISOString().slice(0, 10) : null });
        }
        break;
      }
    }

    // A bank account's ledger account can only be used by its own branch.
    const bankIds = ids.filter((id) => byId.get(id)!.is_bank);
    if (bankIds.length) {
      const banks = await db.bankAccount.findMany({ where: { gl_account_id: { in: bankIds } } });
      for (const id of bankIds) {
        const b = banks.find((x) => x.gl_account_id === id);
        if (!b || b.status !== 'ACTIVE' || b.branch_id !== dto.branchId) throw invalid('VOUCHER_BANK_BRANCH', { account: byId.get(id)!.code });
      }
    }

    const memberIds = [...new Set(dto.lines.flatMap((l) => (l.memberId ? [l.memberId] : [])))];
    if (memberIds.length && (await db.member.count({ where: { id: { in: memberIds } } })) !== memberIds.length) throw notFound('member');

    // Calendar checks before the request waits for a checker (the database enforces them again at posting).
    await db.$queryRaw`SELECT o_period_id FROM cssl_fn_open_period(${dto.valueDate}::date)`;
    const closed = await db.branchDayClose.findUnique({ where: { branch_id_business_date: { branch_id: dto.branchId, business_date: toDbDate(dto.valueDate) } } });
    if (closed?.status === 'CLOSED') throw new AppError('BRANCH_DAY_CLOSED', HttpStatus.CONFLICT);
  }
}
