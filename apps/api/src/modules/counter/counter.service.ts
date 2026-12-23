import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { Prisma, type AgentAccountType } from '@prisma/client';
import { randomBytes } from 'node:crypto';
import Decimal from 'decimal.js';
import type { CounterCollectionInput, CounterReceiptListQuery } from '@cssl/shared-validation';
import { fromDbDate, toDbDate } from '@cssl/database';
import { PrismaService, Tx } from '../../prisma/prisma.service';
import { AppError, notFound } from '../../common/errors';
import { ENV, type Env } from '../../config/env';
import { Principal } from '../rbac/principal';
import { AccessService } from '../rbac/access.service';
import { AuditService } from '../audit/audit.service';
import { SocietyClock } from '../society/society-clock.service';
import { RdService } from '../rd/rd.service';
import { SavingsService } from '../savings/savings.service';
import { LoanServicingService } from '../loans/loan-servicing.service';
import { AgentsService } from '../agents/agents.service';

const money = (v: { toFixed(n: number): string }) => v.toFixed(2);
const dec = (v: Prisma.Decimal | Decimal | string | null | undefined) => new Decimal(v === null || v === undefined ? 0 : v.toString());

/** The permission a counter line needs, per account type (the same one as a single counter posting). */
const COLLECT_PERMISSION: Record<AgentAccountType, 'rd.collect' | 'savings.deposit' | 'loans.repay'> = {
  RD: 'rd.collect',
  SAVINGS: 'savings.deposit',
  LOAN: 'loans.repay',
};
/** Receipts are member records: reading them needs members.view in the receipt's branch. */
const VIEW_PERMISSION = 'members.view';

/** Amounts as 2-decimal strings (Prisma decimals would print without trailing zeros). */
function amounts<R extends { total_amount: Prisma.Decimal; lines?: { amount: Prisma.Decimal; late_fee: Prisma.Decimal }[] }>(r: R) {
  return {
    ...r,
    total_amount: money(r.total_amount),
    ...(r.lines ? { lines: r.lines.map((l) => ({ ...l, amount: money(l.amount), late_fee: money(l.late_fee) })) } : {}),
  };
}

interface AccountRow {
  type: AgentAccountType;
  id: string;
  memberId: string;
  branchId: string;
  status: string;
}

/**
 * Counter (branch) collections: a member pays at the branch and staff post the payment to one or more of the member's
 * RD, loan and savings accounts in one transaction, then hand over one receipt (number, QR verification, PDF).
 * No agent is involved: cash goes to the branch cash account and other modes to the society's bank account, exactly as
 * a single counter posting does. Each line posts through the account's own service, so schedules, late fees, limits,
 * value-date rules and vouchers are the same as on the account screens.
 */
