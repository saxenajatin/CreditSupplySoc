import { z } from 'zod';
import { paymentSchema } from './members';
import {
  compareAmounts,
  zAmount,
  zInt,
  zIsoDate,
  zOptionalText,
  zOptionalUuid,
  zPositiveAmount,
  zRate,
  zText,
  zUuid,
} from './primitives';
import { RD_BROKEN_PERIOD_METHODS, RD_COMPOUNDING_FREQUENCIES, RD_ROUNDING_UNITS } from './rd';
import { ROUNDING_MODES, SAVINGS_DAY_COUNT_BASES } from './savings';

const blankToNull = (v: unknown) => (v === '' || v === undefined ? null : v);
const optionalAmount = z.preprocess(blankToNull, zAmount.nullable());
const optionalPositiveAmount = z.preprocess(blankToNull, zPositiveAmount.nullable());
const optionalRate = z.preprocess(blankToNull, zRate.nullable());

export const FD_INTEREST_TYPES = ['CUMULATIVE', 'NON_CUMULATIVE'] as const;
export const FD_PAYOUT_FREQUENCIES = ['MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'YEARLY', 'AT_MATURITY'] as const;
/** DAY_COUNT: each payout = principal × rate × days / basis. PERIODIC: a whole period pays rate / periods a year. */
export const FD_PAYOUT_METHODS = ['DAY_COUNT', 'PERIODIC'] as const;
export const FD_CUMULATIVE_METHODS = ['SIMPLE', 'COMPOUND'] as const;
/** Rate for a deposit closed early: the card rate for the tenure actually completed, or the contracted rate. */
export const FD_PREMATURE_RATE_BASES = ['COMPLETED_TENURE_SLAB', 'CONTRACTED'] as const;
export const FD_ACCOUNT_STATUSES = ['PENDING_APPROVAL', 'ACTIVE', 'MATURED', 'CLOSED', 'REJECTED'] as const;
export const FD_CLOSURE_TYPES = ['MATURITY', 'PREMATURE'] as const;
export const FD_RENEWAL_MODES = ['PRINCIPAL_ONLY', 'PRINCIPAL_PLUS_INTEREST'] as const;
export const FD_PAYOUT_STATUSES = ['SCHEDULED', 'POSTED', 'CANCELLED'] as const;
export const FD_TXN_TYPES = ['DEPOSIT', 'INTEREST', 'INTEREST_PAYMENT', 'CLOSURE'] as const;
export const TDS_FORM_TYPES = ['FORM_15G', 'FORM_15H'] as const;

/** Card rate for deposits whose tenure (in days) is at least `minDays`; the slab with the highest qualifying minDays applies. */
export const fdRateSlabSchema = z.object({ minDays: zInt(0, 36600), ratePercent: zRate });

/**
 * Fixed-deposit scheme terms (rules §7: configuration, not code). An account copies the terms of its scheme when
 * it is opened; later scheme edits never change existing deposits.
 */
export const fdTermsSchema = z
  .object({
    /** Interest types a deposit under this scheme may choose. */
    interestTypes: z.array(z.enum(FD_INTEREST_TYPES)).min(1, 'validation:required'),
    /** Non-cumulative: payout frequencies offered. */
    payoutFrequencies: z.array(z.enum(FD_PAYOUT_FREQUENCIES)).default([]),
    payoutInterestMethod: z.enum(FD_PAYOUT_METHODS),
    /** Cumulative: simple or compound interest to maturity. */
    cumulativeMethod: z.enum(FD_CUMULATIVE_METHODS),
    compoundingFrequency: z.enum(RD_COMPOUNDING_FREQUENCIES),
    brokenPeriod: z.enum(RD_BROKEN_PERIOD_METHODS),
    dayCountBasis: z.enum(SAVINGS_DAY_COUNT_BASES),
    roundingMode: z.enum(ROUNDING_MODES),
    roundingUnit: z.enum(RD_ROUNDING_UNITS),

    minAmount: zPositiveAmount,
    maxAmount: optionalPositiveAmount,
    /** The deposit must be a multiple of this amount; blank = any amount. */
    amountMultiple: optionalPositiveAmount,
    minTenureDays: zInt(1, 36600),
    maxTenureDays: zInt(1, 36600),
    /** Card rates by tenure. The contracted rate is the slab for the booked tenure. */
    rateSlabs: z.array(fdRateSlabSchema).min(1, 'validation:required').max(50),
    /** Extra percentage points for a depositor of at least `seniorCitizenAge` on the opening date; blank = none. */
    seniorCitizenExtraRate: optionalRate,
    seniorCitizenAge: zInt(0, 120),

    /** TDS is assessed on this scheme's interest under the society's TDS policy. */
    tdsApplicable: z.boolean(),

    prematureAllowed: z.boolean(),
    /** No closure before this many days. */
    lockInDays: zInt(0, 36600),
    prematureRateBasis: z.enum(FD_PREMATURE_RATE_BASES),
    /** Never pay more than the contracted rate on early closure. */
    capAtContractedRate: z.boolean(),
    /** Percentage points deducted from the early-closure rate. */
    prematurePenaltyRate: zRate,
    /** No interest at all when closed within this many days. */
    minimumDaysForInterest: zInt(0, 36600),

    renewalAllowed: z.boolean(),
  })
  .superRefine((v, ctx) => {
    const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, path, message });
    if (v.interestTypes.includes('NON_CUMULATIVE') && v.payoutFrequencies.length === 0) issue(['payoutFrequencies'], 'validation:required');
    if (v.maxTenureDays < v.minTenureDays) issue(['maxTenureDays'], 'validation:maxBelowMin');
    if (v.maxAmount !== null && compareAmounts(v.maxAmount, v.minAmount) < 0) issue(['maxAmount'], 'validation:maxBelowMin');
    const seen = new Set<number>();
    v.rateSlabs.forEach((s, i) => {
      if (seen.has(s.minDays)) issue(['rateSlabs', i, 'minDays'], 'validation:duplicate');
      seen.add(s.minDays);
    });
  });
