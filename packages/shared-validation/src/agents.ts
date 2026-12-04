import { z } from 'zod';
import { paymentSchema } from './members';
import { compareRates } from './loans';
import { compareAmounts, zAmount, zInt, zIsoDate, zOptionalText, zOptionalUuid, zPositiveAmount, zRate, zText, zUuid } from './primitives';
import { RD_ROUNDING_UNITS } from './rd';
import { ROUNDING_MODES } from './savings';

const blankToNull = (v: unknown) => (v === '' || v === undefined ? null : v);
const optionalAmount = z.preprocess(blankToNull, zAmount.nullable());
const optionalDate = z.preprocess(blankToNull, zIsoDate.nullable().optional());
const optionalEnum = <T extends [string, ...string[]]>(values: T) => z.preprocess((v) => (v === '' ? undefined : v), z.enum(values).optional());
const code = (max: number) =>
  z.preprocess((v) => (typeof v === 'string' ? v.trim().toUpperCase() : v), z.string().regex(new RegExp(`^[A-Z0-9_-]{2,${max}}$`), 'validation:code'));
const percent = zRate.refine((v) => compareRates(v, '100') <= 0, 'validation:percentMax');

/** Calendar month as YYYY-MM. */
export const zMonth = z.preprocess(
  (v) => (typeof v === 'string' ? v.trim() : v),
  z.string({ required_error: 'validation:required' }).regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'validation:month'),
);

/** Accounts an agent can collect for. */
export const AGENT_ACCOUNT_TYPES = ['RD', 'LOAN', 'SAVINGS'] as const;
export type AgentAccountType = (typeof AGENT_ACCOUNT_TYPES)[number];
/** CASH is handed in at settlement; digital payments reach the society's bank and are verified by staff before posting. */
export const AGENT_PAYMENT_MODES = ['CASH', 'UPI', 'BANK_TRANSFER'] as const;
export const AGENT_COLLECTION_STATUSES = ['PENDING_VERIFICATION', 'POSTED', 'REJECTED'] as const;
export const AGENT_SETTLEMENT_STATUSES = ['PENDING_APPROVAL', 'SETTLED', 'REJECTED'] as const;
export const AGENT_COMMISSION_STATUSES = ['PENDING_APPROVAL', 'APPROVED', 'PAID', 'REJECTED'] as const;
export const AGENT_ATTENDANCE_STATUSES = ['PRESENT', 'ABSENT', 'HALF_DAY', 'LEAVE'] as const;
export const COMMISSION_RULE_TYPES = ['FIXED_PER_TRANSACTION', 'PERCENT_OF_COLLECTION', 'SLAB', 'PRODUCT_WISE'] as const;
export const COMMISSION_SLAB_MODES = ['FLAT', 'INCREMENTAL'] as const;

// ── Commission rules (mirror the financial engine's CommissionRule; all values are strings) ──
const caps = { min: optionalAmount.optional(), max: optionalAmount.optional() };
const slabSchema = z.object({ upTo: optionalAmount.optional(), ratePercent: percent });

const simpleRuleSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('FIXED_PER_TRANSACTION'), amount: zAmount, ...caps }),
  z.object({ type: z.literal('PERCENT_OF_COLLECTION'), ratePercent: percent, ...caps }),
  z.object({ type: z.literal('SLAB'), mode: z.enum(COMMISSION_SLAB_MODES), slabs: z.array(slabSchema).min(1, 'validation:required').max(20), ...caps }),
]);
export type SimpleCommissionRule = z.infer<typeof simpleRuleSchema>;

const productWiseSchema = z.object({
  type: z.literal('PRODUCT_WISE'),
  /** Rule per account type; a type without a rule uses `defaultRule`, or earns no commission. */
  rules: z.object({ RD: simpleRuleSchema.nullable().optional(), LOAN: simpleRuleSchema.nullable().optional(), SAVINGS: simpleRuleSchema.nullable().optional() }),
  defaultRule: simpleRuleSchema.nullable().optional(),
  ...caps,
});

function checkRule(rule: SimpleCommissionRule | z.infer<typeof productWiseSchema>, ctx: z.RefinementCtx, path: (string | number)[]) {
  if (rule.min && rule.max && compareAmounts(rule.min, rule.max) > 0) ctx.addIssue({ code: 'custom', message: 'validation:maxBelowMin', path: [...path, 'max'] });
  if (rule.type === 'SLAB') {
    rule.slabs.forEach((s, i) => {
      const last = i === rule.slabs.length - 1;
      if (!last && !s.upTo) ctx.addIssue({ code: 'custom', message: 'validation:slabUpToRequired', path: [...path, 'slabs', i, 'upTo'] });
      const prev = i > 0 ? rule.slabs[i - 1].upTo : null;
      if (s.upTo && prev && compareAmounts(s.upTo, prev) <= 0) ctx.addIssue({ code: 'custom', message: 'validation:slabsAscending', path: [...path, 'slabs', i, 'upTo'] });
    });
  }
  if (rule.type === 'PRODUCT_WISE') {
    const subs = Object.entries(rule.rules).filter(([, r]) => !!r) as [string, SimpleCommissionRule][];
    if (!subs.length && !rule.defaultRule) ctx.addIssue({ code: 'custom', message: 'validation:commissionRuleRequired', path: [...path, 'rules'] });
    for (const [k, r] of subs) checkRule(r, ctx, [...path, 'rules', k]);
    if (rule.defaultRule) checkRule(rule.defaultRule, ctx, [...path, 'defaultRule']);
  }
}

