import Decimal from 'decimal.js';
import type { ReportCell, ReportColumn, ReportDefinitionInfo, ReportRow } from '@cssl/shared-types';
import type { ReportFilter, ReportQuery } from '@cssl/shared-validation';
import type { Principal } from '../rbac/principal';

/** Most rows one report may return; above this the user narrows the filters (period, branch). */
export const MAX_REPORT_ROWS = 20000;

/** Row style for the renderers: section heading, subtotal / total line, opening or closing balance line. */
export const STYLE = '_style';
export type RowStyle = 'heading' | 'total' | 'balance';

export interface ReportData {
  columns: ReportColumn[];
  rows: ReportRow[];
  /** Overrides the generic column totals (e.g. trial balance totals as the books compute them). */
  totals?: Record<string, string> | null;
  params?: Record<string, string | null>;
  notes?: string[];
}

export interface ReportDefinition extends Omit<ReportDefinitionInfo, 'title'> {
  title: string;
  /** Module permission the report reads under; its branch scope limits the rows. */
  permission: string;
  run(p: Principal, q: ReportQuery & { asOf: string }): Promise<ReportData>;
}

export const dec = (v: { toString(): string } | string | number | null | undefined) => new Decimal(v === null || v === undefined ? 0 : v.toString());
export const money = (v: Decimal) => v.toFixed(2);
export const loc = (en: string | null | undefined, gu: string | null | undefined): ReportCell => (en ? { en, gu: gu ?? null } : null);
export const tk = (key: string): ReportCell => ({ t: key });

export const col = (key: string, label: string, kind: ReportColumn['kind'], total = false): ReportColumn => ({ key, label, kind, ...(total ? { total } : {}) });

/** Totals of the `total` columns over the data rows (styled rows are headings or subtotals and are skipped). */
export function columnTotals(columns: ReportColumn[], rows: ReportRow[]): Record<string, string> | null {
  const summed = columns.filter((c) => c.total);
  if (!summed.length) return null;
  const sums = new Map(summed.map((c) => [c.key, new Decimal(0)]));
  for (const r of rows) {
    if (r[STYLE]) continue;
    for (const c of summed) {
      const v = r[c.key];
      if (typeof v === 'string' && v !== '') sums.set(c.key, sums.get(c.key)!.plus(v));
    }
  }
  return Object.fromEntries(summed.map((c) => [c.key, c.kind === 'int' ? sums.get(c.key)!.toFixed(0) : money(sums.get(c.key)!)]));
}

export const FILTERS_WITH_DATE: ReportFilter[] = ['period', 'asOf'];