export type FdTerms = z.infer<typeof fdTermsSchema>;

export const fdSchemeSchema = z.object({
  code: z.preprocess(
    (v) => (typeof v === 'string' ? v.trim().toUpperCase() : v),
    z.string().regex(/^[A-Z0-9_-]{2,20}$/, 'validation:code'),
  ),
  name: zText(150),
  nameGu: zOptionalText(150),
  description: zOptionalText(1000),
  status: z.enum(['ACTIVE', 'INACTIVE']).default('ACTIVE'),
  terms: fdTermsSchema,
});
export type FdSchemeInput = z.infer<typeof fdSchemeSchema>;

const optionalPayoutFrequency = z.preprocess(blankToNull, z.enum(FD_PAYOUT_FREQUENCIES).nullable());

/** Deposit details shared by opening, preview and renewal. Tenure = months + days from the deposit date. */
const depositShape = {
  schemeId: zUuid,
  tenureMonths: zInt(0, 1200),
  tenureDays: zInt(0, 3660),
  interestType: z.enum(FD_INTEREST_TYPES),
  payoutFrequency: optionalPayoutFrequency,
};
const depositRefine = (v: { tenureMonths: number; tenureDays: number; interestType: string; payoutFrequency: string | null }, ctx: z.RefinementCtx) => {
  if (v.tenureMonths + v.tenureDays <= 0) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['tenureMonths'], message: 'validation:required' });
  if (v.interestType === 'NON_CUMULATIVE' && !v.payoutFrequency) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['payoutFrequency'], message: 'validation:required' });
  }
};

export const fdOpenSchema = z
  .object({
    memberId: zUuid,
    ...depositShape,
    /** Deposit (value) date: interest runs from here. Not in the future. */
    openingDate: zIsoDate,
    principal: zPositiveAmount,
    /** Collected with the opening request and posted when it is approved. */
    payment: paymentSchema,
    remarks: zOptionalText(500),
  })
  .superRefine(depositRefine);
export type FdOpenInput = z.infer<typeof fdOpenSchema>;

