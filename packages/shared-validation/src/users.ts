import { z } from 'zod';
import { toAsciiDigits, zEmail, zLanguage, zMobile, zOptionalMobile, zOptionalText, zOptionalUuid, zAmount, zInt, zText, zUuid } from './primitives';

export const loginSchema = z.object({
  username: zText(80),
  password: z.string().min(1, 'validation:required').max(200),
  deviceId: zOptionalText(200),
  deviceName: zOptionalText(200),
  // Password sign-in is for staff only; the customer app signs in by OTP (its longer session limits must not be claimable here).
  clientApp: z.enum(['admin-web', 'agent-mobile']).default('admin-web'),
});
export type LoginInput = z.infer<typeof loginSchema>;

export const refreshSchema = z.object({ refreshToken: z.string().min(20).max(500) });

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'validation:required').max(200),
  newPassword: z.string().min(8, 'validation:passwordMin').max(200),
});

export const otpRequestSchema = z.object({
  // Gujarati digits typed on the phone are normalised to ASCII (rules §10).
  mobile: zMobile,
  purpose: z.enum(['CUSTOMER_LOGIN']),
});
export const otpVerifySchema = otpRequestSchema.extend({
  code: z.preprocess((v) => (typeof v === 'string' ? toAsciiDigits(v.trim()) : v), z.string().regex(/^\d{4,6}$/, 'validation:otp')),
  deviceId: zOptionalText(200),
  deviceName: zOptionalText(200),
});

export const roleAssignmentSchema = z.object({
  roleId: zUuid,
  branchId: zOptionalUuid,
});

export const userCreateSchema = z.object({
  username: z.preprocess(
    (v) => (typeof v === 'string' ? v.trim().toLowerCase() : v),
    z.string().regex(/^[a-z0-9._@-]{3,80}$/, 'validation:username'),
  ),
  fullName: zText(150),
  fullNameGu: zOptionalText(150),
  email: zEmail,
  mobile: zOptionalMobile,
  employeeCode: zOptionalText(30),
  homeBranchId: zOptionalUuid,
  preferredLanguage: zLanguage.default('en'),
  roles: z.array(roleAssignmentSchema).min(1, 'validation:roleRequired'),
});
export type UserCreateInput = z.infer<typeof userCreateSchema>;

export const userUpdateSchema = userCreateSchema.omit({ username: true }).extend({
  status: z.enum(['ACTIVE', 'LOCKED', 'DISABLED']),
});
export type UserUpdateInput = z.infer<typeof userUpdateSchema>;

export const preferenceSchema = z.object({ preferredLanguage: zLanguage });

export const roleSchema = z.object({
  code: z.preprocess(
    (v) => (typeof v === 'string' ? v.trim().toUpperCase() : v),
    z.string().regex(/^[A-Z][A-Z0-9_]{2,49}$/, 'validation:code'),
  ),
  name: zText(100),
  nameGu: zOptionalText(100),
  description: zOptionalText(500),
  isReadOnly: z.boolean().default(false),
  status: z.enum(['ACTIVE', 'INACTIVE']).default('ACTIVE'),
});
export type RoleInput = z.infer<typeof roleSchema>;

export const roleGrantsSchema = z.object({
  grants: z.array(
    z.object({
      permissionCode: z.string().min(3).max(100),
      maxAmount: z.preprocess((v) => (v === '' ? null : v), zAmount.nullable().optional()),
      approvalLevel: z.preprocess((v) => (v === '' ? null : v), zInt(1, 9).nullable().optional()),
    }),
  ),
});
export type RoleGrantsInput = z.infer<typeof roleGrantsSchema>;

export const approvalDecisionSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT']),
  remarks: zOptionalText(1000),
}).refine((v) => v.decision === 'APPROVE' || (v.remarks ?? '').length > 0, {
  message: 'validation:remarksRequired',
  path: ['remarks'],
});
export type ApprovalDecisionInput = z.infer<typeof approvalDecisionSchema>;

export const listQuerySchema = z.object({
  page: zInt(1, 100000).default(1),
  pageSize: zInt(1, 200).default(25),
  q: zOptionalText(100),
  branchId: zOptionalUuid,
  status: zOptionalText(40),
  from: zOptionalText(10),
  to: zOptionalText(10),
  sort: zOptionalText(40),
});
export type ListQuery = z.infer<typeof listQuerySchema>;
