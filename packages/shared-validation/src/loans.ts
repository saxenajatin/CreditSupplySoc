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
import { RD_ROUNDING_UNITS } from './rd';
import { ROUNDING_MODES, SAVINGS_DAY_COUNT_BASES } from './savings';

const blankToNull = (v: unknown) => (v === '' || v === undefined ? null : v);
const optionalAmount = z.preprocess(blankToNull, zAmount.nullable());
const optionalPositiveAmount = z.preprocess(blankToNull, zPositiveAmount.nullable());
const optionalRate = z.preprocess(blankToNull, zRate.nullable());
const optionalDate = z.preprocess(blankToNull, zIsoDate.nullable().optional());
/** Exact comparison of two zRate strings (up to 4 decimals) using scaled integers — never floating point. */
export function compareRates(a: string, b: string): number {
  const scaled = (v: string) => {
    const [i, f = ''] = v.split('.');
    return BigInt(i) * 10000n + BigInt(f.padEnd(4, '0').slice(0, 4) || '0');
  };
  const d = scaled(a) - scaled(b);
  return d === 0n ? 0 : d > 0n ? 1 : -1;
}
const optionalEnum = <T extends [string, ...string[]]>(values: T) => z.preprocess((v) => (v === '' ? undefined : v), z.enum(values).optional());

/** PERSONAL: unsecured (guarantors). SECURED: backed by collateral. GOLD: gold ornaments. The last two need a feature flag. */
export const LOAN_CATEGORIES = ['PERSONAL', 'SECURED', 'GOLD'] as const;
export const LOAN_FREQUENCIES = ['DAILY', 'WEEKLY', 'FORTNIGHTLY', 'MONTHLY'] as const;
export const LOAN_METHODS = ['FLAT', 'REDUCING_BALANCE_EMI', 'REDUCING_BALANCE_EQUAL_PRINCIPAL'] as const;
/** PERIODIC_RATE: balance × rate / periods a year. ACTUAL_DAYS: balance × rate × days / basis. */
export const LOAN_INTEREST_COMPUTATIONS = ['PERIODIC_RATE', 'ACTUAL_DAYS'] as const;
/** SKIP (daily and weekly only) leaves a non-working day out of the schedule; NEXT / PREVIOUS move it. */
export const LOAN_HOLIDAY_RULES = ['NONE', 'NEXT', 'PREVIOUS', 'SKIP'] as const;
export const LOAN_MONTH_END_RULES = ['CLAMP', 'NEXT_MONTH_FIRST'] as const;
export const LOAN_COMPONENTS = ['PENAL', 'CHARGES', 'INTEREST', 'PRINCIPAL'] as const;
export const LOAN_PENAL_TYPES = ['NONE', 'RATE_ON_OVERDUE_PRINCIPAL', 'RATE_ON_OVERDUE_INSTALLMENT', 'FLAT_PER_INSTALLMENT'] as const;
export const LOAN_PENAL_ACCRUE_FROM = ['DUE_DATE', 'GRACE_END'] as const;
export const LOAN_PART_PAYMENT_MODES = ['REDUCE_TENURE', 'REDUCE_EMI'] as const;
export const LOAN_DOCUMENT_TYPES = [
  'APPLICATION_FORM', 'IDENTITY_PROOF', 'ADDRESS_PROOF', 'INCOME_PROOF', 'BANK_STATEMENT', 'PROPERTY_PAPERS', 'VALUATION_REPORT',
  'GUARANTOR_CONSENT', 'SIGNED_SANCTION_LETTER', 'SIGNED_AGREEMENT', 'OTHER',
] as const;
export const LOAN_SECURITY_TYPES = ['GOLD', 'PROPERTY', 'VEHICLE', 'MACHINERY', 'OTHER'] as const;
export const LOAN_STATUSES = ['APPLIED', 'RECOMMENDED', 'SANCTIONED', 'ACTIVE', 'CLOSED', 'REJECTED', 'CANCELLED'] as const;
export const LOAN_CLOSURE_TYPES = ['REPAID', 'FORECLOSED'] as const;
export const LOAN_TXN_TYPES = ['DISBURSEMENT', 'REPAYMENT', 'PART_PAYMENT', 'ADVANCE_ADJUSTMENT', 'FORECLOSURE'] as const;
export const LOAN_RISK_GRADES = ['LOW', 'MEDIUM', 'HIGH'] as const;
export const LOAN_CHARGE_TYPES = ['CHEQUE_BOUNCE', 'NOTICE', 'LEGAL', 'OTHER'] as const;
export const LOAN_LINK_STATUSES = ['ACTIVE', 'RELEASED', 'REMOVED'] as const;
export const LOAN_DOCUMENT_STATUSES = ['PENDING', 'VERIFIED', 'REJECTED'] as const;
/** Eligibility checks evaluated before a recommendation (and again at sanction). */
export const LOAN_ELIGIBILITY_CHECKS = [
  'PRODUCT_ENABLED', 'MEMBER_ACTIVE', 'AGE', 'MEMBERSHIP_PERIOD', 'ACTIVE_LOANS', 'AMOUNT_RANGE', 'TENURE_RANGE', 'RATE_RANGE',
  'SHARE_MULTIPLE', 'REPAYMENT_CAPACITY', 'GUARANTORS', 'SECURITY', 'DOCUMENTS',
] as const;