/** Rate, maturity and payout schedule for the opening form (nothing is stored). */
export const fdPreviewSchema = z
  .object({ memberId: zUuid, ...depositShape, openingDate: zIsoDate, principal: zPositiveAmount })
  .superRefine(depositRefine);
export type FdPreviewInput = z.infer<typeof fdPreviewSchema>;

export const fdInterestPaymentSchema = z.object({
  /** Paid out of the interest already posted to interest payable. */
  amount: zPositiveAmount,
  valueDate: zIsoDate,
  payment: paymentSchema,
  remarks: zOptionalText(500),
});
export type FdInterestPaymentInput = z.infer<typeof fdInterestPaymentSchema>;

export const fdRenewalSchema = z
  .object({ ...depositShape, mode: z.enum(FD_RENEWAL_MODES) })
  .superRefine(depositRefine);
export type FdRenewalInput = z.infer<typeof fdRenewalSchema>;

export const fdClosureSchema = z.object({
  closureDate: zIsoDate,
  reason: zText(1000),
  payment: paymentSchema,
  /** Maturity only: move the principal (or principal and interest) into a new deposit in the same approval. */
  renewal: fdRenewalSchema.nullable().optional(),
});
export type FdClosureInput = z.infer<typeof fdClosureSchema>;

export const fdRunSchema = z.object({ branchId: zOptionalUuid });
export type FdRunInput = z.infer<typeof fdRunSchema>;

const optionalDate = z.preprocess(blankToNull, zIsoDate.nullable().optional());

export const fdListQuerySchema = z.object({
  page: zInt(1, 100000).default(1),
  pageSize: zInt(1, 200).default(25),
  q: zOptionalText(100),
  branchId: zOptionalUuid,
  schemeId: zOptionalUuid,
  memberId: zOptionalUuid,
  status: z.preprocess((v) => (v === '' ? undefined : v), z.enum(FD_ACCOUNT_STATUSES).optional()),
  interestType: z.preprocess((v) => (v === '' ? undefined : v), z.enum(FD_INTEREST_TYPES).optional()),
});
export type FdListQuery = z.infer<typeof fdListQuerySchema>;

/** Maturity register (reminders): live deposits maturing between two dates. */
export const fdMaturityQuerySchema = z.object({ from: optionalDate, to: optionalDate, branchId: zOptionalUuid });
export type FdMaturityQuery = z.infer<typeof fdMaturityQuerySchema>;

export const fdInterestReportQuerySchema = z.object({ asOf: optionalDate, branchId: zOptionalUuid, schemeId: zOptionalUuid });
export type FdInterestReportQuery = z.infer<typeof fdInterestReportQuerySchema>;

export const tdsDeclarationSchema = z.object({
  memberId: zUuid,
  financialYearId: zUuid,
  formType: z.enum(TDS_FORM_TYPES),
  declarationDate: zIsoDate,
  referenceNo: zOptionalText(50),
  remarks: zOptionalText(500),
});
export type TdsDeclarationInput = z.infer<typeof tdsDeclarationSchema>;

export const tdsDeclarationQuerySchema = z.object({ memberId: zOptionalUuid, financialYearId: zOptionalUuid });

/**
 * TDS on deposit interest (setting `tds.policy`, effective-dated). Configurable template only: the society's
 * auditor and tax advisor must confirm the threshold, rates and rounding before use.
 */
export const tdsPolicySchema = z
  .object({
    enabled: z.boolean(),
    /** TDS applies when a member's interest in the financial year EXCEEDS this amount. */
    thresholdAmount: zAmount,
    /** Threshold for a member of at least `seniorCitizenAge` on the interest date; blank = same as above. */
    seniorCitizenThresholdAmount: optionalAmount,
    seniorCitizenAge: zInt(0, 120),
    ratePercent: zRate,
    /** Rate when the member has no PAN on record. */
    noPanRatePercent: zRate,
    roundingMode: z.enum(ROUNDING_MODES),
    roundingUnit: z.enum(RD_ROUNDING_UNITS),
  });
export type TdsPolicy = z.infer<typeof tdsPolicySchema>;
