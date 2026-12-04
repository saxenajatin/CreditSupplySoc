import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import Decimal from 'decimal.js';
import { createHash } from 'node:crypto';
import type { BankStatementImportInput } from '@cssl/shared-validation';
import { toDbDate } from '@cssl/database';
import { PrismaService } from '../../prisma/prisma.service';
import { AppError, notFound } from '../../common/errors';
import { Principal } from '../rbac/principal';
import { AccessService } from '../rbac/access.service';
import { AuditService } from '../audit/audit.service';

const MANAGE = 'accounting.bankReconciliation.manage';
const VIEW = 'accounting.books.view';
const dec = (v: Prisma.Decimal | null | undefined) => new Decimal(v ? v.toString() : 0);
const iso = (d: Date) => d.toISOString().slice(0, 10);
const dayDiff = (a: Date, b: Date) => Math.abs(Math.round((a.getTime() - b.getTime()) / 86_400_000));

interface OpenEntry { id: string; value_date: Date; posted_at: Date; debit: Prisma.Decimal; credit: Prisma.Decimal; voucher_no: string; narration: string }

/**
 * Bank reconciliation against imported statements. A statement deposit (credit) matches a debit to the bank's
 * ledger account and a withdrawal (debit) matches a credit, for the same amount; each side is matched at most once
 * (unique in the database). The ledger is never changed: entries missing from the books are posted by a voucher.
 */