/**
 * Loan product terms (rules §7: configuration, not code). An application copies the terms of its product; later
 * product edits never change existing loans. Every rate, fee, penalty and limit here is a configurable template,
 * subject to review by the society's auditor and legal advisor.
 */
export const loanTermsSchema = z
  .object({
    repaymentFrequency: z.enum(LOAN_FREQUENCIES),
    method: z.enum(LOAN_METHODS),
    interestComputation: z.enum(LOAN_INTEREST_COMPUTATIONS),
    dayCountBasis: z.enum(SAVINGS_DAY_COUNT_BASES),
    roundingMode: z.enum(ROUNDING_MODES),
    roundingUnit: z.enum(RD_ROUNDING_UNITS),
    /** Rounding of the installment amount (e.g. UP to the rupee). */
    emiRoundingMode: z.enum(ROUNDING_MODES),
    emiRoundingUnit: z.enum(RD_ROUNDING_UNITS),
    /** Monthly loans: blank = the day of the first due date; non-working due dates follow holidayRule. */
    monthEndRule: z.enum(LOAN_MONTH_END_RULES),
    holidayRule: z.enum(LOAN_HOLIDAY_RULES),

    minRatePercent: zRate,
    maxRatePercent: zRate,
    minAmount: zPositiveAmount,
    maxAmount: optionalPositiveAmount,
    minInstallments: zInt(1, 3660),
    maxInstallments: zInt(1, 3660),

    /** Processing fee = amount × percent + flat, kept within min / max; deducted from the disbursement. */
    processingFeePercent: zRate,
    processingFeeFlat: zAmount,
    processingFeeMin: optionalAmount,
    processingFeeMax: optionalAmount,
    /** Tax (e.g. GST) on the processing and foreclosure charges; blank = none. */
    feeTaxPercent: optionalRate,

    /** Order in which a repayment settles what is due. */
    allocationOrder: z.array(z.enum(LOAN_COMPONENTS)).min(1, 'validation:required').max(4),
    /** Penal starts only after this many days past the due date (days past due always count from the due date). */
    graceDays: zInt(0, 365),
    penalType: z.enum(LOAN_PENAL_TYPES),
    penalRatePercent: optionalRate,
    penalFlatAmount: optionalAmount,
    penalAccrueFrom: z.enum(LOAN_PENAL_ACCRUE_FROM),
    /** Accept more than is due and apply the excess to installments as they fall due. */
    allowAdvance: z.boolean(),

    partPaymentAllowed: z.boolean(),
    partPaymentMinAmount: optionalAmount,
    partPaymentModes: z.array(z.enum(LOAN_PART_PAYMENT_MODES)).default([]),

    foreclosureAllowed: z.boolean(),
    /** No foreclosure within this many days of disbursement. */
    foreclosureMinDays: zInt(0, 36600),
    foreclosureChargePercent: optionalRate,
    foreclosureChargeFlat: optionalAmount,

    minAgeYears: zInt(0, 120),
    maxAgeYears: zOptionalInt(0, 150),
    /** Days since admission. */
    minMembershipDays: zInt(0, 36600),
    /** Other loans (applied to active) the member may have; blank = no limit. */
    maxActiveLoans: zOptionalInt(0, 100),
    /** Loan amount at most this multiple of the member's share capital; blank = no limit. */
    shareMultipleLimit: optionalRate,
    /** (Installment + other obligations) as % of monthly income; blank = not checked. */
    maxRepaymentToIncomePercent: optionalRate,

    minGuarantors: zInt(0, 10),
    maxGuarantors: zInt(0, 10),
    /** Active guarantees one member may give; blank = no limit. */
    maxGuaranteesPerMember: zOptionalInt(1, 100),
    /** Secured and gold loans: amount at most this % of the security value. */
    maxLoanToValuePercent: optionalRate,

    requiredDocuments: z.array(z.enum(LOAN_DOCUMENT_TYPES)).max(LOAN_DOCUMENT_TYPES.length).default([]),
  })
  .superRefine((v, ctx) => {
    const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, path, message });
    if (compareRates(v.maxRatePercent, v.minRatePercent) < 0) issue(['maxRatePercent'], 'validation:maxBelowMin');
    if (v.maxAmount !== null && compareAmounts(v.maxAmount, v.minAmount) < 0) issue(['maxAmount'], 'validation:maxBelowMin');
    if (v.maxInstallments < v.minInstallments) issue(['maxInstallments'], 'validation:maxBelowMin');
    if (v.processingFeeMin !== null && v.processingFeeMax !== null && compareAmounts(v.processingFeeMax, v.processingFeeMin) < 0) {
      issue(['processingFeeMax'], 'validation:maxBelowMin');
    }
    if (new Set(v.allocationOrder).size !== v.allocationOrder.length) issue(['allocationOrder'], 'validation:duplicate');
    if (!v.allocationOrder.includes('INTEREST') || !v.allocationOrder.includes('PRINCIPAL')) issue(['allocationOrder'], 'validation:required');
    if ((v.penalType === 'RATE_ON_OVERDUE_PRINCIPAL' || v.penalType === 'RATE_ON_OVERDUE_INSTALLMENT') && v.penalRatePercent === null) {
      issue(['penalRatePercent'], 'validation:required');
    }
    if (v.penalType === 'FLAT_PER_INSTALLMENT' && v.penalFlatAmount === null) issue(['penalFlatAmount'], 'validation:required');
    if (v.penalType !== 'NONE' && !v.allocationOrder.includes('PENAL')) issue(['allocationOrder'], 'validation:required');
    if (v.holidayRule === 'SKIP' && v.repaymentFrequency !== 'DAILY' && v.repaymentFrequency !== 'WEEKLY') issue(['holidayRule'], 'validation:invalidOption');
    if (v.partPaymentAllowed && v.partPaymentModes.length === 0) issue(['partPaymentModes'], 'validation:required');
    if (v.partPaymentAllowed && v.method === 'FLAT') issue(['partPaymentAllowed'], 'validation:invalidOption');
    if (v.maxGuarantors < v.minGuarantors) issue(['maxGuarantors'], 'validation:maxBelowMin');
    if (typeof v.maxAgeYears === 'number' && v.maxAgeYears < v.minAgeYears) issue(['maxAgeYears'], 'validation:maxBelowMin');
  });
