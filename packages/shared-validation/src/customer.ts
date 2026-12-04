import { z } from 'zod';
import { zInt, zIsoDate, zOptionalText, zText, zUuid } from './primitives';

/**
 * Customer mobile app (Phase 15). Customers read their own data and raise requests; they never move money
 * (rules §8). The only records they change themselves are their nominees and their photo, when the society allows it.
 */

/** Setting `customer.app`. */
export const customerAppSchema = z
  .object({
    /** A signed-in phone stays usable (PIN / fingerprint) for this many days without use; then a new OTP is needed. */
    sessionIdleDays: zInt(1, 365),
    /** Absolute lifetime of one sign-in on a phone, however often it is used. */
    sessionMaxDays: zInt(1, 365),
    /** Members may replace their nominees in the app without a staff approval. */
    nomineeSelfService: z.boolean(),
    /** Members may replace their photo in the app without a staff approval. */
    photoSelfService: z.boolean(),
  })
  .refine((v) => v.sessionIdleDays <= v.sessionMaxDays, { message: 'validation:customerIdleAboveMax', path: ['sessionIdleDays'] });
export type CustomerAppSettings = z.infer<typeof customerAppSchema>;

/** Used until the society saves its own `customer.app` setting. */
export const CUSTOMER_APP_DEFAULTS: CustomerAppSettings = {
  sessionIdleDays: 30,
  sessionMaxDays: 90,
  nomineeSelfService: true,
  photoSelfService: true,
};

export const CUSTOMER_ACCOUNT_TYPES = ['SAVINGS', 'RD', 'FD', 'LOAN'] as const;
export type CustomerAccountType = (typeof CUSTOMER_ACCOUNT_TYPES)[number];

const optionalDate = z.preprocess((v) => (v === '' ? undefined : v), zIsoDate.optional().nullable());

/** Statement range for the app's statement screens and PDFs. */
export const customerRangeQuerySchema = z
  .object({ from: optionalDate, to: optionalDate })
  .refine((v) => !v.from || !v.to || v.from <= v.to, { message: 'validation:dateRange', path: ['to'] });
export type CustomerRangeQuery = z.infer<typeof customerRangeQuerySchema>;

// ── Service requests ──────────────────────────────────────────────────────────
export const SERVICE_REQUEST_TYPES = ['SUPPORT', 'COMPLAINT', 'ACCOUNT_CLOSURE', 'STATEMENT_COPY'] as const;
export type ServiceRequestType = (typeof SERVICE_REQUEST_TYPES)[number];
export const SERVICE_REQUEST_STATUSES = ['OPEN', 'IN_PROGRESS', 'RESOLVED', 'REJECTED', 'CANCELLED'] as const;
export type ServiceRequestStatus = (typeof SERVICE_REQUEST_STATUSES)[number];
/** Requests that refer to one of the member's accounts. */
export const ACCOUNT_REQUEST_TYPES: readonly ServiceRequestType[] = ['ACCOUNT_CLOSURE', 'STATEMENT_COPY'];
/** Accounts a member can ask to close at the branch (a loan closes by repayment, not by request). */
export const CLOSABLE_ACCOUNT_TYPES: readonly CustomerAccountType[] = ['SAVINGS', 'RD', 'FD'];

export const serviceRequestCreateSchema = z
  .object({
    requestType: z.enum(SERVICE_REQUEST_TYPES),
    accountType: z.enum(CUSTOMER_ACCOUNT_TYPES).optional().nullable(),
    accountId: z.preprocess((v) => (v === '' ? undefined : v), zUuid.optional().nullable()),
    /** Statement copy: the period wanted (both optional: the whole account history). */
    fromDate: optionalDate,
    toDate: optionalDate,
    subject: zText(150),
    description: zText(2000),
  })
  .superRefine((v, ctx) => {
    const needsAccount = ACCOUNT_REQUEST_TYPES.includes(v.requestType);
    if (needsAccount && (!v.accountType || !v.accountId)) {
      ctx.addIssue({ code: 'custom', message: 'validation:required', path: ['accountId'] });
    }
    if (!needsAccount && (v.accountType || v.accountId)) {
      ctx.addIssue({ code: 'custom', message: 'validation:serviceRequestNoAccount', path: ['accountId'] });
    }
    if (v.requestType === 'ACCOUNT_CLOSURE' && v.accountType && !CLOSABLE_ACCOUNT_TYPES.includes(v.accountType)) {
      ctx.addIssue({ code: 'custom', message: 'validation:serviceRequestNotClosable', path: ['accountType'] });
    }
    if (v.requestType !== 'STATEMENT_COPY' && (v.fromDate || v.toDate)) {
      ctx.addIssue({ code: 'custom', message: 'validation:serviceRequestNoPeriod', path: ['fromDate'] });
    }
    if (v.fromDate && v.toDate && v.fromDate > v.toDate) {
      ctx.addIssue({ code: 'custom', message: 'validation:dateRange', path: ['toDate'] });
    }
  });
export type ServiceRequestCreateInput = z.infer<typeof serviceRequestCreateSchema>;

/** A message in a request's conversation (member or staff). */
export const serviceRequestMessageSchema = z.object({ body: zText(2000) });
export type ServiceRequestMessageInput = z.infer<typeof serviceRequestMessageSchema>;

export const serviceRequestCancelSchema = z.object({ reason: zOptionalText(500) });

/** Staff: move a request on. Resolving or rejecting needs a reply the member will read. */
export const serviceRequestStatusSchema = z
  .object({
    status: z.enum(['IN_PROGRESS', 'RESOLVED', 'REJECTED']),
    message: zOptionalText(2000),
  })
  .refine((v) => v.status === 'IN_PROGRESS' || !!v.message, { message: 'validation:required', path: ['message'] });
export type ServiceRequestStatusInput = z.infer<typeof serviceRequestStatusSchema>;

export const serviceRequestListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
  status: z.preprocess((v) => (v === '' ? undefined : v), z.enum(SERVICE_REQUEST_STATUSES).optional()),
  requestType: z.preprocess((v) => (v === '' ? undefined : v), z.enum(SERVICE_REQUEST_TYPES).optional()),
  branchId: z.preprocess((v) => (v === '' ? undefined : v), zUuid.optional().nullable()),
  /** Request number, member number or member name. */
  q: zOptionalText(100),
});
export type ServiceRequestListQuery = z.infer<typeof serviceRequestListQuerySchema>;