export const commissionRuleSchema = z
  .union([simpleRuleSchema, productWiseSchema])
  .superRefine((rule, ctx) => checkRule(rule, ctx, []));
export type CommissionRuleInput = z.infer<typeof commissionRuleSchema>;

export const commissionPlanSchema = z.object({
  code: code(20),
  name: zText(150),
  nameGu: zOptionalText(150),
  rule: commissionRuleSchema,
  roundingMode: z.enum(ROUNDING_MODES),
  roundingUnit: z.enum(RD_ROUNDING_UNITS),
  status: z.enum(['ACTIVE', 'INACTIVE']).default('ACTIVE'),
});
export type CommissionPlanInput = z.infer<typeof commissionPlanSchema>;

// ── Masters ─────────────────────────────────────────────────────────────────
export const agentAreaSchema = z.object({
  branchId: zUuid,
  code: code(20),
  name: zText(150),
  nameGu: zOptionalText(150),
  description: zOptionalText(500),
  status: z.enum(['ACTIVE', 'INACTIVE']).default('ACTIVE'),
});
export type AgentAreaInput = z.infer<typeof agentAreaSchema>;

export const agentSchema = z.object({
  userId: zUuid,
  branchId: zUuid,
  areaId: zOptionalUuid,
  commissionPlanId: zOptionalUuid,
  /** Most cash the agent may hold before settling (blank = no limit). */
  cashLimit: optionalAmount.optional(),
  joiningDate: zIsoDate,
  status: z.enum(['ACTIVE', 'INACTIVE']).default('ACTIVE'),
  remarks: zOptionalText(500),
});
export type AgentInput = z.infer<typeof agentSchema>;

export const agentListQuerySchema = z.object({
  q: zOptionalText(100),
  branchId: zOptionalUuid,
  areaId: zOptionalUuid,
  status: optionalEnum(['ACTIVE', 'INACTIVE']),
});
export type AgentListQuery = z.infer<typeof agentListQuerySchema>;

export const agentAllocationSchema = z.object({
  accountType: z.enum(AGENT_ACCOUNT_TYPES),
  accountId: zUuid,
  fromDate: optionalDate,
  reason: zOptionalText(500),
});
export type AgentAllocationInput = z.infer<typeof agentAllocationSchema>;

export const allocationEndSchema = z.object({ toDate: optionalDate, reason: zOptionalText(500) });
export type AllocationEndInput = z.infer<typeof allocationEndSchema>;

/** Accounts of the agent's branch that can be allocated (search by account or member number / name). */
export const allocatableQuerySchema = z.object({ accountType: z.enum(AGENT_ACCOUNT_TYPES), q: zOptionalText(100) });

export const agentTargetSchema = z.object({
  month: zMonth,
  collectionTarget: zAmount,
  /** Number of different accounts the agent should collect from in the month. */
  accountTarget: zInt(0, 100_000).default(0),
  remarks: zOptionalText(500),
});
export type AgentTargetInput = z.infer<typeof agentTargetSchema>;

export const agentAttendanceSchema = z.object({
  date: zIsoDate,
  status: z.enum(AGENT_ATTENDANCE_STATUSES),
  remarks: zOptionalText(500),
});
export type AgentAttendanceInput = z.infer<typeof agentAttendanceSchema>;

export const attendanceQuerySchema = z.object({ date: optionalDate, branchId: zOptionalUuid });
export const monthQuerySchema = z.object({ month: zMonth.optional(), branchId: zOptionalUuid, agentId: zOptionalUuid });
export type MonthQuery = z.infer<typeof monthQuerySchema>;

// ── Collections ─────────────────────────────────────────────────────────────
/** SVG path data with move/line commands only: drawn inline on receipts without any markup risk. */
export const SIGNATURE_PATH = /^[ML0-9 .]+$/;
/** Signature drawing box (device and receipt). */
export const SIGNATURE_BOX = { width: 1000, height: 400 } as const;

/** Receipt paper: A5 sheet, or a 58 mm / 80 mm thermal roll (Bluetooth receipt printers). */
export const RECEIPT_PAPERS = ['a5', '58mm', '80mm'] as const;
export type ReceiptPaper = (typeof RECEIPT_PAPERS)[number];
export const zReceiptPaper = z.enum(RECEIPT_PAPERS);

