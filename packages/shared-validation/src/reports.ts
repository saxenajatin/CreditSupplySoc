import { z } from 'zod';
import { zDocLanguage, zInt, zIsoDate, zOptionalText, zOptionalUuid, zText } from './primitives';

const emptyToUndefined = (v: unknown) => (v === '' || v === null ? undefined : v);

/** Filters a report may take. Each report declares which of them it uses; the rest are ignored. */
export const REPORT_FILTERS = ['period', 'asOf', 'branch', 'agent', 'member', 'account', 'product', 'status'] as const;
export type ReportFilter = (typeof REPORT_FILTERS)[number];

export const REPORT_FORMATS = ['pdf', 'xlsx', 'csv'] as const;
export type ReportFormat = (typeof REPORT_FORMATS)[number];

export const reportQuerySchema = z
  .object({
    from: z.preprocess(emptyToUndefined, zIsoDate.optional()),
    to: z.preprocess(emptyToUndefined, zIsoDate.optional()),
    asOf: z.preprocess(emptyToUndefined, zIsoDate.optional()),
    branchId: zOptionalUuid,
    agentId: zOptionalUuid,
    memberId: zOptionalUuid,
    /** A ledger account (general ledger) or a product account, depending on the report. */
    accountId: zOptionalUuid,
    /** A scheme or loan product. */
    productId: zOptionalUuid,
    status: z.preprocess(emptyToUndefined, z.string().regex(/^[A-Z_]{2,40}$/, 'validation:code').optional()),
  })
  .refine((q) => !q.from || !q.to || q.from <= q.to, { path: ['to'], message: 'validation:dateRange' });
export type ReportQuery = z.infer<typeof reportQuerySchema>;

export const reportExportQuerySchema = z
  .object({
    format: z.enum(REPORT_FORMATS),
    lang: z.preprocess(emptyToUndefined, zDocLanguage.optional()),
  })
  .and(reportQuerySchema);
export type ReportExportQuery = z.infer<typeof reportExportQuerySchema>;

// ── Configurable report templates ──────────────────────────────────────────
/**
 * A report template is a list of lines, each adding up ledger balances of account groups and/or accounts. It is a
 * configurable template, subject to review by the society's auditor and legal advisor: the society decides the
 * layout; the system only adds up the ledger.
 */
export const REPORT_TEMPLATE_BASES = ['BALANCE', 'MOVEMENT'] as const;
export const REPORT_LINE_TYPES = ['HEADING', 'LINE', 'TOTAL'] as const;
export const REPORT_LINE_SIDES = ['DEBIT', 'CREDIT'] as const;

const zCode = (max: number) =>
  z.preprocess(
    (v) => (typeof v === 'string' ? v.trim().toUpperCase() : v),
    z.string().regex(new RegExp(`^[A-Z0-9_]{1,${max}}$`), 'validation:code'),
  );

export const reportTemplateLineSchema = z
  .object({
    key: zCode(30),
    type: z.enum(REPORT_LINE_TYPES),
    label: zText(200),
    labelGu: zOptionalText(200),
    /** Normal balance side: a DEBIT line shows debit − credit, a CREDIT line credit − debit. */
    side: z.enum(REPORT_LINE_SIDES).default('DEBIT'),
    groupCodes: z.array(zCode(30)).max(50).default([]),
    accountCodes: z.array(zCode(30)).max(200).default([]),
    /** TOTAL lines: keys of earlier lines to add up (a leading '-' subtracts). */
    totalOf: z.array(z.string().regex(/^-?[A-Z0-9_]{1,30}$/, 'validation:code')).max(100).default([]),
  })
  .superRefine((l, ctx) => {
    const issue = (path: string, message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path], message });
    if (l.type === 'LINE' && l.groupCodes.length + l.accountCodes.length === 0) issue('accountCodes', 'validation:reportLineSource');
    if (l.type === 'TOTAL' && l.totalOf.length === 0) issue('totalOf', 'validation:reportLineSource');
    if (l.type === 'HEADING' && (l.groupCodes.length || l.accountCodes.length || l.totalOf.length)) issue('type', 'validation:reportHeadingAmounts');
  });
export type ReportTemplateLine = z.infer<typeof reportTemplateLineSchema>;

export const reportTemplateSchema = z
  .object({
    code: zCode(30),
    name: zText(150),
    nameGu: zOptionalText(150),
    description: zOptionalText(1000),
    basis: z.enum(REPORT_TEMPLATE_BASES),
    lines: z.array(reportTemplateLineSchema).min(1, 'validation:required').max(300),
  })
  .superRefine((t, ctx) => {
    const seen = new Set<string>();
    t.lines.forEach((l, i) => {
      if (seen.has(l.key)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['lines', i, 'key'], message: 'validation:duplicate' });
      for (const ref of l.totalOf) {
        if (!seen.has(ref.replace(/^-/, ''))) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['lines', i, 'totalOf'], message: 'validation:reportTotalOrder' });
      }
      seen.add(l.key);
    });
  });
export type ReportTemplateInput = z.infer<typeof reportTemplateSchema>;

export const reportTemplateStatusSchema = z.object({ status: z.enum(['ACTIVE', 'INACTIVE']) });

export const reportPageSchema = z.object({ page: zInt(1, 100000).default(1) });
