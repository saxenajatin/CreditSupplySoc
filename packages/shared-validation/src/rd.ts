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
import { ROUNDING_MODES, SAVINGS_DAY_COUNT_BASES } from './savings';

const blankToNull = (v: unknown) => (v === '' || v === undefined ? null : v);
const optionalAmount = z.preprocess(blankToNull, zAmount.nullable());
const optionalPositiveAmount = z.preprocess(blankToNull, zPositiveAmount.nullable());
const optionalRate = z.preprocess(blankToNull, zRate.nullable());

export const RD_FREQUENCIES = ['DAILY', 'WEEKLY', 'MONTHLY'] as const;
/** DAILY / WEEKLY: SKIP drops non-working days from the schedule; NEXT / PREVIOUS move the installment; NONE ignores the calendar. */
export const RD_DAY_HOLIDAY_RULES = ['SKIP', 'NEXT', 'PREVIOUS', 'NONE'] as const;
/** MONTHLY and maturity: a due date on a non-working day moves (or stays with NONE). */
export const RD_DATE_ADJUST_RULES = ['NONE', 'NEXT', 'PREVIOUS', 'MODIFIED_FOLLOWING'] as const;
export const RD_HOLIDAY_RULES = ['SKIP', 'NEXT', 'PREVIOUS', 'NONE', 'MODIFIED_FOLLOWING'] as const;
export const RD_MONTH_END_RULES = ['CLAMP', 'NEXT_MONTH_FIRST'] as const;
export const RD_INTEREST_METHODS = ['SIMPLE_RUNNING_BALANCE', 'COMPOUND_RUNNING_BALANCE'] as const;
export const RD_COMPOUNDING_FREQUENCIES = ['MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'YEARLY'] as const;
export const RD_BROKEN_PERIOD_METHODS = ['SIMPLE', 'FRACTIONAL_COMPOUND'] as const;
export const RD_MATURITY_RULES = ['LAST_DUE_DATE', 'ONE_PERIOD_AFTER_LAST_DUE'] as const;
export const RD_LATE_FEE_TYPES = ['NONE', 'FLAT_PER_INSTALLMENT', 'PERCENT_OF_INSTALLMENT', 'PER_DAY', 'PER_HUNDRED_PER_MONTH'] as const;
export const RD_LATE_FEE_COUNT_FROM = ['DUE_DATE', 'GRACE_END'] as const;
export const RD_MONTH_COUNTING = ['COMPLETED', 'STARTED'] as const;
export const RD_DEFAULT_MODES = ['TOTAL', 'CONSECUTIVE'] as const;
export const RD_PREMATURE_RATE_MODES = ['CONTRACTED', 'REDUCTION', 'FIXED'] as const;
export const RD_PENALTY_BASES = ['DEPOSITS', 'DEPOSITS_PLUS_INTEREST'] as const;
export const RD_ROUNDING_UNITS = ['0.01', '0.05', '0.10', '0.50', '1'] as const;
export const RD_ACCOUNT_STATUSES = ['PENDING_APPROVAL', 'ACTIVE', 'MATURED', 'CLOSED', 'REJECTED'] as const;
export const RD_CLOSURE_TYPES = ['MATURITY', 'PREMATURE'] as const;
export const RD_INSTALLMENT_STATUSES = ['PAID', 'PARTIAL', 'DUE', 'OVERDUE', 'UPCOMING'] as const;

/**
 * Recurring-deposit scheme terms (rules §7: configuration, not code). Daily, weekly and monthly schemes are
 * independent masters with their own rules; an account copies the terms of its scheme when it is opened.
 * Fields that do not apply to the chosen frequency are ignored.
 */
export const rdTermsSchema = z
  .object({
    frequency: z.enum(RD_FREQUENCIES),
    /** Weekly: collection weekdays, 0 = Sunday … 6 = Saturday. One installment per listed weekday. */
    collectionWeekdays: z.array(zInt(0, 6)).max(7).default([]),
    /** Monthly: due day of the month; blank = the day of the opening date. */
    dueDayOfMonth: zOptionalInt(1, 31),
    monthEndRule: z.enum(RD_MONTH_END_RULES),
    holidayRule: z.enum(RD_HOLIDAY_RULES),
    minInstallments: zInt(1, 3660),
    maxInstallments: zInt(1, 3660),
    minInstallmentAmount: zPositiveAmount,
    maxInstallmentAmount: optionalPositiveAmount,
    /** The installment must be a multiple of this amount; blank = any amount. */
    installmentMultiple: optionalPositiveAmount,

    interestRate: zRate,
    interestMethod: z.enum(RD_INTEREST_METHODS),
    compoundingFrequency: z.enum(RD_COMPOUNDING_FREQUENCIES),
    brokenPeriod: z.enum(RD_BROKEN_PERIOD_METHODS),
    dayCountBasis: z.enum(SAVINGS_DAY_COUNT_BASES),
    roundingMode: z.enum(ROUNDING_MODES),
    roundingUnit: z.enum(RD_ROUNDING_UNITS),
    maturityRule: z.enum(RD_MATURITY_RULES),
    maturityHolidayRule: z.enum(RD_DATE_ADJUST_RULES),

    allowAdvance: z.boolean(),
    /** Most future installments that may hold money at once; blank = no limit. */
    maxAdvanceInstallments: zOptionalInt(1, 3660),
    allowPartial: z.boolean(),
    /** Days after the due date before an installment is overdue and a late fee applies. */
    graceDays: zInt(0, 365),
    lateFeeType: z.enum(RD_LATE_FEE_TYPES),
    /** Amount (flat / per day / per ₹100 per month) or percent of the installment, depending on the type. */
    lateFeeValue: optionalAmount,
    lateFeeCountFrom: z.enum(RD_LATE_FEE_COUNT_FROM),
    lateFeeMonthCounting: z.enum(RD_MONTH_COUNTING),
    lateFeeMax: optionalAmount,

    /** Missed installments that make the account a defaulter. */
    missedThreshold: zInt(1, 3660),
    defaultMode: z.enum(RD_DEFAULT_MODES),
    countLatePaidAsMissed: z.boolean(),

    prematureAllowed: z.boolean(),
    lockInMonths: zInt(0, 600),
    prematureRateMode: z.enum(RD_PREMATURE_RATE_MODES),
    /** REDUCTION: percentage points off the contracted rate. FIXED: the rate paid. */
    prematureRateValue: optionalRate,
    /** No interest at all when closed before this many months. */
    noInterestBeforeMonths: zInt(0, 600),
    prematurePenaltyPercent: optionalRate,
    penaltyBase: z.enum(RD_PENALTY_BASES),
  })
  .superRefine((v, ctx) => {
    const issue = (path: string, message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path], message });
    if (v.frequency === 'WEEKLY' && v.collectionWeekdays.length === 0) issue('collectionWeekdays', 'validation:required');
    if (v.frequency === 'MONTHLY' ? v.holidayRule === 'SKIP' : v.holidayRule === 'MODIFIED_FOLLOWING') issue('holidayRule', 'validation:invalidOption');
    if (v.maxInstallments < v.minInstallments) issue('maxInstallments', 'validation:maxBelowMin');
    if (v.maxInstallmentAmount !== null && compareAmounts(v.maxInstallmentAmount, v.minInstallmentAmount) < 0) issue('maxInstallmentAmount', 'validation:maxBelowMin');
    if (v.lateFeeType !== 'NONE' && v.lateFeeValue === null) issue('lateFeeValue', 'validation:required');
    if (v.prematureRateMode !== 'CONTRACTED' && v.prematureRateValue === null) issue('prematureRateValue', 'validation:required');
  });
