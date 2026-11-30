import { z } from 'zod';
import {
  zAmount,
  zDocLanguage,
  zEmail,
  zInt,
  zIsoDate,
  zLanguage,
  zOptionalMobile,
  zOptionalInt,
  zOptionalPan,
  zOptionalText,
  zText,
  zUuid,
} from './primitives';

// ── Society profile ──────────────────────────────────────────────────────────
export const societyProfileSchema = z.object({
  name: zText(200),
  nameGu: zOptionalText(200),
  shortName: zOptionalText(50),
  registrationNo: zText(100),
  registrationDate: zIsoDate,
  societyType: zText(100),
  registeredAddress: zText(1000),
  registeredAddressGu: zOptionalText(1000),
  state: zText(100),
  district: zText(100),
  areaOfOperation: zOptionalText(2000),
  authorizedActivities: z.array(zText(150)).max(50).default([]),
  pan: zOptionalPan,
  tan: z.preprocess((v) => (v === '' ? null : v), z.string().regex(/^[A-Z]{4}[0-9]{5}[A-Z]$/, 'validation:tan').nullable().optional()),
  gstin: z.preprocess(
    (v) => (v === '' ? null : typeof v === 'string' ? v.toUpperCase() : v),
    z.string().regex(/^[0-9]{2}[A-Z0-9]{13}$/, 'validation:gstin').nullable().optional(),
  ),
  otherRegistrations: z.array(z.object({ name: zText(100), number: zText(100) })).max(20).default([]),
  phone: zOptionalMobile,
  email: zEmail,
  website: zOptionalText(200),
  fyStartMonth: zInt(1, 12),
  timezone: zText(50),
  dateFormat: z.enum(['DD/MM/YYYY', 'DD-MM-YYYY', 'YYYY-MM-DD', 'DD MMM YYYY']),
});
export type SocietyProfileInput = z.infer<typeof societyProfileSchema>;

export const languageSettingsSchema = z
  .object({
    defaultLanguage: zLanguage,
    enabledLanguages: z.array(zLanguage).min(1, 'validation:required'),
    gujaratiNumerals: z.boolean(),
    documentLanguage: zDocLanguage,
    notificationLanguage: zLanguage,
    reportLanguage: zDocLanguage,
  })
  .refine((v) => v.enabledLanguages.includes(v.defaultLanguage), {
    message: 'validation:defaultLanguageEnabled',
    path: ['defaultLanguage'],
  });
export type LanguageSettingsInput = z.infer<typeof languageSettingsSchema>;

/** First-run setup: society + head office branch + first financial year. */
export const societySetupSchema = z.object({
  society: societyProfileSchema,
  headOffice: z.object({ code: zText(20), name: zText(150), nameGu: zOptionalText(150), address: zOptionalText(1000) }),
  firstFinancialYearStart: zIsoDate,
});
export type SocietySetupInput = z.infer<typeof societySetupSchema>;

// ── Branch ───────────────────────────────────────────────────────────────────
export const branchSchema = z.object({
  code: z.preprocess(
    (v) => (typeof v === 'string' ? v.trim().toUpperCase() : v),
    z.string().regex(/^[A-Z0-9]{2,20}$/, 'validation:code'),
  ),
  name: zText(150),
  nameGu: zOptionalText(150),
  address: zOptionalText(1000),
  addressGu: zOptionalText(1000),
  district: zOptionalText(100),
  phone: zOptionalMobile,
  email: zEmail,
  openedDate: z.preprocess((v) => (v === '' ? null : v), zIsoDate.nullable().optional()),
  weeklyOffDays: z.array(zInt(0, 6)).max(6).default([0]),
  status: z.enum(['ACTIVE', 'INACTIVE']).default('ACTIVE'),
});
export type BranchInput = z.infer<typeof branchSchema>;

export const financialYearCreateSchema = z.object({ startDate: zIsoDate });
export const periodStatusSchema = z.object({ status: z.enum(['OPEN', 'CLOSED', 'LOCKED']) });

export const holidaySchema = z.object({
  branchId: z.preprocess((v) => (v === '' ? null : v), zUuid.nullable().optional()),
  holidayDate: zIsoDate,
  name: zText(150),
  nameGu: zOptionalText(150),
  holidayType: z.enum(['PUBLIC', 'SOCIETY', 'WEEKLY_OFF_OVERRIDE']),
  isWorking: z.boolean().default(false),
});
export type HolidayInput = z.infer<typeof holidaySchema>;

export const numberSeriesUpdateSchema = z.object({
  template: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .refine((t) => /\{SEQ(:\d{1,2})?\}/.test(t), 'validation:seriesTemplate'),
  resetYearly: z.boolean(),
  perBranch: z.boolean(),
  startValue: zInt(0, 1_000_000_000),
  description: zOptionalText(200),
});
export type NumberSeriesUpdateInput = z.infer<typeof numberSeriesUpdateSchema>;

// ── Configurable policies (cssl_system_settings) ─────────────────────────────
export const DUPLICATE_CHECKS = ['PAN', 'MOBILE', 'AADHAAR_LAST4_BIRTH_DATE', 'NAME_BIRTH_DATE'] as const;

export const membershipRulesSchema = z
  .object({
    minAgeYears: zInt(0, 120),
    maxAgeYears: zOptionalInt(0, 150).optional(),
    shareFaceValue: zAmount,
    minSharesOnAdmission: zInt(0, 1_000_000),
    maxSharesPerMember: zInt(1, 100_000_000),
    admissionFee: zAmount,
    membershipFee: zAmount,
    requireNominee: z.boolean(),
    requirePan: z.boolean(),
    requireKycVerifiedForAdmission: z.boolean(),
    storeFullAadhaar: z.boolean(),
    aadhaarConsentVersion: zText(20),
    duplicateChecks: z.array(z.enum(DUPLICATE_CHECKS)),
    duplicateCheckBlocks: z.boolean(),
    documentExpiryAlertDays: zInt(0, 365),
  })
  .refine((v) => typeof v.maxAgeYears !== 'number' || v.maxAgeYears >= v.minAgeYears, {
    message: 'validation:maxAgeBelowMin',
    path: ['maxAgeYears'],
  })
  .refine((v) => v.maxSharesPerMember >= v.minSharesOnAdmission, {
    message: 'validation:maxSharesBelowMin',
    path: ['maxSharesPerMember'],
  });
export type MembershipRules = z.infer<typeof membershipRulesSchema>;

const approvalTierSchema = z.object({ minAmount: zAmount, levels: zInt(1, 5) });
export const approvalPoliciesSchema = z.record(
  z.string(),
  z.object({
    enabled: z.boolean(),
    tiers: z.array(approvalTierSchema).min(1),
  }),
);
export type ApprovalPolicies = z.infer<typeof approvalPoliciesSchema>;

export const securityPolicySchema = z.object({
  passwordMinLength: zInt(8, 64),
  passwordRequireMixed: z.boolean(),
  passwordHistory: zInt(0, 24),
  passwordExpiryDays: zInt(0, 365),
  maxFailedLogins: zInt(3, 20),
  lockMinutes: zInt(1, 1440),
  sessionIdleMinutes: zInt(5, 1440),
});
export type SecurityPolicy = z.infer<typeof securityPolicySchema>;

export const settingSaveSchema = z.object({
  effectiveFrom: zIsoDate,
  value: z.unknown(),
  remarks: zOptionalText(500),
});