@Injectable()
export class CounterService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly clock: SocietyClock,
    private readonly agents: AgentsService,
    private readonly rd: RdService,
    private readonly savings: SavingsService,
    private readonly loans: LoanServicingService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  private nextNumber(tx: Tx, series: string, branchId: string, date: string) {
    return tx.$queryRaw<{ n: string }[]>`SELECT cssl_fn_next_number(${series}, ${branchId}::uuid, ${date}::date) AS n`.then((r) => r[0].n);
  }

  private async loadMember(id: string) {
    const m = await this.prisma.member.findUnique({
      where: { id },
      select: { id: true, member_no: true, full_name: true, full_name_gu: true, mobile: true, status: true, branch_id: true },
    });
    if (!m) throw notFound('member');
    return m;
  }

  /** Accounts of the member that can take money at the counter today, with what is due on RD and loan accounts. */
  async accounts(p: Principal, memberId: string) {
    const member = await this.loadMember(memberId);
    this.access.assert(p, VIEW_PERMISSION, { branchId: member.branch_id });
    const member0 = { select: { id: true } } as const;
    const [savings, rds, loans] = await Promise.all([
      this.prisma.savingsAccount.findMany({
        where: { member_id: memberId, OR: [{ status: 'ACTIVE' }, { status: 'FROZEN', freeze_type: { not: 'TOTAL' } }] },
        include: { member: member0 }, orderBy: { opened_date: 'asc' },
      }),
      this.prisma.rdAccount.findMany({ where: { member_id: memberId, status: 'ACTIVE' }, include: { member: member0 }, orderBy: { opened_date: 'asc' } }),
      this.prisma.loanAccount.findMany({ where: { member_id: memberId, status: 'ACTIVE' }, include: { member: member0 }, orderBy: { created_at: 'asc' } }),
    ]);
    const items = [
      ...savings.map((a) => ({ type: 'SAVINGS' as const, id: a.id, branchId: a.branch_id })),
      ...rds.map((a) => ({ type: 'RD' as const, id: a.id, branchId: a.branch_id })),
      ...loans.map((a) => ({ type: 'LOAN' as const, id: a.id, branchId: a.branch_id })),
    ];
    const today = await this.clock.today();
    const [info, dues] = await Promise.all([this.agents.accountsInfo(this.prisma, items), this.agents.accountDues(this.prisma, items, today)]);
    return {
      today,
      member: { id: member.id, memberNo: member.member_no, fullName: member.full_name, fullNameGu: member.full_name_gu, status: member.status, branchId: member.branch_id },
      accounts: items.map((i) => {
        const a = info.get(i.id)!;
        return {
          accountType: i.type, accountId: i.id, branchId: i.branchId, accountNo: a.accountNo, status: a.status, product: a.product, productGu: a.productGu,
          installmentAmount: a.installmentAmount, due: dues.get(i.id) ?? null,
          /** Whether the signed-in user may take money for this account (permission in the account's branch). */
          canCollect: p.canInBranch(COLLECT_PERMISSION[i.type], i.branchId),
        };
      }),
    };
  }

  private async loadAccounts(db: Tx | PrismaService, lines: { accountType: AgentAccountType; accountId: string }[]): Promise<Map<string, AccountRow>> {
    const ids = (t: AgentAccountType) => lines.filter((l) => l.accountType === t).map((l) => l.accountId);
    const select = { id: true, member_id: true, branch_id: true, status: true } as const;
    const out = new Map<string, AccountRow>();
    const put = (type: AgentAccountType, a: { id: string; member_id: string; branch_id: string; status: string }) =>
      out.set(`${type}:${a.id}`, { type, id: a.id, memberId: a.member_id, branchId: a.branch_id, status: a.status });
    if (ids('RD').length) for (const a of await db.rdAccount.findMany({ where: { id: { in: ids('RD') } }, select })) put('RD', a);
    if (ids('SAVINGS').length) for (const a of await db.savingsAccount.findMany({ where: { id: { in: ids('SAVINGS') } }, select })) put('SAVINGS', a);
    if (ids('LOAN').length) for (const a of await db.loanAccount.findMany({ where: { id: { in: ids('LOAN') } }, select })) put('LOAN', a);
    return out;
  }

  /** Post one line through the account's own service; cash to the branch cash account, other modes to the bank. */
  private async postLine(
    tx: Tx,
    line: { accountType: AgentAccountType; accountId: string; amount: Decimal; lateFee: Decimal },
    common: { valueDate: string; payment: { paymentMode: CounterCollectionInput['payment']['paymentMode']; bankAccountId: string | null; paymentRef: string }; remarks: string | null; createdBy: string },
    today: string,
  ): Promise<{ txnId: string; voucherId: string }> {
    const { valueDate, payment, remarks, createdBy } = common;
    if (line.accountType === 'RD') {
      const txn = await this.rd.collectInTx(tx, line.accountId, { amount: line.amount, lateFee: line.lateFee, valueDate, payment, remarks, createdBy }, today);
      return { txnId: txn.id, voucherId: txn.voucher_id! };
    }
    if (line.accountType === 'SAVINGS') {
      const txn = await this.savings.depositInTx(tx, line.accountId, { amount: line.amount, valueDate, payment, remarks, createdBy }, today);
      return { txnId: txn.id, voucherId: txn.voucher_id };
    }
    const { txn } = await this.loans.repayInTx(tx, line.accountId, { amount: line.amount, valueDate, payment, remarks, createdBy }, today);
    return { txnId: txn.id, voucherId: txn.voucher_id };
  }

  /**
   * Take a payment at the counter. Every line must be an account of the member, in one branch, and the user needs the
   * account's own collection permission (amount ceilings apply to the receipt's total per permission). All lines post
   * in one transaction with the receipt: if any line is refused, nothing is posted. Replays of the same
   * Idempotency-Key return the first receipt (interceptor).
   */
  async collect(p: Principal, dto: CounterCollectionInput) {
    const member = await this.loadMember(dto.memberId);
    const accounts = await this.loadAccounts(this.prisma, dto.lines);
    const lines = dto.lines.map((l, i) => {
      const a = accounts.get(`${l.accountType}:${l.accountId}`);
      if (!a || a.memberId !== member.id) {
        throw new AppError('VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY, undefined, [{ field: `lines.${i}.accountId`, code: 'validation:counterAccountNotMember' }]);
      }
      return { ...l, branchId: a.branchId, amount: new Decimal(l.amount), lateFee: new Decimal(l.lateFee) };
    });
    const branches = new Set(lines.map((l) => l.branchId));
    if (branches.size > 1) throw new AppError('COUNTER_MIXED_BRANCHES', HttpStatus.UNPROCESSABLE_ENTITY);
    const branchId = lines[0].branchId;
    // Amount ceilings apply to everything one permission takes on this receipt, not line by line.
    const byPermission = new Map<string, Decimal>();
    for (const l of lines) {
      const perm = COLLECT_PERMISSION[l.accountType];
      byPermission.set(perm, (byPermission.get(perm) ?? new Decimal(0)).plus(l.amount).plus(l.lateFee));
    }
    for (const [perm, sum] of byPermission) this.access.assert(p, perm, { branchId, amount: money(sum) });

    const today = await this.clock.today();
    if (dto.valueDate > today) throw new AppError('VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY, undefined, [{ field: 'valueDate', code: 'validation:futureDate' }]);
    const total = lines.reduce((s, l) => s.plus(l.amount).plus(l.lateFee), new Decimal(0));
    const cash = dto.payment.paymentMode === 'CASH';
    const bankAccountId = cash ? null : dto.payment.bankAccountId ?? null;

    const receipt = await this.prisma.tx(async (tx) => {
      const receiptNo = await this.nextNumber(tx, 'RECEIPT', branchId, dto.valueDate);
      // Cash: the receipt number is the payment reference on every account transaction; otherwise the bank reference.
      const paymentRef = cash ? receiptNo : dto.payment.paymentRef!;
      const posted: { txnId: string; voucherId: string }[] = [];
      for (const l of lines) {
        posted.push(await this.postLine(
          tx, l, { valueDate: dto.valueDate, payment: { paymentMode: dto.payment.paymentMode, bankAccountId, paymentRef }, remarks: dto.remarks ?? null, createdBy: p.userId }, today,
        ));
      }
      return tx.counterReceipt.create({
        data: {
          receipt_no: receiptNo, verify_token: randomBytes(18).toString('base64url'), branch_id: branchId, member_id: member.id,
          value_date: toDbDate(dto.valueDate), payment_mode: dto.payment.paymentMode, payment_ref: cash ? null : dto.payment.paymentRef ?? null,
          bank_account_id: bankAccountId, total_amount: money(total), line_count: lines.length, remarks: dto.remarks ?? null, created_by: p.userId,
          lines: {
            create: lines.map((l, i) => ({
              line_no: i + 1, account_type: l.accountType, account_id: l.accountId, amount: money(l.amount), late_fee: money(l.lateFee),
              source_txn_id: posted[i].txnId, voucher_id: posted[i].voucherId,
            })),
          },
        },
        include: { lines: { orderBy: { line_no: 'asc' } } },
      });
    });
    await this.audit.record({ action: 'counter.collect', entityType: 'COUNTER_RECEIPT', entityId: receipt.id, after: receipt });
    return amounts(receipt);
  }

  async list(p: Principal, q: CounterReceiptListQuery) {
    if (!p.hasAny(VIEW_PERMISSION)) throw new AppError('FORBIDDEN', HttpStatus.FORBIDDEN, { permission: VIEW_PERMISSION });
    const where: Prisma.CounterReceiptWhereInput = {
      ...this.access.branchWhere(p, VIEW_PERMISSION, q.branchId),
      ...(q.memberId ? { member_id: q.memberId } : {}),
      ...(q.from || q.to ? { value_date: { ...(q.from ? { gte: toDbDate(q.from) } : {}), ...(q.to ? { lte: toDbDate(q.to) } : {}) } } : {}),
      ...(q.q
        ? {
            OR: [
              { receipt_no: { contains: q.q, mode: 'insensitive' } }, { payment_ref: { contains: q.q, mode: 'insensitive' } },
              { member: { member_no: { contains: q.q, mode: 'insensitive' } } }, { member: { full_name: { contains: q.q, mode: 'insensitive' } } },
            ],
          }
        : {}),
    };
    const [rows, count, sums] = await Promise.all([
      this.prisma.counterReceipt.findMany({
        where, orderBy: [{ value_date: 'desc' }, { posted_at: 'desc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize,
        include: { member: { select: { id: true, member_no: true, full_name: true, full_name_gu: true } } },
      }),
      this.prisma.counterReceipt.count({ where }),
      this.prisma.counterReceipt.aggregate({ where, _sum: { total_amount: true } }),
    ]);
    const users = await this.userNames(rows.map((r) => r.created_by));
    return {
      data: rows.map((r) => ({ ...amounts(r), created_by_name: users.get(r.created_by) ?? null })),
      total: count, page: q.page, pageSize: q.pageSize,
      totals: { amount: money(dec(sums._sum.total_amount)) },
    };
  }

  private async userNames(ids: string[]) {
    const users = await this.prisma.user.findMany({ where: { id: { in: [...new Set(ids)] } }, select: { id: true, full_name: true } });
    return new Map(users.map((u) => [u.id, u.full_name]));
  }

  /** One receipt with its lines (account no., product, voucher), the branch and who took the money. */
  async get(p: Principal, id: string) {
    const r = await this.prisma.counterReceipt.findUnique({
      where: { id },
      include: {
        member: { select: { id: true, member_no: true, full_name: true, full_name_gu: true, mobile: true } },
        lines: { orderBy: { line_no: 'asc' } },
      },
    });
    if (!r) throw notFound('receipt');
    this.access.assert(p, VIEW_PERMISSION, { branchId: r.branch_id });
    return this.detail(r);
  }

  private async detail(r: Prisma.CounterReceiptGetPayload<{ include: { member: { select: { id: true; member_no: true; full_name: true; full_name_gu: true; mobile: true } }; lines: true } }>) {
    const [info, branch, bank, users, vouchers] = await Promise.all([
      this.agents.accountsInfo(this.prisma, r.lines.map((l) => ({ type: l.account_type, id: l.account_id }))),
      this.prisma.branch.findUniqueOrThrow({ where: { id: r.branch_id }, select: { code: true, name: true, name_gu: true } }),
      r.bank_account_id ? this.prisma.bankAccount.findUnique({ where: { id: r.bank_account_id }, select: { id: true, bank_name: true, account_no: true } }) : null,
      this.userNames([r.created_by]),
      this.prisma.voucher.findMany({ where: { id: { in: r.lines.map((l) => l.voucher_id) } }, select: { id: true, voucher_no: true } }),
    ]);
    const vno = new Map(vouchers.map((v) => [v.id, v.voucher_no]));
    return {
      ...r,
      total_amount: money(r.total_amount),
      branch,
      bank_account: bank,
      created_by_name: users.get(r.created_by) ?? null,
      lines: r.lines.map((l) => {
        const a = info.get(l.account_id);
        return { ...l, amount: money(l.amount), late_fee: money(l.late_fee), total: money(dec(l.amount).plus(dec(l.late_fee))), voucher_no: vno.get(l.voucher_id) ?? null, account: a ? { accountNo: a.accountNo, product: a.product, productGu: a.productGu } : null };
      }),
    };
  }

  /** Data for the receipt PDF, with the public verification link for the QR code. */
  async receiptData(p: Principal, id: string) {
    const r = await this.get(p, id);
    return { ...r, verifyUrl: `${this.env.RECEIPT_VERIFY_URL.replace(/\/$/, '')}/${r.verify_token}` };
  }

  /** The signed-in member's own receipt (customer app), without staff permissions. */
  async memberReceiptData(memberId: string, id: string) {
    const r = await this.prisma.counterReceipt.findFirst({
      where: { id, member_id: memberId },
      include: { member: { select: { id: true, member_no: true, full_name: true, full_name_gu: true, mobile: true } }, lines: { orderBy: { line_no: 'asc' } } },
    });
    if (!r) throw notFound('receipt');
    const d = await this.detail(r);
    return { ...d, verifyUrl: `${this.env.RECEIPT_VERIFY_URL.replace(/\/$/, '')}/${r.verify_token}` };
  }

  /** Public receipt check (QR code): minimal, masked facts so a member can confirm the receipt is genuine. */
  async verifyReceipt(token: string) {
    const r = await this.prisma.counterReceipt.findUnique({ where: { verify_token: token }, include: { member: { select: { full_name: true } }, lines: { orderBy: { line_no: 'asc' } } } });
    if (!r) return { valid: false };
    const info = await this.agents.accountsInfo(this.prisma, r.lines.map((l) => ({ type: l.account_type, id: l.account_id })));
    const mask = (no: string | null | undefined) => (no && no.length > 4 ? `••••${no.slice(-4)}` : no ?? '');
    const branch = await this.prisma.branch.findUnique({ where: { id: r.branch_id }, select: { name: true, name_gu: true } });
    const society = await this.prisma.society.findFirst({ select: { name: true, name_gu: true } });
    const maskName = (n: string) => n.split(/\s+/).filter(Boolean).map((w, i) => (i === 0 ? w : `${w[0]}.`)).join(' ');
    return {
      valid: true,
      kind: 'COUNTER' as const,
      receiptNo: r.receipt_no,
      valueDate: fromDbDate(r.value_date),
      amount: money(dec(r.total_amount)),
      paymentMode: r.payment_mode,
      memberName: maskName(r.member.full_name),
      lines: r.lines.map((l) => ({ accountType: l.account_type, accountNo: mask(info.get(l.account_id)?.accountNo), amount: money(dec(l.amount).plus(dec(l.late_fee))) })),
      branch,
      society,
    };
  }
}
