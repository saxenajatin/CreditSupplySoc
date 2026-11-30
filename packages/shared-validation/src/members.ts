import { z } from 'zod';
import {
  zAadhaar,
  zAmount,
  zEmail,
  zInt,
  zIsoDate,
  zLanguage,
  zMobile,
  zOptionalMobile,
  zOptionalPan,
  zOptionalText,
  zOptionalUuid,
  zPincode,
  zText,
  zUuid,
} from './primitives';

export const addressSchema = z.object({
  line1: zText(200),
  line2: zOptionalText(200),
  villageCity: zText(100),
  taluka: zOptionalText(100),
  district: zText(100),
  state: zText(100),
  pincode: zPincode,
});
export type AddressInput = z.infer<typeof addressSchema>;

export const nomineeSchema = z.object({
  name: zText(150),
  nameGu: zOptionalText(150),
  relationship: zText(40),
  birthDate: z.preprocess((v) => (v === '' ? null : v), zIsoDate.nullable().optional()),
  sharePercent: z.preprocess(
    (v) => (typeof v === 'number' ? String(v) : v),
    z.string().regex(/^\d{1,3}(\.\d{1,2})?$/, 'validation:percent'),
  ),
  mobile: zOptionalMobile,
  address: zOptionalText(500),
  guardianName: zOptionalText(150),
  guardianRelation: zOptionalText(40),
});
export type NomineeInput = z.infer<typeof nomineeSchema>;

export const PAYMENT_MODES = ['CASH', 'BANK_TRANSFER', 'CHEQUE', 'UPI'] as const;

export const paymentSchema = z
  .object({
    paymentMode: z.enum(PAYMENT_MODES),
    bankAccountId: zOptionalUuid,
    paymentRef: zOptionalText(100),
  })
  .refine((v) => v.paymentMode === 'CASH' || !!v.bankAccountId, {
    message: 'validation:bankAccountRequired',
    path: ['bankAccountId'],
  })
  .refine((v) => v.paymentMode === 'CASH' || !!v.paymentRef, {
    message: 'validation:paymentRefRequired',
    path: ['paymentRef'],
  });

const memberCore = {
  branchId: zUuid,
  memberType: z.enum(['REGULAR', 'NOMINAL', 'ASSOCIATE']).default('REGULAR'),
  title: zOptionalText(10),
  firstName: zText(80),
  middleName: zOptionalText(80),
  lastName: zText(80),
  fullNameGu: zOptionalText(250),
  relativeName: zOptionalText(150),
  relativeRelation: z.preprocess((v) => (v === '' ? null : v), z.enum(['FATHER', 'HUSBAND', 'MOTHER', 'GUARDIAN']).nullable().optional()),
  gender: z.enum(['MALE', 'FEMALE', 'OTHER']),
  birthDate: zIsoDate,
  maritalStatus: zOptionalText(20),
  occupation: zOptionalText(100),
  monthlyIncome: z.preprocess((v) => (v === '' ? null : v), zAmount.nullable().optional()),
  mobile: zMobile,
  alternateMobile: zOptionalMobile,
  email: zEmail,
  pan: zOptionalPan,
  preferredLanguage: zLanguage.default('en'),
  permanentAddress: addressSchema,
  correspondenceAddress: addressSchema.nullable().optional(),
  remarks: zOptionalText(1000),
};

/** New member application (admission request). Money is collected and posted on approval. */
export const memberCreateSchema = z.object({
  ...memberCore,
  aadhaar: z.preprocess((v) => (v === '' ? null : v), zAadhaar.nullable().optional()),
  aadhaarConsent: z.boolean().default(false),
  applicationDate: zIsoDate,
  nominees: z.array(nomineeSchema).max(5).default([]),
  sharesApplied: zInt(0, 100_000_000),
  payment: paymentSchema,
  overrideDuplicate: z.boolean().default(false),
  overrideReason: zOptionalText(500),
}).refine((v) => !v.aadhaar || v.aadhaarConsent, {
  message: 'validation:aadhaarConsent',
  path: ['aadhaarConsent'],
});
export type MemberCreateInput = z.infer<typeof memberCreateSchema>;

export const memberUpdateSchema = z.object({
  ...memberCore,
  branchId: zUuid.optional(),
});
export type MemberUpdateInput = z.infer<typeof memberUpdateSchema>;

export const nomineesReplaceSchema = z.object({ nominees: z.array(nomineeSchema).max(5) });

export const DOCUMENT_TYPES = [
  'PHOTO', 'SIGNATURE', 'PAN', 'AADHAAR', 'VOTER_ID', 'PASSPORT', 'DRIVING_LICENSE', 'RATION_CARD',
  'ADDRESS_PROOF', 'BANK_PASSBOOK', 'OTHER',
] as const;

export const memberDocumentMetaSchema = z.object({
  documentType: z.enum(DOCUMENT_TYPES),
  documentNo: zOptionalText(40),
  issueDate: z.preprocess((v) => (v === '' ? null : v), zIsoDate.nullable().optional()),
  expiryDate: z.preprocess((v) => (v === '' ? null : v), zIsoDate.nullable().optional()),
  remarks: zOptionalText(500),
});
export type MemberDocumentMetaInput = z.infer<typeof memberDocumentMetaSchema>;

export const documentVerifySchema = z.object({
  status: z.enum(['VERIFIED', 'REJECTED']),
  remarks: zOptionalText(500),
});

export const MEMBER_STATUS_ACTIONS = ['SUSPEND', 'REACTIVATE', 'TRANSFER', 'CLOSE', 'MARK_DECEASED'] as const;

export const memberStatusChangeSchema = z
  .object({
    action: z.enum(MEMBER_STATUS_ACTIONS),
    effectiveDate: zIsoDate,
    reason: zText(1000),
    toBranchId: zOptionalUuid,
    refund: paymentSchema.optional(),
  })
  .refine((v) => v.action !== 'TRANSFER' || !!v.toBranchId, {
    message: 'validation:required',
    path: ['toBranchId'],
  });
export type MemberStatusChangeInput = z.infer<typeof memberStatusChangeSchema>;

export const shareTxnSchema = z.object({
  txnType: z.enum(['ADDITIONAL', 'REFUND']),
  shareCount: zInt(1, 100_000_000),
  valueDate: zIsoDate,
  payment: paymentSchema,
  remarks: zOptionalText(500),
});
export type ShareTxnInput = z.infer<typeof shareTxnSchema>;

export const memberListQuerySchema = z.object({
  page: zInt(1, 100000).default(1),
  pageSize: zInt(1, 200).default(25),
  q: zOptionalText(100),
  branchId: zOptionalUuid,
  status: zOptionalText(40),
});