export type RdTerms = z.infer<typeof rdTermsSchema>;

export const rdSchemeSchema = z.object({
  code: z.preprocess(
    (v) => (typeof v === 'string' ? v.trim().toUpperCase() : v),
    z.string().regex(/^[A-Z0-9_-]{2,20}$/, 'validation:code'),
  ),
  name: zText(150),
  nameGu: zOptionalText(150),
  description: zOptionalText(1000),
  status: z.enum(['ACTIVE', 'INACTIVE']).default('ACTIVE'),
  terms: rdTermsSchema,
});
export type RdSchemeInput = z.infer<typeof rdSchemeSchema>;

export const rdOpenSchema = z.object({
  memberId: zUuid,
  schemeId: zUuid,
  /** Opening date; the first installment falls due on or after it. */
  openingDate: zIsoDate,
  installmentAmount: zPositiveAmount,
  installmentCount: zInt(1, 3660),
  /** Collection field agent (a staff user with the field agent role in the branch). */
  agentUserId: zOptionalUuid,
  /** Collected with the opening and posted when the opening is approved; 0 = nothing collected yet. */
  initialDeposit: zAmount,
  payment: paymentSchema,
  remarks: zOptionalText(500),
});
export type RdOpenInput = z.infer<typeof rdOpenSchema>;

/** Schedule preview for the opening form (no account is created). */
export const rdPreviewSchema = z.object({
  schemeId: zUuid,
  branchId: zUuid,
  openingDate: zIsoDate,
  installmentAmount: zPositiveAmount,
  installmentCount: zInt(1, 3660),
});
export type RdPreviewInput = z.infer<typeof rdPreviewSchema>;

export const rdCollectionSchema = z.object({
  /** Applied to installments, oldest unpaid first. */
  amount: zPositiveAmount,
  /** Late fee collected with this payment (income, never credited to the deposit). */
  lateFee: z.preprocess((v) => (v === '' || v === undefined ? '0' : v), zAmount),
  valueDate: zIsoDate,
  payment: paymentSchema,
  remarks: zOptionalText(500),
});
export type RdCollectionInput = z.infer<typeof rdCollectionSchema>;

export const rdClosureSchema = z.object({
  closureDate: zIsoDate,
  reason: zText(1000),
  /** Late fee still due is deducted from the payout unless waived. */
  waiveLateFee: z.boolean().default(false),
  payment: paymentSchema,
  /** Maturity only: open a new RD for the member in the same approval. */
  renewal: z
    .object({ schemeId: zUuid, installmentAmount: zPositiveAmount, installmentCount: zInt(1, 3660) })
    .nullable()
    .optional(),
});
export type RdClosureInput = z.infer<typeof rdClosureSchema>;

export const rdAgentSchema = z.object({
  agentUserId: zOptionalUuid,
  reason: zOptionalText(500),
});
export type RdAgentInput = z.infer<typeof rdAgentSchema>;

export const rdStatusRunSchema = z.object({ branchId: zOptionalUuid });
export type RdStatusRunInput = z.infer<typeof rdStatusRunSchema>;

export const rdListQuerySchema = z.object({
  page: zInt(1, 100000).default(1),
  pageSize: zInt(1, 200).default(25),
  q: zOptionalText(100),
  branchId: zOptionalUuid,
  schemeId: zOptionalUuid,
  memberId: zOptionalUuid,
  agentUserId: zOptionalUuid,
  status: z.preprocess((v) => (v === '' ? undefined : v), z.enum(RD_ACCOUNT_STATUSES).optional()),
  /** Only accounts marked as defaulters. */
  defaulted: z.preprocess((v) => (v === 'true' ? true : v === 'false' || v === '' ? undefined : v), z.boolean().optional()),
});
export type RdListQuery = z.infer<typeof rdListQuerySchema>;