export type LoanTerms = z.infer<typeof loanTermsSchema>;

export const loanProductSchema = z
  .object({
    code: z.preprocess(
      (v) => (typeof v === 'string' ? v.trim().toUpperCase() : v),
      z.string().regex(/^[A-Z0-9_-]{2,20}$/, 'validation:code'),
    ),
    name: zText(150),
    nameGu: zOptionalText(150),
    description: zOptionalText(1000),
    category: z.enum(LOAN_CATEGORIES),
    status: z.enum(['ACTIVE', 'INACTIVE']).default('ACTIVE'),
    terms: loanTermsSchema,
  })
  .superRefine((v, ctx) => {
    if (v.category !== 'PERSONAL' && v.terms.maxLoanToValuePercent === null) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['terms', 'maxLoanToValuePercent'], message: 'validation:required' });
    }
  });
export type LoanProductInput = z.infer<typeof loanProductSchema>;

export const loanApplicationSchema = z.object({
  memberId: zUuid,
  productId: zUuid,
  /** Not in the future and not before the member's admission. */
  applicationDate: zIsoDate,
  requestedAmount: zPositiveAmount,
  requestedInstallments: zInt(1, 3660),
  purpose: zText(500),
  remarks: zOptionalText(500),
});
export type LoanApplicationInput = z.infer<typeof loanApplicationSchema>;

