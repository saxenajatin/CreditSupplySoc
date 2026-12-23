import { z } from 'zod';
import { AGENT_ACCOUNT_TYPES, zReceiptPaper } from './agents';
import { paymentSchema } from './members';
import { zAmount, zDocLanguage, zInt, zIsoDate, zOptionalText, zOptionalUuid, zPositiveAmount, zUuid } from './primitives';

const blankToUndefined = (v: unknown) => (v === '' ? undefined : v);
const optionalDate = z.preprocess(blankToUndefined, zIsoDate.optional().nullable());

/** Accounts that can be paid at the counter (the same ones an agent collects for). */
export const COUNTER_ACCOUNT_TYPES = AGENT_ACCOUNT_TYPES;
export type CounterAccountType = (typeof COUNTER_ACCOUNT_TYPES)[number];
/** Most accounts one receipt may pay. */
export const COUNTER_MAX_LINES = 20;

export const counterLineSchema = z
  .object({
    accountType: z.enum(COUNTER_ACCOUNT_TYPES),
    accountId: zUuid,
    amount: zPositiveAmount,
    /** RD late fee collected with the installment (society income, never credited to the deposit). */
    lateFee: z.preprocess((v) => (v === '' || v === undefined || v === null ? '0' : v), zAmount),
  })
  .refine((v) => v.accountType === 'RD' || !/[1-9]/.test(v.lateFee), { message: 'validation:lateFeeRdOnly', path: ['lateFee'] });
export type CounterLineInput = z.infer<typeof counterLineSchema>;

/**
 * A member pays at the branch counter: one payment (cash, or a bank receipt already in the society's account) spread
 * over one or more of the member's RD, loan and savings accounts. All lines post together and the member gets one receipt.
 */
export const counterCollectionSchema = z
  .object({
    memberId: zUuid,
    valueDate: zIsoDate,
    payment: paymentSchema,
    remarks: zOptionalText(500),
    lines: z.array(counterLineSchema).min(1, 'validation:counterNoLines').max(COUNTER_MAX_LINES, 'validation:counterTooManyLines'),
  })
  .refine((v) => new Set(v.lines.map((l) => `${l.accountType}:${l.accountId}`)).size === v.lines.length, {
    message: 'validation:counterDuplicateAccount',
    path: ['lines'],
  });
export type CounterCollectionInput = z.infer<typeof counterCollectionSchema>;

export const counterReceiptListQuerySchema = z.object({
  page: zInt(1, 100000).default(1),
  pageSize: zInt(1, 200).default(25),
  /** Receipt no., payment reference, member no. or name. */
  q: zOptionalText(100),
  branchId: zOptionalUuid,
  memberId: zOptionalUuid,
  from: optionalDate,
  to: optionalDate,
});
export type CounterReceiptListQuery = z.infer<typeof counterReceiptListQuerySchema>;

/** Receipt PDF language and paper (A5 sheet, default; or a 58 / 80 mm thermal roll). */
export const counterReceiptPdfQuerySchema = z.object({ lang: zDocLanguage.optional(), paper: zReceiptPaper.optional() });
export type CounterReceiptPdfQuery = z.infer<typeof counterReceiptPdfQuerySchema>;
