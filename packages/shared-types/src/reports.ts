/**
 * Report results as the API returns them (Phase 17). The same structure feeds the on-screen preview, print, PDF, Excel
 * and CSV, so every output shows the same rows and the same totals.
 */
export type ReportColumnKind = 'text' | 'money' | 'int' | 'date' | 'percent';

export interface ReportColumn {
  key: string;
  /** Translation key of the column heading. */
  label: string;
  kind: ReportColumnKind;
  /** Money and count columns that are added up in the totals row. */
  total?: boolean;
}

/**
 * A cell: plain text or number-as-string, a name kept in both languages, or a translation key (statuses, types).
 * Money is a decimal string ("1234.50"); dates are ISO (YYYY-MM-DD).
 */
export type ReportCell = string | null | { en: string; gu: string | null } | { t: string };

export type ReportRow = Record<string, ReportCell>;

export interface ReportResult {
  code: string;
  /** Translation key of the report title, or the template's own name. */
  title: string | { en: string; gu: string | null };
  /** The filters applied, after defaults (for the report header). */
  params: Record<string, string | null>;
  columns: ReportColumn[];
  rows: ReportRow[];
  /** Totals of the `total` columns, computed with decimal arithmetic on the server. */
  totals: Record<string, string> | null;
  /** Translation keys of notes printed under the table. */
  notes: string[];
}

export interface ReportDefinitionInfo {
  code: string;
  category: 'registers' | 'deposits' | 'loans' | 'collections' | 'accounting' | 'templates';
  title: string | { en: string; gu: string | null };
  filters: string[];
  /** Filters that must be given. */
  required: string[];
  /** Allowed values of the `status` filter, if any (translation keys under `statusKeys`). */
  statuses?: string[];
  statusKeys?: string;
  /** What the `accountId` filter selects. */
  accountKind?: 'ledger';
  /** What the `productId` filter selects. */
  productKind?: 'savings' | 'rd' | 'fd' | 'loan';
}