/** Repayment schedule for an amount that is about to be applied for or sanctioned (nothing is stored). */
export const loanPreviewSchema = z.object({
  productId: zUuid,
  branchId: zUuid,
  amount: zPositiveAmount,
  installments: zInt(1, 3660),
  ratePercent: z.preprocess(blankToNull, zRate.nullable().optional()),
  disbursementDate: zIsoDate,
  firstDueDate: optionalDate,
});
export type LoanPreviewInput = z.infer<typeof loanPreviewSchema>;

export const loanGuarantorSchema = z.object({
  guarantorMemberId: zUuid,
  consentDate: optionalDate,
  remarks: zOptionalText(500),
});
export type LoanGuarantorInput = z.infer<typeof loanGuarantorSchema>;

export const loanSecuritySchema = z
  .object({
    securityType: z.enum(LOAN_SECURITY_TYPES),
    description: zText(500),
    referenceNo: zOptionalText(100),
    /** Value accepted by the society (valuer's or market value). */
    value: zPositiveAmount,
    valuationDate: zIsoDate,
    valuerName: zOptionalText(150),
    /** Gold only: weights in grams (3 decimals) and purity in karat. */
    grossWeightGrams: z.preprocess(blankToNull, z.string().regex(/^\d{1,7}(\.\d{1,3})?$/, 'validation:invalid').nullable().optional()),
    netWeightGrams: z.preprocess(blankToNull, z.string().regex(/^\d{1,7}(\.\d{1,3})?$/, 'validation:invalid').nullable().optional()),
    purityKarat: z.preprocess(blankToNull, zInt(1, 24).nullable().optional()),
    fileId: zOptionalUuid,
    remarks: zOptionalText(500),
  })
  .superRefine((v, ctx) => {
    if (v.securityType === 'GOLD' && (!v.netWeightGrams || !v.purityKarat)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: [!v.netWeightGrams ? 'netWeightGrams' : 'purityKarat'], message: 'validation:required' });
    }
  });
export type LoanSecurityInput = z.infer<typeof loanSecuritySchema>;

export const loanDocumentSchema = z.object({
  documentType: z.enum(LOAN_DOCUMENT_TYPES),
  fileId: zUuid,
  remarks: zOptionalText(500),
});
export type LoanDocumentInput = z.infer<typeof loanDocumentSchema>;

export const loanDocumentVerifySchema = z.object({
  status: z.enum(['VERIFIED', 'REJECTED']),
  remarks: zOptionalText(500),
});

/** Credit assessment by the loan officer; the recommended figures are what goes for sanction. */
export const loanAssessmentSchema = z.object({
  monthlyIncome: zAmount,
  otherMonthlyObligations: zAmount,
  riskGrade: z.enum(LOAN_RISK_GRADES),
  recommendedAmount: zPositiveAmount,
  recommendedRatePercent: zRate,
  recommendedInstallments: zInt(1, 3660),
  remarks: zText(2000),
});
export type LoanAssessmentInput = z.infer<typeof loanAssessmentSchema>;

export const loanRemarksSchema = z.object({ remarks: zOptionalText(1000) });
export const loanReasonSchema = z.object({ reason: zText(1000) });

export const loanAgreementSchema = z.object({
  agreementDate: zIsoDate,
  agreementNo: zOptionalText(50),
  remarks: zOptionalText(500),
});
export type LoanAgreementInput = z.infer<typeof loanAgreementSchema>;

export const loanDisbursementSchema = z.object({
  disbursementDate: zIsoDate,
  /** Blank = one period after the disbursement date. */
  firstDueDate: optionalDate,
  payment: paymentSchema,
  remarks: zOptionalText(500),
});
export type LoanDisbursementInput = z.infer<typeof loanDisbursementSchema>;

export const loanRepaymentSchema = z.object({
  amount: zPositiveAmount,
  valueDate: zIsoDate,
  payment: paymentSchema,
  remarks: zOptionalText(500),
});
export type LoanRepaymentInput = z.infer<typeof loanRepaymentSchema>;

