import { z } from 'zod';
import { paymentSchema } from './members';
import {
  compareAmounts,
  zAmount,
  zInt,
  zIsoDate,
  zOptionalInt,
  zOptionalText,
  zOptionalUuid,
  zPositiveAmount,
  zRate,
  zText,
  zUuid,
} from './primitives';

const optionalAmount = z.preprocess((v) => (v === '' || v === undefined ? null : v), zAmount.nullable());

export const SAVINGS_INTEREST_METHODS = ['DAILY_PRODUCT', 'MIN_BALANCE_MONTHLY'] as const;
export const SAVINGS_DAY_COUNT_BASES = ['ACT_365F', 'ACT_360', 'ACT_ACT', '30_360'] as const;
export const INTEREST_POSTING_FREQUENCIES = ['MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'YEARLY'] as const;
export const ROUNDING_MODES = ['HALF_UP', 'HALF_EVEN', 'HALF_DOWN', 'UP', 'DOWN', 'CEIL', 'FLOOR'] as const;
export const SAVINGS_FREEZE_TYPES = ['DEBIT', 'TOTAL'] as const;
export const SAVINGS_ACCOUNT_STATUSES = ['PENDING_APPROVAL', 'ACTIVE', 'FROZEN', 'CLOSED', 'REJECTED'] as const;

/** Months between interest credits for each posting frequency. */
export const POSTING_FREQUENCY_MONTHS: Record<(typeof INTEREST_POSTING_FREQUENCIES)[number], number> = {
  MONTHLY: 1,
  QUARTERLY: 3,
  HALF_YEARLY: 6,
  YEARLY: 12,
};

/**
 * Savings scheme terms (rules §7: configuration, not code). Accounts copy these terms when they are
 * opened, so a later scheme change never alters an existing account.
 */
export const savingsTermsSchema = z
  .object({
    interestRate: zRate,
    interestMethod: z.enum(SAVINGS_INTEREST_METHODS),
    dayCountBasis: z.enum(SAVINGS_DAY_COUNT_BASES),
    /** MIN_BALANCE_MONTHLY: lowest balance from this day of the month to month end. */
    minBalanceFromDay: zInt(1, 31),
    postingFrequency: z.enum(INTEREST_POSTING_FREQUENCIES),
    /** Interest below this amount is not credited (carried forward to the next period). */
    minInterestPosting: zAmount,
    roundingMode: z.enum(ROUNDING_MODES),
    roundingUnit: z.enum(['0.01', '0.05', '0.10', '0.50', '1']),
    minOpeningBalance: zAmount,
    minBalance: zAmount,
    maxBalance: optionalAmount,
    maxDepositPerTxn: optionalAmount,
    maxWithdrawalPerTxn: optionalAmount,
    maxWithdrawalsPerMonth: zOptionalInt(1, 1000),
    /** Withdrawals strictly above this amount go through maker-checker; blank = never. */
    withdrawalApprovalAbove: optionalAmount,
    /** Credit interest earned since the last credit when the account is closed. */
    interestOnClosure: z.boolean(),
  })
  .refine((v) => v.maxBalance === null || compareAmounts(v.maxBalance, v.minOpeningBalance) >= 0, {
    message: 'validation:maxBalanceBelowMin',
    path: ['maxBalance'],
  });
export type SavingsTerms = z.infer<typeof savingsTermsSchema>;

export const savingsSchemeSchema = z.object({
  code: z.preprocess(
    (v) => (typeof v === 'string' ? v.trim().toUpperCase() : v),
    z.string().regex(/^[A-Z0-9_-]{2,20}$/, 'validation:code'),
  ),
  name: zText(150),
  nameGu: zOptionalText(150),
  description: zOptionalText(1000),
  status: z.enum(['ACTIVE', 'INACTIVE']).default('ACTIVE'),
  terms: savingsTermsSchema,
});
export type SavingsSchemeInput = z.infer<typeof savingsSchemeSchema>;

export const savingsOpenSchema = z.object({
  memberId: zUuid,
  schemeId: zUuid,
  openingDate: zIsoDate,
  openingDeposit: zAmount,
  payment: paymentSchema,
  remarks: zOptionalText(500),
});
export type SavingsOpenInput = z.infer<typeof savingsOpenSchema>;

export const savingsTxnSchema = z.object({
  amount: zPositiveAmount,
  valueDate: zIsoDate,
  payment: paymentSchema,
  remarks: zOptionalText(500),
});
export type SavingsTxnInput = z.infer<typeof savingsTxnSchema>;

export const SAVINGS_STATUS_ACTIONS = ['FREEZE', 'UNFREEZE'] as const;
export const savingsStatusChangeSchema = z
  .object({
    action: z.enum(SAVINGS_STATUS_ACTIONS),
    freezeType: z.preprocess((v) => (v === '' ? null : v), z.enum(SAVINGS_FREEZE_TYPES).nullable().optional()),
    reason: zText(1000),
  })
  .refine((v) => v.action !== 'FREEZE' || !!v.freezeType, { message: 'validation:required', path: ['freezeType'] });
export type SavingsStatusChangeInput = z.infer<typeof savingsStatusChangeSchema>;

export const savingsClosureSchema = z.object({
  closureDate: zIsoDate,
  reason: zText(1000),
  payment: paymentSchema,
});
export type SavingsClosureInput = z.infer<typeof savingsClosureSchema>;

export const savingsInterestRunSchema = z.object({
  periodEnd: zIsoDate,
  schemeId: zOptionalUuid,
  branchId: zOptionalUuid,
});
export type SavingsInterestRunInput = z.infer<typeof savingsInterestRunSchema>;

export const savingsListQuerySchema = z.object({
  page: zInt(1, 100000).default(1),
  pageSize: zInt(1, 200).default(25),
  q: zOptionalText(100),
  branchId: zOptionalUuid,
  schemeId: zOptionalUuid,
  memberId: zOptionalUuid,
  status: z.preprocess((v) => (v === '' ? undefined : v), z.enum(SAVINGS_ACCOUNT_STATUSES).optional()),
});
export type SavingsListQuery = z.infer<typeof savingsListQuerySchema>;
