import { z } from 'zod';
import { compareAmounts, zAmount, zInt, zIsoDate, zOptionalText, zOptionalUuid, zPositiveAmount, zText, zUuid } from './primitives';


/** Voucher types a user may enter by hand. OPENING is the only way to enter opening balances (rules §5.8). */
export const MANUAL_VOUCHER_TYPES = ['JOURNAL', 'RECEIPT', 'PAYMENT', 'CONTRA', 'OPENING'] as const;
export type ManualVoucherType = (typeof MANUAL_VOUCHER_TYPES)[number];

export const CASH_FLOW_CATEGORIES = ['OPERATING', 'INVESTING', 'FINANCING'] as const;
export type CashFlowCategory = (typeof CASH_FLOW_CATEGORIES)[number];

export const BANK_STATEMENT_LINE_STATUSES = ['UNMATCHED', 'MATCHED', 'IGNORED'] as const;

/** Sum of zAmount strings in integer paise (never floating point). */
export function sumPaise(values: string[]): bigint {
  return values.reduce((s, v) => {
    const [i, f = ''] = v.split('.');
    return s + BigInt(i) * 100n + BigInt(f.padEnd(2, '0').slice(0, 2) || '0');
  }, 0n);
}

export const manualVoucherLineSchema = z.object({
  accountId: zUuid,
  drCr: z.enum(['DR', 'CR']),
  amount: zPositiveAmount,
  memberId: zOptionalUuid,
  narration: zOptionalText(300),
});

export const manualVoucherSchema = z
  .object({
    voucherType: z.enum(MANUAL_VOUCHER_TYPES),
    branchId: zUuid,
    valueDate: zIsoDate,
    narration: zText(500),
    lines: z.array(manualVoucherLineSchema).min(2, 'validation:voucherMinLines').max(100, 'validation:max'),
  })
  .superRefine((v, ctx) => {
    const dr = sumPaise(v.lines.filter((l) => l.drCr === 'DR').map((l) => l.amount));
    const cr = sumPaise(v.lines.filter((l) => l.drCr === 'CR').map((l) => l.amount));
    if (dr !== cr) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['lines'], message: 'validation:voucherUnbalanced' });
    if (!v.lines.some((l) => l.drCr === 'DR') || !v.lines.some((l) => l.drCr === 'CR')) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['lines'], message: 'validation:voucherBothSides' });
    }
  });
export type ManualVoucherInput = z.infer<typeof manualVoucherSchema>;

/** Report filters. `branchId` empty = every branch the user may see. */
export const periodReportQuerySchema = z.object({
  from: zIsoDate,
  to: zIsoDate,
  branchId: zOptionalUuid,
}).refine((q) => q.from <= q.to, { path: ['to'], message: 'validation:dateRange' });

export const asOfReportQuerySchema = z.object({ asOf: zIsoDate, branchId: zOptionalUuid });

export const ledgerQuerySchema = z.object({
  /** One of: a ledger account, the cash book (all cash accounts) or a bank account's book. */
  book: z.enum(['ACCOUNT', 'CASH', 'BANK']),
  accountId: zOptionalUuid,
  bankAccountId: zOptionalUuid,
  from: zIsoDate,
  to: zIsoDate,
  branchId: zOptionalUuid,
  page: zInt(1, 100000).default(1),
  pageSize: zInt(1, 500).default(100),
}).superRefine((q, ctx) => {
  if (q.from > q.to) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['to'], message: 'validation:dateRange' });
  if (q.book === 'ACCOUNT' && !q.accountId) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['accountId'], message: 'validation:required' });
  if (q.book === 'BANK' && !q.bankAccountId) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['bankAccountId'], message: 'validation:required' });
});

export const dayBookQuerySchema = z.object({
  from: zIsoDate,
  to: zIsoDate,
  branchId: zOptionalUuid,
  page: zInt(1, 100000).default(1),
  pageSize: zInt(1, 200).default(50),
}).refine((q) => q.from <= q.to, { path: ['to'], message: 'validation:dateRange' });

// ── Branch day-close ─────────────────────────────────────────────────────────
export const dayCloseSchema = z.object({
  branchId: zUuid,
  businessDate: zIsoDate,
  /** Cash physically counted at the end of the day. Must equal the book cash balance. */
  physicalCash: zAmount,
  remarks: zOptionalText(500),
});
export const dayReopenSchema = z.object({ reason: zText(500) });

// ── Bank reconciliation ──────────────────────────────────────────────────────
export const bankStatementLineSchema = z
  .object({
    txnDate: zIsoDate,
    description: zText(300),
    reference: zOptionalText(100),
    /** Withdrawal shown by the bank (money out). */
    debit: z.preprocess((v) => (v === '' || v === null || v === undefined ? '0' : v), zAmount),
    /** Deposit shown by the bank (money in). */
    credit: z.preprocess((v) => (v === '' || v === null || v === undefined ? '0' : v), zAmount),
    balance: z.preprocess((v) => (v === '' || v === undefined ? null : v), z.string().regex(/^-?\d{1,16}(\.\d{1,2})?$/, 'validation:amount').nullable()),
  })
  .refine((l) => (compareAmounts(l.debit, '0') > 0) !== (compareAmounts(l.credit, '0') > 0), { message: 'validation:statementOneSide' });

export const bankStatementImportSchema = z.object({
  bankAccountId: zUuid,
  fileName: zText(200),
  lines: z.array(bankStatementLineSchema).min(1, 'validation:required').max(5000, 'validation:max'),
});
export type BankStatementImportInput = z.infer<typeof bankStatementImportSchema>;

export const bankMatchSchema = z.object({ statementLineId: zUuid, ledgerEntryId: zUuid });
export const bankAutoMatchSchema = z.object({ bankAccountId: zUuid, toleranceDays: zInt(0, 15).default(3) });
export const bankReconQuerySchema = z.object({ bankAccountId: zUuid, asOf: zIsoDate });

// ── Year-end closing ─────────────────────────────────────────────────────────
export const fyCloseSchema = z.object({ remarks: zOptionalText(500) });