export const loanPartPaymentSchema = z.object({
  amount: zPositiveAmount,
  valueDate: zIsoDate,
  mode: z.enum(LOAN_PART_PAYMENT_MODES),
  payment: paymentSchema,
  remarks: zOptionalText(500),
});
export type LoanPartPaymentInput = z.infer<typeof loanPartPaymentSchema>;

export const loanForeclosureSchema = z.object({
  foreclosureDate: zIsoDate,
  reason: zText(1000),
  payment: paymentSchema,
});
export type LoanForeclosureInput = z.infer<typeof loanForeclosureSchema>;

export const loanChargeSchema = z.object({
  chargeType: z.enum(LOAN_CHARGE_TYPES),
  amount: zPositiveAmount,
  chargeDate: zIsoDate,
  remarks: zOptionalText(500),
});
export type LoanChargeInput = z.infer<typeof loanChargeSchema>;

export const loanRunSchema = z.object({ branchId: zOptionalUuid });
export type LoanRunInput = z.infer<typeof loanRunSchema>;

export const loanListQuerySchema = z.object({
  page: zInt(1, 100000).default(1),
  pageSize: zInt(1, 200).default(25),
  q: zOptionalText(100),
  branchId: zOptionalUuid,
  productId: zOptionalUuid,
  memberId: zOptionalUuid,
  status: optionalEnum([...LOAN_STATUSES] as [string, ...string[]]),
  assetClass: zOptionalText(30),
});
export type LoanListQuery = z.infer<typeof loanListQuerySchema>;

export const loanOverdueQuerySchema = z.object({ asOf: optionalDate, branchId: zOptionalUuid, productId: zOptionalUuid });
export type LoanOverdueQuery = z.infer<typeof loanOverdueQuerySchema>;

export const loanGuarantorQuerySchema = z.object({
  memberId: zOptionalUuid,
  branchId: zOptionalUuid,
  status: optionalEnum([...LOAN_LINK_STATUSES] as [string, ...string[]]),
});
export type LoanGuarantorQuery = z.infer<typeof loanGuarantorQuerySchema>;

export const loanSecurityQuerySchema = z.object({
  branchId: zOptionalUuid,
  status: optionalEnum([...LOAN_LINK_STATUSES] as [string, ...string[]]),
  securityType: optionalEnum([...LOAN_SECURITY_TYPES] as [string, ...string[]]),
});
export type LoanSecurityQuery = z.infer<typeof loanSecurityQuerySchema>;

// ── Society settings ──────────────────────────────────────────────────────────

/**
 * Feature flags (setting `loan.features`). Products that need specific legal authorization stay disabled until the
 * society enables them (rules §14).
 */
export const loanFeaturesSchema = z.object({
  goldLoansEnabled: z.boolean(),
  collateralLoansEnabled: z.boolean(),
});
export type LoanFeatures = z.infer<typeof loanFeaturesSchema>;

/**
 * Asset classification by days past due (setting `loan.classification`). The bucket with the highest `minDpd` not
 * above a loan's DPD applies. A configurable template, subject to review by the society's auditor.
 */
export const loanClassificationSchema = z
  .object({
    buckets: z
      .array(
        z.object({
          code: z.preprocess(
            (v) => (typeof v === 'string' ? v.trim().toUpperCase() : v),
            z.string().regex(/^[A-Z0-9_]{2,30}$/, 'validation:code'),
          ),
          label: zText(60),
          labelGu: zOptionalText(60),
          minDpd: zInt(0, 100000),
          /** Counted as non-performing in reports. */
          npa: z.boolean(),
        }),
      )
      .min(1, 'validation:required')
      .max(20),
  })
  .superRefine((v, ctx) => {
    const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, path, message });
    if (!v.buckets.some((b) => b.minDpd === 0)) issue(['buckets'], 'validation:classificationZero');
    const codes = new Set<string>();
    const days = new Set<number>();
    v.buckets.forEach((b, i) => {
      if (codes.has(b.code)) issue(['buckets', i, 'code'], 'validation:duplicate');
      if (days.has(b.minDpd)) issue(['buckets', i, 'minDpd'], 'validation:duplicate');
      codes.add(b.code);
      days.add(b.minDpd);
    });
  });
export type LoanClassification = z.infer<typeof loanClassificationSchema>;