@Injectable()
export class BankReconciliationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
  ) {}

  private async bank(p: Principal, bankAccountId: string, permission: string) {
    const bank = await this.prisma.bankAccount.findUnique({ where: { id: bankAccountId } });
    if (!bank) throw notFound('bankAccount');
    this.access.assert(p, permission, { branchId: bank.branch_id });
    return bank;
  }

  async import(p: Principal, dto: BankStatementImportInput) {
    const bank = await this.bank(p, dto.bankAccountId, MANAGE);
    // Identical rows inside one file (e.g. two equal transfers on a day) are told apart by their occurrence number,
    // so re-importing an overlapping statement skips the rows already loaded and keeps genuine repeats.
    const seen = new Map<string, number>();
    const rows = dto.lines.map((l, i) => {
      const debit = new Decimal(l.debit).toFixed(2);
      const credit = new Decimal(l.credit).toFixed(2);
      const balance = l.balance === null ? null : new Decimal(l.balance).toFixed(2);
      const key = [l.txnDate, l.description.trim(), l.reference ?? '', debit, credit, balance ?? ''].join('|');
      const n = (seen.get(key) ?? 0) + 1;
      seen.set(key, n);
      return { ...l, debit, credit, balance, lineNo: i + 1, hash: createHash('sha256').update(`${key}#${n}`).digest('hex') };
    });
    const existing = new Set(
      (await this.prisma.bankStatementLine.findMany({ where: { bank_account_id: bank.id, row_hash: { in: rows.map((r) => r.hash) } }, select: { row_hash: true } })).map((r) => r.row_hash),
    );
    const fresh = rows.filter((r) => !existing.has(r.hash));
    if (!fresh.length) throw new AppError('BANK_STATEMENT_EMPTY', HttpStatus.UNPROCESSABLE_ENTITY, { skipped: rows.length });
    const dates = fresh.map((r) => r.txnDate).sort();
    const result = await this.prisma.tx(async (tx) => {
      const imp = await tx.bankStatementImport.create({
        data: {
          bank_account_id: bank.id, file_name: dto.fileName, line_count: fresh.length, skipped_count: rows.length - fresh.length,
          from_date: toDbDate(dates[0]), to_date: toDbDate(dates[dates.length - 1]), created_by: p.userId,
        },
      });
      await tx.bankStatementLine.createMany({
        data: fresh.map((r) => ({
          import_id: imp.id, bank_account_id: bank.id, line_no: r.lineNo, txn_date: toDbDate(r.txnDate), description: r.description,
          reference: r.reference ?? null, debit: r.debit, credit: r.credit, balance: r.balance, row_hash: r.hash,
        })),
      });
      return imp;
    });
    await this.audit.record({ action: 'bankReconciliation.import', entityType: 'BANK_STATEMENT_IMPORT', entityId: result.id, after: result });
    return result;
  }

  async imports(p: Principal, bankAccountId: string) {
    await this.bank(p, bankAccountId, VIEW);
    return this.prisma.bankStatementImport.findMany({ where: { bank_account_id: bankAccountId }, orderBy: { created_at: 'desc' } });
  }

  async lines(p: Principal, q: { bankAccountId: string; status?: string | null }) {
    await this.bank(p, q.bankAccountId, VIEW);
    const lines = await this.prisma.bankStatementLine.findMany({
      where: { bank_account_id: q.bankAccountId, ...(q.status ? { status: q.status as 'UNMATCHED' | 'MATCHED' | 'IGNORED' } : {}) },
      orderBy: [{ txn_date: 'asc' }, { created_at: 'asc' }, { line_no: 'asc' }],
      take: 1000,
    });
    const entryIds = lines.flatMap((l) => (l.ledger_entry_id ? [l.ledger_entry_id] : []));
    const entries = entryIds.length
      ? await this.prisma.$queryRaw<{ id: string; value_date: Date; voucher_no: string }[]>`
          SELECT le.id, le.value_date, v.voucher_no FROM cssl_ledger_entries le JOIN cssl_accounting_vouchers v ON v.id = le.voucher_id
           WHERE le.id IN (${Prisma.join(entryIds.map((id) => Prisma.sql`${id}::uuid`))})`
      : [];
    const byId = new Map(entries.map((e) => [e.id, { valueDate: iso(e.value_date), voucherNo: e.voucher_no }]));
    return lines.map((l) => ({ ...l, matchedEntry: l.ledger_entry_id ? byId.get(l.ledger_entry_id) ?? null : null }));
  }

  private openEntries(glAccountId: string, branchId: string) {
    return this.prisma.$queryRaw<OpenEntry[]>`
      SELECT le.id, le.value_date, le.posted_at, le.debit, le.credit, v.voucher_no, v.narration
        FROM cssl_ledger_entries le
        JOIN cssl_accounting_vouchers v ON v.id = le.voucher_id
       WHERE le.account_id = ${glAccountId}::uuid AND le.branch_id = ${branchId}::uuid
         AND NOT EXISTS (SELECT 1 FROM cssl_bank_statement_lines s WHERE s.ledger_entry_id = le.id)
       ORDER BY le.value_date, le.posted_at
       LIMIT 2000`;
  }

  /** Ledger entries on the bank's account not yet matched to a statement line. */
  async unmatchedEntries(p: Principal, bankAccountId: string) {
    const bank = await this.bank(p, bankAccountId, VIEW);
    return (await this.openEntries(bank.gl_account_id, bank.branch_id)).map((e) => ({
      id: e.id, valueDate: iso(e.value_date), voucherNo: e.voucher_no, narration: e.narration, debit: dec(e.debit).toFixed(2), credit: dec(e.credit).toFixed(2),
    }));
  }

  /** Match each open statement line to the open ledger entry of the same amount and direction nearest in date. */
  async autoMatch(p: Principal, dto: { bankAccountId: string; toleranceDays: number }) {
    const bank = await this.bank(p, dto.bankAccountId, MANAGE);
    const lines = await this.prisma.bankStatementLine.findMany({ where: { bank_account_id: bank.id, status: 'UNMATCHED' }, orderBy: [{ txn_date: 'asc' }, { line_no: 'asc' }] });
    const entries = await this.openEntries(bank.gl_account_id, bank.branch_id);
    const used = new Set<string>();
    const pairs: { lineId: string; entryId: string }[] = [];
    for (const l of lines) {
      const deposit = dec(l.credit).gt(0);
      const amount = deposit ? dec(l.credit) : dec(l.debit);
      let best: OpenEntry | null = null;
      for (const e of entries) {
        if (used.has(e.id)) continue;
        if (!(deposit ? dec(e.debit) : dec(e.credit)).eq(amount)) continue;
        const diff = dayDiff(e.value_date, l.txn_date);
        if (diff > dto.toleranceDays) continue;
        if (!best || diff < dayDiff(best.value_date, l.txn_date)) best = e;
      }
      if (best) {
        used.add(best.id);
        pairs.push({ lineId: l.id, entryId: best.id });
      }
    }
    const matched = await this.prisma.tx(async (tx) => {
      let n = 0;
      for (const pr of pairs) {
        const r = await tx.bankStatementLine.updateMany({
          where: { id: pr.lineId, status: 'UNMATCHED' },
          data: { status: 'MATCHED', ledger_entry_id: pr.entryId, matched_by: p.userId, matched_at: new Date() },
        });
        n += r.count;
      }
      return n;
    });
    await this.audit.record({ action: 'bankReconciliation.autoMatch', entityType: 'BANK_ACCOUNT', entityId: bank.id, after: { matched } });
    return { matched, unmatchedLines: lines.length - matched };
  }

  async match(p: Principal, dto: { statementLineId: string; ledgerEntryId: string }) {
    const line = await this.prisma.bankStatementLine.findUnique({ where: { id: dto.statementLineId } });
    if (!line) throw notFound('statementLine');
    const bank = await this.bank(p, line.bank_account_id, MANAGE);
    const entry = await this.prisma.ledgerEntry.findUnique({ where: { id: dto.ledgerEntryId } });
    if (!entry || entry.account_id !== bank.gl_account_id || entry.branch_id !== bank.branch_id) {
      throw new AppError('BANK_MATCH_INVALID', HttpStatus.UNPROCESSABLE_ENTITY, { reason: 'ACCOUNT' });
    }
    const deposit = dec(line.credit).gt(0);
    const ok = deposit ? dec(entry.debit).eq(dec(line.credit)) : dec(entry.credit).eq(dec(line.debit));
    if (!ok) throw new AppError('BANK_MATCH_INVALID', HttpStatus.UNPROCESSABLE_ENTITY, { reason: 'AMOUNT' });
    try {
      const r = await this.prisma.bankStatementLine.updateMany({
        where: { id: line.id, status: 'UNMATCHED' },
        data: { status: 'MATCHED', ledger_entry_id: entry.id, matched_by: p.userId, matched_at: new Date() },
      });
      if (!r.count) throw new AppError('BANK_MATCH_INVALID', HttpStatus.CONFLICT, { reason: 'LINE_NOT_OPEN' });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new AppError('BANK_MATCH_INVALID', HttpStatus.CONFLICT, { reason: 'ENTRY_MATCHED' });
      }
      throw e;
    }
    await this.audit.record({ action: 'bankReconciliation.match', entityType: 'BANK_STATEMENT_LINE', entityId: line.id, after: { ledgerEntryId: entry.id } });
    return { ok: true };
  }

  /** UNMATCH (MATCHED → UNMATCHED), IGNORE (UNMATCHED → IGNORED: a bank item that will never be in the books) or RESTORE. */
  async setStatus(p: Principal, lineId: string, action: 'UNMATCH' | 'IGNORE' | 'RESTORE') {
    const line = await this.prisma.bankStatementLine.findUnique({ where: { id: lineId } });
    if (!line) throw notFound('statementLine');
    await this.bank(p, line.bank_account_id, MANAGE);
    const from = action === 'UNMATCH' ? 'MATCHED' : action === 'IGNORE' ? 'UNMATCHED' : 'IGNORED';
    const to = action === 'IGNORE' ? 'IGNORED' : 'UNMATCHED';
    const r = await this.prisma.bankStatementLine.updateMany({
      where: { id: lineId, status: from },
      data: { status: to, ledger_entry_id: null, matched_by: action === 'IGNORE' ? p.userId : null, matched_at: action === 'IGNORE' ? new Date() : null },
    });
    if (!r.count) throw new AppError('BANK_MATCH_INVALID', HttpStatus.CONFLICT, { reason: 'LINE_STATUS' });
    await this.audit.record({ action: `bankReconciliation.${action.toLowerCase()}`, entityType: 'BANK_STATEMENT_LINE', entityId: lineId, before: { status: line.status }, after: { status: to } });
    return { ok: true };
  }

  /**
   * Bank reconciliation statement as of a date:
   *   balance as per books
   *   − deposits in the books not yet credited by the bank
   *   + payments in the books not yet debited by the bank
   *   + bank credits not in the books − bank debits not in the books
   *   = balance as per bank (compared with the last statement balance on or before the date).
   */
  async statement(p: Principal, q: { bankAccountId: string; asOf: string }) {
    const bank = await this.bank(p, q.bankAccountId, VIEW);
    const [book] = await this.prisma.$queryRaw<{ b: Prisma.Decimal | null }[]>`
      SELECT SUM(debit - credit) AS b FROM cssl_ledger_entries
       WHERE account_id = ${bank.gl_account_id}::uuid AND branch_id = ${bank.branch_id}::uuid AND value_date <= ${q.asOf}::date`;
    // Book entries not cleared by the bank by the date (unmatched, or matched to a later statement line).
    const bookOpen = await this.prisma.$queryRaw<OpenEntry[]>`
      SELECT le.id, le.value_date, le.posted_at, le.debit, le.credit, v.voucher_no, v.narration
        FROM cssl_ledger_entries le
        JOIN cssl_accounting_vouchers v ON v.id = le.voucher_id
        LEFT JOIN cssl_bank_statement_lines s ON s.ledger_entry_id = le.id
       WHERE le.account_id = ${bank.gl_account_id}::uuid AND le.branch_id = ${bank.branch_id}::uuid
         AND le.value_date <= ${q.asOf}::date
         AND (s.id IS NULL OR s.txn_date > ${q.asOf}::date)
       ORDER BY le.value_date, le.posted_at`;
    // Bank lines by the date not (yet) in the books.
    const bankOpen = await this.prisma.$queryRaw<{ id: string; txn_date: Date; description: string; reference: string | null; debit: Prisma.Decimal; credit: Prisma.Decimal; status: string }[]>`
      SELECT s.id, s.txn_date, s.description, s.reference, s.debit, s.credit, s.status::text AS status
        FROM cssl_bank_statement_lines s
        LEFT JOIN cssl_ledger_entries le ON le.id = s.ledger_entry_id
       WHERE s.bank_account_id = ${bank.id}::uuid AND s.txn_date <= ${q.asOf}::date
         AND (s.ledger_entry_id IS NULL OR le.value_date > ${q.asOf}::date)
       ORDER BY s.txn_date, s.line_no`;
    const last = await this.prisma.bankStatementLine.findFirst({
      where: { bank_account_id: bank.id, txn_date: { lte: toDbDate(q.asOf) }, balance: { not: null } },
      orderBy: [{ txn_date: 'desc' }, { created_at: 'desc' }, { line_no: 'desc' }],
    });

    const sum = <T>(rows: T[], f: (r: T) => Prisma.Decimal) => rows.reduce((s, r) => s.plus(dec(f(r))), new Decimal(0));
    const bookBalance = dec(book?.b);
    const depositsNotCredited = sum(bookOpen, (e) => e.debit);
    const paymentsNotDebited = sum(bookOpen, (e) => e.credit);
    const bankCreditsNotInBooks = sum(bankOpen, (l) => l.credit);
    const bankDebitsNotInBooks = sum(bankOpen, (l) => l.debit);
    const computedBank = bookBalance.minus(depositsNotCredited).plus(paymentsNotDebited).plus(bankCreditsNotInBooks).minus(bankDebitsNotInBooks);
    const statementBalance = last?.balance ? dec(last.balance) : null;
    return {
      bankAccount: bank, asOf: q.asOf,
      bookBalance: bookBalance.toFixed(2),
      depositsNotCredited: depositsNotCredited.toFixed(2),
      paymentsNotDebited: paymentsNotDebited.toFixed(2),
      bankCreditsNotInBooks: bankCreditsNotInBooks.toFixed(2),
      bankDebitsNotInBooks: bankDebitsNotInBooks.toFixed(2),
      computedBankBalance: computedBank.toFixed(2),
      statementBalance: statementBalance?.toFixed(2) ?? null,
      statementBalanceDate: last ? iso(last.txn_date) : null,
      difference: statementBalance ? statementBalance.minus(computedBank).toFixed(2) : null,
      bookItems: bookOpen.map((e) => ({ id: e.id, valueDate: iso(e.value_date), voucherNo: e.voucher_no, narration: e.narration, debit: dec(e.debit).toFixed(2), credit: dec(e.credit).toFixed(2) })),
      bankItems: bankOpen.map((l) => ({ id: l.id, txnDate: iso(l.txn_date), description: l.description, reference: l.reference, debit: dec(l.debit).toFixed(2), credit: dec(l.credit).toFixed(2), status: l.status })),
    };
  }
}
