import { HttpStatus, Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { FdAccountStatus, LoanStatus, RdAccountStatus, SavingsAccountStatus } from '@prisma/client';
import {
  CUSTOMER_APP_DEFAULTS,
  type CustomerAccountType,
  type CustomerAppSettings,
  type NomineeInput,
} from '@cssl/shared-validation';
import { fromDbDate } from '@cssl/database';
import { PrismaService } from '../../prisma/prisma.service';
import { AppError, notFound } from '../../common/errors';
import { Principal } from '../rbac/principal';
import { SettingsService } from '../settings/settings.service';
import { SocietyClock } from '../society/society-clock.service';
import { MembersService } from '../members/members.service';
import { SavingsService } from '../savings/savings.service';
import { RdService } from '../rd/rd.service';
import { FdService } from '../fd/fd.service';
import { LoansService } from '../loans/loans.service';
import { CollectionsService } from '../agents/collections.service';
import { CounterService } from '../counter/counter.service';
import { DocumentsService, type DocLanguage } from '../documents/documents.service';
import { StorageService } from '../files/storage.service';

/** Accounts a member sees in the app: opened ones (not pending approval or rejected). */
const VISIBLE_SAVINGS: SavingsAccountStatus[] = ['ACTIVE', 'FROZEN', 'CLOSED'];
const VISIBLE_RD: RdAccountStatus[] = ['ACTIVE', 'MATURED', 'CLOSED'];
const VISIBLE_FD: FdAccountStatus[] = ['ACTIVE', 'MATURED', 'CLOSED'];
/** Loans are shown from disbursement on; applications are handled by staff (owner's decision, Phase 15). */
const VISIBLE_LOAN: LoanStatus[] = ['ACTIVE', 'CLOSED'];

type Dec = { toFixed(): string } | null | undefined;
const dec = (v: Dec) => new Decimal(v ? v.toFixed() : 0);
const money = (d: Decimal) => d.toFixed(2);
const inRange = (d: Date, from?: string | null, to?: string | null) => {
  const s = fromDbDate(d);
  return (!from || s >= from) && (!to || s <= to);
};
type Json = Record<string, unknown>;
const termOf = (terms: unknown, key: string) => ((terms ?? {}) as Json)[key] ?? null;

/** A period statement of any account, or the document particular to the account type. */
export type CustomerAccountDoc = 'statement' | 'passbook' | 'receipt' | 'closure-certificate';

export interface OwnedAccount {
  type: CustomerAccountType;
  id: string;
  branchId: string;
  accountNo: string | null;
  status: string;
}

/**
 * The customer app's read side (rules §8: customers only read their own data). Every account is first proven to
 * belong to the signed-in member; the module services then compute balances, schedules and statements exactly as for
 * staff, under a read-only principal limited to that account's branch, and the answer is reduced to a whitelist of
 * fields (no staff names, approvals, guarantors, internal remarks or unmasked identifiers).
 */
@Injectable()
export class CustomerService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settingsService: SettingsService,
    private readonly clock: SocietyClock,
    private readonly members: MembersService,
    private readonly savings: SavingsService,
    private readonly rd: RdService,
    private readonly fd: FdService,
    private readonly loans: LoansService,
    private readonly collections: CollectionsService,
    private readonly counter: CounterService,
    private readonly documents: DocumentsService,
    private readonly storage: StorageService,
  ) {}

  /** The signed-in customer's member (a customer user is always linked to exactly one member). */
  memberId(p: Principal): string {
    if (p.userType !== 'CUSTOMER' || !p.memberId) throw new AppError('FORBIDDEN', HttpStatus.FORBIDDEN);
    return p.memberId;
  }

  /** A read-only principal allowed one view permission in one branch. Used only after ownership has been proven. */
  private viewer(p: Principal, permission: string, branchId: string): Principal {
    return new Principal(p.userId, p.userType, p.sessionId, p.username, p.fullName, p.memberId, null, [], [
      { permission, branchId, maxAmount: null, approvalLevel: null, isWrite: false, amountScoped: false, fromReadOnlyRole: false },
    ], false, p.preferredLanguage);
  }

  async appSettings(): Promise<CustomerAppSettings> {
    return (await this.settingsService.find('customer.app', await this.clock.today())) ?? CUSTOMER_APP_DEFAULTS;
  }

  /**
   * One of the member's visible accounts, or NOT_FOUND (an account of another member is indistinguishable from one
   * that does not exist).
   */
  async own(p: Principal, type: CustomerAccountType, id: string): Promise<OwnedAccount> {
    const memberId = this.memberId(p);
    const where = { id, member_id: memberId };
    const select = { id: true, branch_id: true, account_no: true, status: true } as const;
    const row =
      type === 'SAVINGS' ? await this.prisma.savingsAccount.findFirst({ where: { ...where, status: { in: VISIBLE_SAVINGS } }, select })
        : type === 'RD' ? await this.prisma.rdAccount.findFirst({ where: { ...where, status: { in: VISIBLE_RD } }, select })
          : type === 'FD' ? await this.prisma.fdAccount.findFirst({ where: { ...where, status: { in: VISIBLE_FD } }, select })
            : await this.prisma.loanAccount.findFirst({ where: { ...where, status: { in: VISIBLE_LOAN } }, select });
    if (!row) throw notFound('account');
    return { type, id: row.id, branchId: row.branch_id, accountNo: row.account_no, status: row.status };
  }

  // ── Profile and KYC ───────────────────────────────────────────────────────
  async profile(p: Principal) {
    const id = this.memberId(p);
    const m = await this.prisma.member.findUniqueOrThrow({
      where: { id },
      select: {
        id: true, member_no: true, member_type: true, title: true, full_name: true, full_name_gu: true, relative_name: true, relative_relation: true,
        gender: true, birth_date: true, occupation: true, mobile: true, alternate_mobile: true, email: true, pan: true, aadhaar_last4: true,
        preferred_language: true, status: true, admission_date: true, photo_file_id: true,
        branch: { select: { code: true, name: true, name_gu: true } },
        addresses: { select: { address_type: true, line1: true, line2: true, village_city: true, taluka: true, district: true, state: true, pincode: true } },
        nominees: {
          where: { deleted_at: null }, orderBy: { created_at: 'asc' },
          select: { name: true, name_gu: true, relationship: true, birth_date: true, share_percent: true, mobile: true, address: true, guardian_name: true, guardian_relation: true },
        },
        documents: {
          where: { deleted_at: null }, orderBy: { uploaded_at: 'desc' },
          select: { id: true, document_type: true, document_no_masked: true, verification_status: true, issue_date: true, expiry_date: true, uploaded_at: true },
        },
      },
    });
    const { pan, aadhaar_last4, ...rest } = m;
    const cfg = await this.appSettings();
    return {
      ...rest,
      // Masked even for the member: the phone may be seen by others (rules §9).
      pan_masked: pan ? `XXXXXX${pan.slice(6)}` : null,
      aadhaar_masked: aadhaar_last4 ? `XXXX XXXX ${aadhaar_last4}` : null,
      share_holding: await this.members.shareHolding(this.prisma, id),
      self_service: { nominees: cfg.nomineeSelfService, photo: cfg.photoSelfService },
    };
  }

  /** Society and branch contact details for the Support screen. */
  async support(p: Principal) {
    const id = this.memberId(p);
    const [society, member] = await Promise.all([
      this.prisma.society.findFirst({ select: { name: true, name_gu: true, registered_address: true, registered_address_gu: true, phone: true, email: true, website: true } }),
      this.prisma.member.findUniqueOrThrow({
        where: { id },
        select: { branch: { select: { code: true, name: true, name_gu: true, address: true, address_gu: true, phone: true, email: true } } },
      }),
    ]);
    return { society, branch: member.branch };
  }

  async replaceNominees(p: Principal, nominees: NomineeInput[]) {
    if (!(await this.appSettings()).nomineeSelfService) throw new AppError('CUSTOMER_SELF_SERVICE_DISABLED', HttpStatus.FORBIDDEN, { feature: 'nominees' });
    const rows = await this.members.replaceOwnNominees(this.memberId(p), p.userId, nominees);
    return rows.map((n) => ({
      name: n.name, name_gu: n.name_gu, relationship: n.relationship, birth_date: n.birth_date, share_percent: n.share_percent, mobile: n.mobile,
      address: n.address, guardian_name: n.guardian_name, guardian_relation: n.guardian_relation,
    }));
  }

  async replacePhoto(p: Principal, file: { buffer: Buffer; mimetype: string; originalname: string; size: number } | undefined) {
    if (!(await this.appSettings()).photoSelfService) throw new AppError('CUSTOMER_SELF_SERVICE_DISABLED', HttpStatus.FORBIDDEN, { feature: 'photo' });
    if (!file) throw new AppError('VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY, { field: 'file' });
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)) throw new AppError('FILE_TYPE_NOT_ALLOWED', HttpStatus.UNSUPPORTED_MEDIA_TYPE);
    const memberId = this.memberId(p);
    const m = await this.prisma.member.findUniqueOrThrow({ where: { id: memberId }, select: { status: true } });
    if (m.status !== 'ACTIVE') throw new AppError('MEMBER_NOT_ACTIVE', HttpStatus.CONFLICT);
    const saved = await this.storage.save(file, 'member-photo', p.userId);
    return this.members.setOwnPhoto(memberId, p.userId, saved.id);
  }

  // ── Accounts overview ─────────────────────────────────────────────────────
  async accounts(p: Principal) {
    const memberId = this.memberId(p);
    const scheme = { select: { name: true, name_gu: true } } as const;
    const [savings, rds, fds, loans, shares, asOf] = await Promise.all([
      this.prisma.savingsAccount.findMany({
        where: { member_id: memberId, status: { in: VISIBLE_SAVINGS } }, orderBy: { opened_date: 'asc' },
        select: { id: true, account_no: true, status: true, freeze_type: true, opened_date: true, closed_date: true, balance: true, scheme },
      }),
      this.prisma.rdAccount.findMany({
        where: { member_id: memberId, status: { in: VISIBLE_RD } }, orderBy: { opened_date: 'asc' },
        select: {
          id: true, account_no: true, status: true, frequency: true, installment_amount: true, installment_count: true, paid_installments: true,
          overdue_installments: true, opened_date: true, maturity_date: true, projected_maturity: true, balance: true, closed_date: true, scheme,
        },
      }),
      this.prisma.fdAccount.findMany({
        where: { member_id: memberId, status: { in: VISIBLE_FD } }, orderBy: { opened_date: 'asc' },
        select: {
          id: true, account_no: true, status: true, interest_type: true, payout_frequency: true, principal: true, interest_rate: true, opened_date: true,
          maturity_date: true, maturity_amount: true, balance: true, interest_payable: true, closed_date: true, scheme,
        },
      }),
      this.prisma.loanAccount.findMany({
        where: { member_id: memberId, status: { in: VISIBLE_LOAN } }, orderBy: { disbursement_date: 'asc' },
        select: {
          id: true, account_no: true, status: true, category: true, loan_amount: true, interest_rate: true, installment_amount: true, installment_count: true,
          disbursement_date: true, maturity_date: true, principal_outstanding: true, dpd: true, closed_date: true, product: scheme,
        },
      }),
      this.members.shareHolding(this.prisma, memberId),
      this.clock.today(),
    ]);
    const open = <T extends { status: string }>(rows: T[]) => rows.filter((r) => r.status !== 'CLOSED');
    const sum = <T>(rows: T[], f: (r: T) => Dec) => money(rows.reduce((s, r) => s.plus(dec(f(r))), new Decimal(0)));
    const totals = {
      savings: sum(open(savings), (r) => r.balance),
      rd: sum(open(rds), (r) => r.balance),
      // A non-cumulative FD's interest waiting to be paid out is also the member's money.
      fd: money(open(fds).reduce((s, r) => s.plus(dec(r.balance)).plus(dec(r.interest_payable)), new Decimal(0))),
      loans: sum(open(loans), (r) => r.principal_outstanding),
    };
    return {
      as_of: asOf,
      savings, rd: rds, fd: fds, loans, shares,
      totals: { ...totals, deposits: money(new Decimal(totals.savings).plus(totals.rd).plus(totals.fd)) },
    };
  }

  // ── Savings ───────────────────────────────────────────────────────────────
  async savingsAccount(p: Principal, id: string) {
    const own = await this.own(p, 'SAVINGS', id);
    const a = await this.savings.get(this.viewer(p, 'savings.view', own.branchId), id);
    return {
      id: a.id, account_no: a.account_no, status: a.status, freeze_type: a.freeze_type, opened_date: a.opened_date, closed_date: a.closed_date,
      balance: a.balance, last_txn_date: a.last_txn_date, interest_credited_to_date: a.interest_credited_to_date,
      scheme: { name: a.scheme.name, name_gu: a.scheme.name_gu }, branch: a.branch ? { name: a.branch.name, name_gu: a.branch.name_gu } : null,
      interest_rate: termOf(a.terms, 'interestRate'), min_balance: termOf(a.terms, 'minBalance'),
      // The app contract is the amount as a string, plus the date the accrual runs from.
      accrued_interest: a.accruedInterest?.amount ?? null, accrued_from: a.accruedInterest?.fromDate ?? null,
    };
  }

  async savingsStatement(p: Principal, id: string, from?: string | null, to?: string | null) {
    const own = await this.own(p, 'SAVINGS', id);
    const s = await this.savings.statement(this.viewer(p, 'savings.view', own.branchId), id, from, to);
    return {
      from: from ?? null, to: to ?? null, opening: s.opening, closing: s.closing,
      lines: s.lines.map((l) => ({
        id: l.id, txn_type: l.txn_type, value_date: l.value_date, amount: l.amount, balance: l.running, payment_mode: l.payment_mode,
        voucher_no: l.voucher_no, interest_from_date: l.interest_from_date, interest_to_date: l.interest_to_date,
      })),
    };
  }

  // ── Recurring deposits ────────────────────────────────────────────────────
  async rdAccount(p: Principal, id: string) {
    const own = await this.own(p, 'RD', id);
    const a = await this.rd.get(this.viewer(p, 'rd.view', own.branchId), id);
    return {
      id: a.id, account_no: a.account_no, status: a.status, frequency: a.frequency, installment_amount: a.installment_amount,
      installment_count: a.installment_count, opened_date: a.opened_date, first_due_date: a.first_due_date, maturity_date: a.maturity_date,
      projected_maturity: a.projected_maturity, balance: a.balance, total_deposited: a.total_deposited, late_fee_collected: a.late_fee_collected,
      paid_installments: a.paid_installments, overdue_installments: a.overdue_installments, closure_type: a.closure_type, closed_date: a.closed_date,
      interest_rate: termOf(a.terms, 'interestRate'),
      scheme: { name: a.scheme.name, name_gu: a.scheme.name_gu }, branch: a.branch ? { name: a.branch.name, name_gu: a.branch.name_gu } : null,
      renewal: a.renewal ? { account_no: a.renewal.account_no } : null,
      position: a.position,
      schedule: a.schedule,
    };
  }

  async rdTransactions(p: Principal, id: string, from?: string | null, to?: string | null) {
    await this.own(p, 'RD', id);
    return (await this.rd.txnRows(id))
      .filter((t) => inRange(t.value_date, from, to))
      .map((t) => ({
        id: t.id, txn_type: t.txn_type, value_date: t.value_date, amount: t.amount, late_fee: t.late_fee, penalty: t.penalty, cash_amount: t.cash_amount,
        balance_after: t.balance_after, payment_mode: t.payment_mode, voucher_no: t.voucher_no,
      }));
  }

  // ── Fixed deposits ────────────────────────────────────────────────────────
  async fdAccount(p: Principal, id: string) {
    const own = await this.own(p, 'FD', id);
    const a = await this.fd.get(this.viewer(p, 'fd.view', own.branchId), id);
    return {
      id: a.id, account_no: a.account_no, status: a.status, interest_type: a.interest_type, payout_frequency: a.payout_frequency, principal: a.principal,
      interest_rate: a.interest_rate, opened_date: a.opened_date, tenure_months: a.tenure_months, tenure_days: a.tenure_days, maturity_date: a.maturity_date,
      total_interest: a.total_interest, maturity_amount: a.maturity_amount, balance: a.balance, interest_payable: a.interest_payable,
      interest_posted: a.interest_posted, tds_deducted: a.tds_deducted, interest_paid: a.interest_paid, closure_type: a.closure_type,
      closed_date: a.closed_date, renewal_mode: a.renewal_mode,
      scheme: { name: a.scheme.name, name_gu: a.scheme.name_gu }, branch: a.branch ? { name: a.branch.name, name_gu: a.branch.name_gu } : null,
      renewal: a.renewal ? { account_no: a.renewal.account_no } : null,
      payouts: a.payouts.map((x) => ({ payout_no: x.payout_no, payout_date: x.payout_date, interest: x.interest, status: x.status })),
      position: a.position,
    };
  }

  async fdTransactions(p: Principal, id: string, from?: string | null, to?: string | null) {
    await this.own(p, 'FD', id);
    return (await this.fd.txnRows(id))
      .filter((t) => inRange(t.value_date, from, to))
      .map((t) => ({
        id: t.id, txn_type: t.txn_type, value_date: t.value_date, amount: t.amount, tds_amount: t.tds_amount, recovery_amount: t.recovery_amount,
        payable_amount: t.payable_amount, transfer_amount: t.transfer_amount, cash_amount: t.cash_amount, balance_after: t.balance_after,
        payable_after: t.payable_after, credit_to: t.credit_to, payment_mode: t.payment_mode, voucher_no: t.voucher_no,
      }));
  }

  // ── Loans ─────────────────────────────────────────────────────────────────
  async loanAccount(p: Principal, id: string) {
    const own = await this.own(p, 'LOAN', id);
    const a = await this.loans.get(this.viewer(p, 'loans.view', own.branchId), id);
    const position = a.position as { installments: { installmentNo: number; status: string; daysPastDue: number }[] } & Json | null;
    const live = new Map((position?.installments ?? []).map((i) => [i.installmentNo, i]));
    const { installments: _engineRows, ...positionSummary } = position ?? { installments: [] };
    return {
      id: a.id, account_no: a.account_no, application_no: a.application_no, status: a.status, category: a.category,
      product: { name: a.product.name, name_gu: a.product.name_gu },
      branch: a.branch ? { name: a.branch.name, name_gu: a.branch.name_gu } : null,
      loan_amount: a.loan_amount, interest_rate: a.interest_rate, installment_count: a.installment_count, installment_amount: a.installment_amount,
      sanction_date: a.sanction_date, disbursement_date: a.disbursement_date, first_due_date: a.first_due_date, maturity_date: a.maturity_date,
      scheduled_interest: a.scheduled_interest, processing_fee: a.processing_fee, fee_tax: a.fee_tax, net_disbursed: a.net_disbursed,
      schedule_revision: a.schedule_revision, principal_outstanding: a.principal_outstanding, interest_received: a.interest_received,
      penal_received: a.penal_received, charges_received: a.charges_received, advance_balance: a.advance_balance,
      closure_type: a.closure_type, closed_date: a.closed_date,
      position: position ? positionSummary : null,
      schedule: a.installments.map((i) => ({
        installment_no: i.installment_no, due_date: i.due_date, opening: i.opening, principal: i.principal, interest: i.interest, amount: i.amount,
        closing: i.closing, principal_paid: i.principal_paid, interest_paid: i.interest_paid, settled_date: i.settled_date,
        status: live.get(i.installment_no)?.status ?? (i.settled_date ? 'PAID' : null),
        days_past_due: live.get(i.installment_no)?.daysPastDue ?? 0,
      })),
    };
  }

  async loanTransactions(p: Principal, id: string, from?: string | null, to?: string | null) {
    await this.own(p, 'LOAN', id);
    return (await this.loans.txnRows(id))
      .filter((t) => inRange(t.value_date, from, to))
      .map((t) => ({
        id: t.id, txn_type: t.txn_type, value_date: t.value_date, amount: t.amount, principal: t.principal, interest: t.interest, penal: t.penal,
        charges: t.charges, advance: t.advance, prepaid_principal: t.prepaid_principal, fee: t.fee, foreclosure_charge: t.foreclosure_charge,
        fee_tax: t.fee_tax, principal_after: t.principal_after, payment_mode: t.payment_mode, voucher_no: t.voucher_no,
      }));
  }

  // ── Share capital and receipts ────────────────────────────────────────────
  async shares(p: Principal) {
    const memberId = this.memberId(p);
    const [holding, txns] = await Promise.all([
      this.members.shareHolding(this.prisma, memberId),
      this.prisma.shareCapitalTxn.findMany({
        where: { member_id: memberId, txn_status: 'POSTED' }, orderBy: [{ value_date: 'asc' }, { created_at: 'asc' }],
        select: { id: true, txn_type: true, share_count: true, face_value: true, amount: true, value_date: true, certificate_no: true },
      }),
    ]);
    return { holding, txns };
  }

  /**
   * Receipts the member was given, newest first: by field agents (posted, or awaiting the society's verification of a
   * digital payment) and at the branch counter (one receipt may pay several accounts). `kind` tells them apart.
   */
  async receipts(p: Principal, page: number, pageSize: number) {
    const memberId = this.memberId(p);
    const statuses = ['POSTED', 'PENDING_VERIFICATION'] as ('POSTED' | 'PENDING_VERIFICATION')[];
    const [ids, agentCount, counterCount] = await Promise.all([
      this.prisma.$queryRaw<{ id: string; kind: 'AGENT' | 'COUNTER' }[]>`
        SELECT id, kind FROM (
          SELECT id, 'AGENT' AS kind, value_date, collected_at AS at FROM cssl_agent_collections
           WHERE member_id = ${memberId}::uuid AND status IN ('POSTED', 'PENDING_VERIFICATION')
          UNION ALL
          SELECT id, 'COUNTER' AS kind, value_date, posted_at AS at FROM cssl_counter_receipts WHERE member_id = ${memberId}::uuid
        ) r
        ORDER BY value_date DESC, at DESC, id
        LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
      this.prisma.agentCollection.count({ where: { member_id: memberId, status: { in: statuses } } }),
      this.prisma.counterReceipt.count({ where: { member_id: memberId } }),
    ]);
    const agentIds = ids.filter((r) => r.kind === 'AGENT').map((r) => r.id);
    const counterIds = ids.filter((r) => r.kind === 'COUNTER').map((r) => r.id);
    const [agentRows, counterRows] = await Promise.all([
      agentIds.length
        ? this.prisma.agentCollection.findMany({
            where: { id: { in: agentIds } },
            select: {
              id: true, receipt_no: true, account_type: true, account_id: true, amount: true, late_fee: true, payment_mode: true, value_date: true,
              collected_at: true, status: true, agent: { select: { agent_code: true, user: { select: { full_name: true, full_name_gu: true } } } },
            },
          })
        : [],
      counterIds.length
        ? this.prisma.counterReceipt.findMany({ where: { id: { in: counterIds } }, include: { lines: { orderBy: { line_no: 'asc' } } } })
        : [],
    ]);
    const numbers = await this.accountNumbers([
      ...agentRows.map((r) => ({ type: r.account_type, id: r.account_id })),
      ...counterRows.flatMap((r) => r.lines.map((l) => ({ type: l.account_type, id: l.account_id }))),
    ]);
    const agentById = new Map(agentRows.map(({ agent, ...r }) => [r.id, {
      ...r, kind: 'AGENT' as const, total: money(dec(r.amount).plus(dec(r.late_fee))), account_no: numbers.get(r.account_id) ?? null,
      agent: { agent_code: agent.agent_code, full_name: agent.user.full_name, full_name_gu: agent.user.full_name_gu }, lines: null,
    }]));
    const counterById = new Map(counterRows.map((r) => [r.id, {
      id: r.id, kind: 'COUNTER' as const, receipt_no: r.receipt_no, value_date: r.value_date, payment_mode: r.payment_mode, status: 'POSTED' as const,
      total: money(dec(r.total_amount)), account_type: r.lines.length === 1 ? r.lines[0].account_type : null,
      account_no: r.lines.length === 1 ? numbers.get(r.lines[0].account_id) ?? null : null, agent: null,
      lines: r.lines.map((l) => ({ account_type: l.account_type, account_no: numbers.get(l.account_id) ?? null, total: money(dec(l.amount).plus(dec(l.late_fee))) })),
    }]));
    return {
      data: ids.map((r) => (r.kind === 'AGENT' ? agentById.get(r.id) : counterById.get(r.id))).filter((r) => !!r),
      page, pageSize, total: agentCount + counterCount,
    };
  }

  private async accountNumbers(items: { type: string; id: string }[]) {
    const ids = (t: string) => items.filter((i) => i.type === t).map((i) => i.id);
    const select = { id: true, account_no: true } as const;
    const rows = [
      ...(ids('RD').length ? await this.prisma.rdAccount.findMany({ where: { id: { in: ids('RD') } }, select }) : []),
      ...(ids('LOAN').length ? await this.prisma.loanAccount.findMany({ where: { id: { in: ids('LOAN') } }, select }) : []),
      ...(ids('SAVINGS').length ? await this.prisma.savingsAccount.findMany({ where: { id: { in: ids('SAVINGS') } }, select }) : []),
    ];
    return new Map(rows.map((r) => [r.id, r.account_no]));
  }

  // ── PDFs (the same documents staff print, for the member's own records) ───
  async receiptPdf(p: Principal, id: string, lang?: DocLanguage) {
    const memberId = this.memberId(p);
    const c = await this.prisma.agentCollection.findFirst({ where: { id, member_id: memberId }, select: { branch_id: true, status: true } });
    // Not an agent collection: a counter receipt of the member (or not found).
    if (!c) return this.documents.counterReceipt(await this.counter.memberReceiptData(memberId, id), lang, 'a5');
    const data = await this.collections.receiptData(this.viewer(p, 'agents.view', c.branch_id), id);
    return this.documents.agentReceipt(data, lang, 'a5');
  }

  async memberStatementPdf(p: Principal, lang?: DocLanguage, from?: string | null, to?: string | null) {
    const memberId = this.memberId(p);
    const m = await this.prisma.member.findUniqueOrThrow({ where: { id: memberId }, select: { branch_id: true } });
    const member = await this.members.get(this.viewer(p, 'members.view', m.branch_id), memberId);
    const ledger = await this.members.ledgerRows(memberId, from, to);
    return this.documents.memberDocument('statement', member, lang, { from, to, ledger });
  }

  async accountPdf(
    p: Principal, type: CustomerAccountType, id: string, doc: CustomerAccountDoc, lang?: DocLanguage, from?: string | null, to?: string | null,
  ) {
    const own = await this.own(p, type, id);
    if (doc === 'statement' && type !== 'SAVINGS') {
      // The same account view and transaction rows as the app screens, as a statement for the chosen period.
      const [account, txns] =
        type === 'RD' ? await Promise.all([this.rd.get(this.viewer(p, 'rd.view', own.branchId), id), this.rd.txnRows(id)])
          : type === 'FD' ? await Promise.all([this.fd.get(this.viewer(p, 'fd.view', own.branchId), id), this.fd.txnRows(id)])
            : await Promise.all([this.loans.get(this.viewer(p, 'loans.view', own.branchId), id), this.loans.txnRows(id)]);
      return this.documents.accountStatement(type, account, txns, lang, { from, to });
    }
    switch (type) {
      case 'SAVINGS': {
        const data = await this.savings.statement(this.viewer(p, 'savings.view', own.branchId), id, from, to);
        return this.documents.savingsDocument('statement', data, lang, { from, to });
      }
      case 'RD':
        return this.documents.rdDocument('passbook', await this.rd.documentData(this.viewer(p, 'rd.view', own.branchId), id), lang);
      case 'FD':
        return this.documents.fdDocument('receipt', await this.fd.documentData(this.viewer(p, 'fd.view', own.branchId), id), lang);
      case 'LOAN':
        if (own.status !== 'CLOSED') throw new AppError('CUSTOMER_DOCUMENT_NOT_AVAILABLE', HttpStatus.CONFLICT, { status: own.status });
        return this.documents.loanDocument(
          'closure-certificate',
          await this.loans.documentData(this.viewer(p, 'loans.view', own.branchId), id, 'closure-certificate'),
          lang,
        );
    }
  }
}
