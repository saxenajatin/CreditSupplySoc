/** Approval (maker-checker) action codes. Policies per action live in setting `approval.policies`. */
export const APPROVAL_ACTIONS = [
  'MEMBER_ADMISSION',
  'MEMBER_STATUS_CHANGE',
  'SHARE_ADDITIONAL',
  'SHARE_REFUND',
  'VOUCHER_REVERSAL',
] as const;
export type ApprovalActionCode = (typeof APPROVAL_ACTIONS)[number];

/** Permission a checker must hold (in addition to approvals.decide) for each action. */
export const APPROVAL_ACTION_PERMISSION: Record<ApprovalActionCode, string> = {
  MEMBER_ADMISSION: 'members.approve',
  MEMBER_STATUS_CHANGE: 'members.status.change',
  SHARE_ADDITIONAL: 'members.shares.manage',
  SHARE_REFUND: 'members.shares.manage',
  VOUCHER_REVERSAL: 'accounting.vouchers.reverse',
};

/** Accounting events and their mapping components (cssl_accounting_mappings). */
export const ACCOUNTING_EVENTS = {
  SETTLEMENT: ['CASH'],
  MEMBER_ADMISSION: ['SHARE_CAPITAL', 'ADMISSION_FEE', 'MEMBERSHIP_FEE'],
  SHARE_ADDITIONAL: ['SHARE_CAPITAL'],
  SHARE_REFUND: ['SHARE_CAPITAL'],
} as const satisfies Record<string, readonly string[]>;
export type AccountingEventCode = keyof typeof ACCOUNTING_EVENTS;

/** Setting keys (cssl_system_settings). Values are validated by Zod schemas in @cssl/shared-validation. */
export const SETTING_KEYS = ['membership.rules', 'approval.policies', 'security.policy'] as const;
export type SettingKey = (typeof SETTING_KEYS)[number];

/**
 * Stable API error codes. Clients translate them via the `errors` i18n namespace.
 * Database exceptions raised as `CSSL_<CODE>` map to `<CODE>`.
 */
export const ERROR_CODES = [
  'INTERNAL',
  'VALIDATION_FAILED',
  'NOT_FOUND',
  'CONFLICT',
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'FORBIDDEN_BRANCH',
  'FORBIDDEN_AMOUNT',
  'READ_ONLY_ROLE',
  'RATE_LIMITED',
  'INVALID_CREDENTIALS',
  'ACCOUNT_LOCKED',
  'ACCOUNT_DISABLED',
  'PASSWORD_CHANGE_REQUIRED',
  'PASSWORD_POLICY',
  'PASSWORD_REUSED',
  'SESSION_EXPIRED',
  'REFRESH_TOKEN_REUSED',
  'OTP_INVALID',
  'OTP_EXPIRED',
  'OTP_TOO_MANY_ATTEMPTS',
  'IDEMPOTENCY_KEY_REQUIRED',
  'IDEMPOTENCY_KEY_MISMATCH',
  'IDEMPOTENCY_IN_PROGRESS',
  'SOCIETY_NOT_CONFIGURED',
  'SOCIETY_ALREADY_CONFIGURED',
  'SETTING_NOT_CONFIGURED',
  'FILE_TOO_LARGE',
  'FILE_TYPE_NOT_ALLOWED',
  'MAKER_CANNOT_CHECK',
  'APPROVAL_NOT_PENDING',
  'APPROVAL_LEVEL_NOT_ALLOWED',
  'APPROVAL_ALREADY_DECIDED_BY_USER',
  'APPROVAL_PENDING_EXISTS',
  'FINANCIAL_YEAR_NOT_FOUND',
  'FINANCIAL_YEAR_CLOSED',
  'FINANCIAL_YEAR_OVERLAP',
  'PERIOD_NOT_FOUND',
  'PERIOD_CLOSED',
  'PERIOD_MISMATCH',
  'UNBALANCED_VOUCHER',
  'DUPLICATE_POSTING',
  'IMMUTABLE_RECORD',
  'ALREADY_REVERSED',
  'CANNOT_REVERSE_REVERSAL',
  'REVERSAL_REASON_REQUIRED',
  'VOUCHER_NOT_FOUND',
  'VOUCHER_INVALID_PAYLOAD',
  'VOUCHER_MIN_TWO_LINES',
  'VOUCHER_INVALID_AMOUNT',
  'VOUCHER_INVALID_SIDE',
  'ACCOUNT_NOT_FOUND',
  'ACCOUNT_NOT_POSTABLE',
  'ACCOUNT_MANUAL_POSTING_BLOCKED',
  'ACCOUNTING_MAPPING_MISSING',
  'NUMBER_SERIES_NOT_FOUND',
  'NUMBER_SERIES_BRANCH_REQUIRED',
  'BANK_ACCOUNT_REQUIRED',
  'MEMBER_DUPLICATE',
  'MEMBER_NOT_ACTIVE',
  'MEMBER_INVALID_STATUS_TRANSITION',
  'MEMBER_AGE_NOT_ELIGIBLE',
  'MEMBER_SHARES_OUT_OF_RANGE',
  'MEMBER_NOMINEE_SHARE_TOTAL',
  'MEMBER_NOMINEE_REQUIRED',
  'MEMBER_KYC_REQUIRED',
  'MEMBER_AADHAAR_CONSENT_REQUIRED',
  'MEMBER_HAS_BALANCES',
  'SHARE_REFUND_EXCEEDS_HOLDING',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export interface ApiErrorBody {
  code: ErrorCode;
  message: string;
  params?: Record<string, unknown>;
  details?: { field: string; code: string; params?: Record<string, unknown> }[];
  traceId?: string;
}

export interface Paged<T> {
  data: T[];
  page: number;
  pageSize: number;
  total: number;
}