export const agentCollectionSchema = z
  .object({
    /** Client-generated id (the mobile transaction UUID). A repeated id never posts twice. */
    clientTxnId: zUuid,
    /** Required when the user recording the collection is not an agent. */
    agentId: zOptionalUuid,
    accountType: z.enum(AGENT_ACCOUNT_TYPES),
    accountId: zUuid,
    amount: zPositiveAmount,
    /** RD late fee collected with the installment. */
    lateFee: zAmount.default('0'),
    valueDate: optionalDate,
    paymentMode: z.enum(AGENT_PAYMENT_MODES),
    paymentRef: zOptionalText(100),
    remarks: zOptionalText(500),
    deviceId: zOptionalText(200),
    /** Member's signature from the device: SVG path data (move/line commands only) in a 1000 × 400 box. */
    signature: z.preprocess((v) => (v === '' ? undefined : v), z.string().max(20000, 'validation:signatureInvalid').regex(SIGNATURE_PATH, 'validation:signatureInvalid').optional().nullable()),
    /** When the agent recorded the collection on the device (ISO date-time with offset). Offline collections sync later. */
    deviceRecordedAt: z.preprocess((v) => (v === '' ? undefined : v), z.string().datetime({ offset: true, message: 'validation:dateTime' }).optional().nullable()),
  })
  .refine((v) => v.paymentMode === 'CASH' || !!v.paymentRef, { message: 'validation:paymentRefRequired', path: ['paymentRef'] })
  .refine((v) => v.accountType === 'RD' || !/[1-9]/.test(v.lateFee), { message: 'validation:lateFeeRdOnly', path: ['lateFee'] });
export type AgentCollectionInput = z.infer<typeof agentCollectionSchema>;

export const collectionVerifySchema = z
  .object({
    decision: z.enum(['VERIFY', 'REJECT']),
    bankAccountId: zOptionalUuid,
    valueDate: optionalDate,
    reason: zOptionalText(500),
  })
  .refine((v) => v.decision === 'REJECT' || !!v.bankAccountId, { message: 'validation:bankAccountRequired', path: ['bankAccountId'] })
  .refine((v) => v.decision === 'VERIFY' || !!v.reason, { message: 'validation:required', path: ['reason'] });
export type CollectionVerifyInput = z.infer<typeof collectionVerifySchema>;

export const collectionListQuerySchema = z.object({
  page: zInt(1, 100000).default(1),
  pageSize: zInt(1, 200).default(25),
  q: zOptionalText(100),
  agentId: zOptionalUuid,
  branchId: zOptionalUuid,
  settlementId: zOptionalUuid,
  status: optionalEnum([...AGENT_COLLECTION_STATUSES]),
  paymentMode: optionalEnum([...AGENT_PAYMENT_MODES]),
  accountType: optionalEnum([...AGENT_ACCOUNT_TYPES]),
  from: optionalDate,
  to: optionalDate,
});
export type CollectionListQuery = z.infer<typeof collectionListQuerySchema>;

// ── Settlement ──────────────────────────────────────────────────────────────
export const agentSettlementSchema = z.object({
  settlementDate: optionalDate,
  /** Cash handed in by the agent. */
  receivedAmount: zAmount,
  remarks: zOptionalText(500),
});
export type AgentSettlementInput = z.infer<typeof agentSettlementSchema>;

export const settlementListQuerySchema = z.object({
  page: zInt(1, 100000).default(1),
  pageSize: zInt(1, 200).default(25),
  agentId: zOptionalUuid,
  branchId: zOptionalUuid,
  status: optionalEnum([...AGENT_SETTLEMENT_STATUSES]),
  from: optionalDate,
  to: optionalDate,
});
export type SettlementListQuery = z.infer<typeof settlementListQuerySchema>;

// ── Commission ──────────────────────────────────────────────────────────────
export const commissionRunSchema = z.object({ month: zMonth, branchId: zOptionalUuid });
export type CommissionRunInput = z.infer<typeof commissionRunSchema>;

export const commissionPaymentSchema = z.object({
  paymentDate: zIsoDate,
  payment: paymentSchema,
  /** Part of the agent's outstanding cash shortage recovered from this commission. */
  recoverShortage: zAmount.default('0'),
  remarks: zOptionalText(500),
});
export type CommissionPaymentInput = z.infer<typeof commissionPaymentSchema>;

export const commissionListQuerySchema = z.object({
  month: zMonth.optional(),
  agentId: zOptionalUuid,
  branchId: zOptionalUuid,
  status: optionalEnum([...AGENT_COMMISSION_STATUSES]),
});
export type CommissionListQuery = z.infer<typeof commissionListQuerySchema>;

export const collectionSummaryQuerySchema = z.object({ from: optionalDate, to: optionalDate, branchId: zOptionalUuid });
export type CollectionSummaryQuery = z.infer<typeof collectionSummaryQuerySchema>;

/** Setting `agent.features`. Digital collections need the society's authorization (rules §14), so they start disabled. */
export const agentFeaturesSchema = z.object({ digitalCollectionsEnabled: z.boolean() });
export type AgentFeatures = z.infer<typeof agentFeaturesSchema>;
