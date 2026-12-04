import { HttpStatus, Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';
import { Tx } from '../../prisma/prisma.service';
import { AppError } from '../../common/errors';

export type PaymentModeInput = 'CASH' | 'BANK_TRANSFER' | 'CHEQUE' | 'UPI' | 'INTERNAL_TRANSFER';

/** How money is received or paid. `agentId` (internal only, never from a request body) = cash collected by that agent. */
export interface SettlementPayment {
  paymentMode: PaymentModeInput;
  bankAccountId?: string | null;
  agentId?: string | null;
}

/** Ledger side of a receipt or payment: the account plus the sub-ledger it is tracked under. */
export interface SettlementSide {
  accountId: string;
  subLedgerType: string | null;
  subLedgerId: string | null;
}

export interface PostingLine {
  /** Either a mapping component (resolved via cssl_accounting_mappings) or an explicit account id. */
  component?: string;
  accountId?: string;
  drCr: 'DR' | 'CR';
  amount: Decimal.Value;
  memberId?: string | null;
  subLedgerType?: string | null;
  subLedgerId?: string | null;
  narration?: string | null;
}

export interface PostingRequest {
  eventCode: string;
  schemeKey?: string | null;
  voucherType: 'JOURNAL' | 'RECEIPT' | 'PAYMENT' | 'CONTRA' | 'PURCHASE' | 'SALES' | 'OPENING';
  branchId: string;
  valueDate: string;
  narration: string;
  source: { type: string; id: string; purpose: string };
  createdBy: string;
  approvedBy?: string | null;
  approvalId?: string | null;
  manual?: boolean;
  lines: PostingLine[];
}

/**
 * The only way application code creates ledger postings (rules §5). Resolves accounts from the
 * configurable mappings, drops zero lines, verifies balance with decimal arithmetic and calls the
 * database procedure cssl_sp_post_voucher inside the caller's transaction.
 */
@Injectable()
export class PostingService {
  async resolveAccount(tx: Tx, eventCode: string, schemeKey: string | null | undefined, component: string, valueDate: string) {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT cssl_fn_resolve_mapping(${eventCode}, ${schemeKey ?? '*'}, ${component}, ${valueDate}::date) AS id`;
    return rows[0].id;
  }

  /** Ledger account that receives/pays money for a payment mode (cash → mapping; bank modes → bank GL). */
  async settlementAccount(tx: Tx, mode: PaymentModeInput, bankAccountId: string | null | undefined, valueDate: string, branchId: string) {
    if (mode === 'CASH') return this.resolveAccount(tx, 'SETTLEMENT', null, 'CASH', valueDate);
    if (mode === 'INTERNAL_TRANSFER') throw new AppError('VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY, { field: 'paymentMode' });
    if (!bankAccountId) throw new AppError('BANK_ACCOUNT_REQUIRED', HttpStatus.UNPROCESSABLE_ENTITY);
    const bank = await tx.bankAccount.findUnique({ where: { id: bankAccountId } });
    if (!bank || bank.status !== 'ACTIVE' || bank.branch_id !== branchId) {
      throw new AppError('BANK_ACCOUNT_REQUIRED', HttpStatus.UNPROCESSABLE_ENTITY, { reason: 'INVALID_BANK_ACCOUNT' });
    }
    return bank.gl_account_id;
  }

  /**
   * Settlement side for a receipt: cash collected by an agent goes to agent clearing (mapping AGENT_COLLECTION /
   * AGENT_CLEARING, sub-ledger AGENT_CLR = agent) until the agent settles; everything else to cash or the bank GL.
   */
  async settlementSide(tx: Tx, payment: SettlementPayment, valueDate: string, branchId: string): Promise<SettlementSide> {
    if (payment.agentId) {
      if (payment.paymentMode !== 'CASH') throw new AppError('VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY, { field: 'paymentMode' });
      const accountId = await this.resolveAccount(tx, 'AGENT_COLLECTION', null, 'AGENT_CLEARING', valueDate);
      return { accountId, subLedgerType: 'AGENT_CLR', subLedgerId: payment.agentId };
    }
    const accountId = await this.settlementAccount(tx, payment.paymentMode, payment.bankAccountId, valueDate, branchId);
    return { accountId, subLedgerType: null, subLedgerId: null };
  }

  async post(tx: Tx, req: PostingRequest): Promise<string> {
    const lines = [];
    let dr = new Decimal(0);
    let cr = new Decimal(0);
    for (const l of req.lines) {
      const amount = new Decimal(l.amount);
      if (amount.isZero()) continue;
      if (amount.isNeg() || amount.decimalPlaces() > 2) {
        throw new AppError('VOUCHER_INVALID_AMOUNT', HttpStatus.UNPROCESSABLE_ENTITY);
      }
      const accountId = l.accountId ?? (l.component ? await this.resolveAccount(tx, req.eventCode, req.schemeKey, l.component, req.valueDate) : null);
      if (!accountId) throw new AppError('ACCOUNTING_MAPPING_MISSING', HttpStatus.UNPROCESSABLE_ENTITY);
      if (l.drCr === 'DR') dr = dr.plus(amount);
      else cr = cr.plus(amount);
      lines.push({
        accountId,
        drCr: l.drCr,
        amount: amount.toFixed(2),
        memberId: l.memberId ?? null,
        subLedgerType: l.subLedgerType ?? null,
        subLedgerId: l.subLedgerId ?? null,
        narration: l.narration ?? null,
      });
    }
    if (!dr.eq(cr)) throw new AppError('UNBALANCED_VOUCHER', HttpStatus.UNPROCESSABLE_ENTITY, { debit: dr.toFixed(2), credit: cr.toFixed(2) });

    const payload = {
      voucherType: req.voucherType,
      branchId: req.branchId,
      valueDate: req.valueDate,
      narration: req.narration,
      eventCode: req.eventCode,
      sourceType: req.source.type,
      sourceId: req.source.id,
      sourcePurpose: req.source.purpose,
      createdBy: req.createdBy,
      approvedBy: req.approvedBy ?? null,
      approvalId: req.approvalId ?? null,
      manual: req.manual ?? false,
      lines,
    };
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT cssl_sp_post_voucher(${JSON.stringify(payload)}::jsonb) AS id`;
    return rows[0].id;
  }

  async reverse(tx: Tx, voucherId: string, reason: string, userId: string, approvalId: string | null, valueDate?: string | null) {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT cssl_sp_reverse_voucher(${voucherId}::uuid, ${valueDate ?? null}::date, ${reason}, ${userId}::uuid, ${approvalId}::uuid) AS id`;
    return rows[0].id;
  }
}
