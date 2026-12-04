import { HttpStatus, Injectable } from '@nestjs/common';
import ExcelJS from 'exceljs';
import type { ReportCell, ReportColumn, ReportResult } from '@cssl/shared-types';
import type { ReportFormat } from '@cssl/shared-validation';
import { createTranslator, formatCurrency, formatDate, formatNumber, resources, type DatePattern, type Language } from '@cssl/i18n';
import { PrismaService } from '../../prisma/prisma.service';
import { AppError } from '../../common/errors';
import { PdfService } from '../documents/pdf.service';
import { SocietyClock } from '../society/society-clock.service';
import { STYLE } from './report-model';

export type ExportLanguage = 'en' | 'gu' | 'en+gu';
const t = createTranslator(resources);

const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const EXCEL_DATE: Record<DatePattern, string> = {
  'DD/MM/YYYY': 'dd/mm/yyyy', 'DD-MM-YYYY': 'dd-mm-yyyy', 'YYYY-MM-DD': 'yyyy-mm-dd', 'DD MMM YYYY': 'dd mmm yyyy',
};

/**
 * Report output: PDF (HTML through headless Chromium, which shapes Gujarati correctly), Excel and CSV, each in English,
 * Gujarati or both. All three are drawn from the same ReportResult, so rows and totals match the screen. Language only
 * changes labels and digits; amounts in Excel and CSV stay plain numbers.
 */
@Injectable()
export class ReportExportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pdf: PdfService,
    private readonly clock: SocietyClock,
  ) {}

  async export(report: ReportResult, format: ReportFormat, requested?: ExportLanguage): Promise<{ buffer: Buffer; contentType: string; filename: string }> {
    const c = await this.context(report, requested);
    const stamp = report.params.asOf ?? [report.params.from, report.params.to].filter(Boolean).join('_');
    const base = `${report.code.replace(/[^a-z0-9-]/gi, '-')}${stamp ? `-${stamp}` : ''}`;
    switch (format) {
      case 'xlsx':
        return { buffer: await this.xlsx(report, c), contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', filename: `${base}.xlsx` };
      case 'csv':
        return { buffer: this.csv(report, c), contentType: 'text/csv; charset=utf-8', filename: `${base}.csv` };
      case 'pdf':
        return { buffer: await this.pdfDoc(report, c), contentType: 'application/pdf', filename: `${base}.pdf` };
    }
  }

  // ── Language context ──────────────────────────────────────────────────────
  private async context(report: ReportResult, requested?: ExportLanguage) {
    const society = await this.prisma.society.findFirst();
    if (!society) throw new AppError('SOCIETY_NOT_CONFIGURED', HttpStatus.CONFLICT);
    const lang = (requested ?? society.document_language) as ExportLanguage;
    const langs: Language[] = lang === 'en+gu' ? ['en', 'gu'] : [lang];
    const numerals = society.gujarati_numerals ? ('gujr' as const) : ('latn' as const);
    const pattern = society.date_format as DatePattern;
    /** One text per language, joined when both are printed and they differ. */
    const both = (per: (l: Language) => string) => [...new Set(langs.map(per))].filter((v) => v !== '').join(' / ');
    const label = (key: string, params: Record<string, string | number> = {}) => both((l) => t(l, key, params));
    const text = (cell: ReportCell): string => {
      if (cell === null || cell === undefined) return '';
      if (typeof cell === 'string') return cell;
      if ('t' in cell) return label(cell.t);
      return both((l) => (l === 'gu' && cell.gu ? cell.gu : cell.en));
    };
    const title = typeof report.title === 'string' ? label(report.title) : both((l) => (l === 'gu' && (report.title as { gu: string | null }).gu ? (report.title as { gu: string }).gu : (report.title as { en: string }).en));
    const societyName = both((l) => (l === 'gu' && society.name_gu ? society.name_gu : society.name));
    const pick = (en: string, gu: string | null | undefined) => both((l) => (l === 'gu' && gu ? gu : en));
    const params = await this.describeParams(report, label, pick, (iso) => formatDate(iso, { lang: langs[0], numerals, pattern }));
    return { society, lang, langs, numerals, pattern, label, text, title, societyName, params, generatedOn: await this.clock.today() };
  }

  /** The filters in words: names instead of ids. */
  private async describeParams(
    report: ReportResult, label: (k: string) => string, pick: (en: string, gu: string | null | undefined) => string, date: (iso: string) => string,
  ): Promise<string[]> {
    const p = report.params;
    const out: string[] = [];
    if (p.from && p.to) out.push(`${label('reports:filters.period')}: ${date(p.from)} – ${date(p.to)}`);
    if (p.asOf) out.push(`${label('reports:filters.asOf')}: ${date(p.asOf)}`);
    const named = async (key: string, find: () => Promise<string | null | undefined>) => {
      const v = await find();
      if (v) out.push(`${label(key)}: ${v}`);
    };
    if (p.branchId) await named('reports:filters.branch', async () => {
      const b = await this.prisma.branch.findUnique({ where: { id: p.branchId! } });
      return b ? pick(b.name, b.name_gu) : null;
    });
    else if ('branchId' in p) out.push(`${label('reports:filters.branch')}: ${label('reports:allBranches')}`);
    if (p.agentId) {
      await named('reports:filters.agent', async () => {
        const a = await this.prisma.agent.findUnique({ where: { id: p.agentId! } });
        return a ? `${a.agent_code}` : null;
      });
    }
    if (p.memberId) {
      await named('reports:filters.member', async () => {
        const m = await this.prisma.member.findUnique({ where: { id: p.memberId! } });
        return m ? `${m.member_no ?? m.application_no} · ${pick(m.full_name, m.full_name_gu)}` : null;
      });
    }
    if (p.productId) {
      await named('reports:filters.product', async () => {
        const id = p.productId!;
        const [s, r, f, l] = await Promise.all([
          this.prisma.savingsScheme.findUnique({ where: { id } }), this.prisma.rdScheme.findUnique({ where: { id } }),
          this.prisma.fdScheme.findUnique({ where: { id } }), this.prisma.loanProduct.findUnique({ where: { id } }),
        ]);
        const x = s ?? r ?? f ?? l;
        return x ? pick(x.name, x.name_gu) : null;
      });
    }
    if (p.account) out.push(`${label('reports:filters.account')}: ${p.account}`);
    if (p.status) out.push(`${label('reports:filters.status')}: ${p.statusLabel ? label(p.statusLabel) : p.status}`);
    if (p.template) out.push(`${label('reports:filters.template')}: ${p.template}`);
    return out;
  }

  // ── Excel ─────────────────────────────────────────────────────────────────
  /**
   * Amounts go into Excel as numbers so they can be added up there; this is the one place a decimal string becomes a
   * JS number, for display only (NUMERIC(18,2) values stay exact below 2^53 paise). Totals are not Excel formulas:
   * they are the server's decimal totals, so the file shows exactly what the screen shows.
   */
  private async xlsx(report: ReportResult, c: Awaited<ReturnType<ReportExportService['context']>>): Promise<Buffer> {
    const wb = new ExcelJS.Workbook();
    wb.creator = c.societyName;
    wb.created = new Date();
    const ws = wb.addWorksheet(report.code.slice(0, 31), { views: [{ state: 'frozen', ySplit: 0 }] });
    const n = report.columns.length;
    const title = (text: string, size: number, bold = true) => {
      const row = ws.addRow([text]);
      row.font = { bold, size };
      ws.mergeCells(row.number, 1, row.number, Math.max(n, 1));
    };
    title(c.societyName, 14);
    title(c.title, 12);
    for (const line of c.params) title(line, 10, false);
    ws.addRow([]);
    const header = ws.addRow(report.columns.map((col) => c.label(col.label)));
    header.font = { bold: true };
    header.alignment = { wrapText: true, vertical: 'middle' };
    header.eachCell((cell) => {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F3F5' } };
      cell.border = { bottom: { style: 'thin' } };
    });
    ws.views = [{ state: 'frozen', ySplit: header.number }];

    const value = (col: ReportColumn, cell: ReportCell): ExcelJS.CellValue => {
      if (cell === null || cell === undefined || cell === '') return null;
      if (typeof cell !== 'string') return c.text(cell);
      switch (col.kind) {
        case 'money':
        case 'percent':
        case 'int':
          return Number(cell);
        case 'date':
          return new Date(`${cell}T00:00:00Z`);
        default:
          return cell;
      }
    };
    const format = (col: ReportColumn) =>
      col.kind === 'money' ? '#,##0.00;-#,##0.00' : col.kind === 'percent' ? '0.00' : col.kind === 'int' ? '0' : col.kind === 'date' ? EXCEL_DATE[c.pattern] : undefined;

    for (const r of report.rows) {
      const row = ws.addRow(report.columns.map((col) => value(col, r[col.key] ?? null)));
      const style = r[STYLE];
      if (style === 'heading' || style === 'total' || style === 'balance') row.font = { bold: true };
      report.columns.forEach((col, i) => {
        const f = format(col);
        if (f) row.getCell(i + 1).numFmt = f;
      });
    }
    if (report.totals) {
      const row = ws.addRow(report.columns.map((col, i) => {
        const v = report.totals![col.key];
        if (v !== undefined) return Number(v);
        return i === 0 ? c.label('reports:total') : null;
      }));
      row.font = { bold: true };
      row.eachCell((cell) => (cell.border = { top: { style: 'thin' }, bottom: { style: 'double' } }));
      report.columns.forEach((col, i) => {
        const f = format(col);
        if (f && report.totals![col.key] !== undefined) row.getCell(i + 1).numFmt = f;
      });
    }
    ws.addRow([]);
    for (const note of report.notes) title(c.label(note), 9, false);
    title(c.label('reports:generatedOn', { date: formatDate(c.generatedOn, { lang: c.langs[0], numerals: 'latn', pattern: c.pattern }) }), 9, false);

    report.columns.forEach((col, i) => {
      const widest = Math.max(
        c.label(col.label).length,
        ...report.rows.slice(0, 500).map((r) => (typeof r[col.key] === 'string' ? String(r[col.key]).length : c.text(r[col.key] ?? null).length)),
      );
      ws.getColumn(i + 1).width = Math.min(Math.max(widest + 2, col.kind === 'money' ? 14 : col.kind === 'date' ? 12 : 8), 50);
    });
    ws.pageSetup = { orientation: n > 7 ? 'landscape' : 'portrait', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: `${header.number}:${header.number}` };
    return Buffer.from(await wb.xlsx.writeBuffer());
  }

  // ── CSV ───────────────────────────────────────────────────────────────────
  /** UTF-8 with a byte-order mark so spreadsheet programs read Gujarati correctly. Values are unformatted. */
  private csv(report: ReportResult, c: Awaited<ReturnType<ReportExportService['context']>>): Buffer {
    const q = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    const lines = [report.columns.map((col) => q(c.label(col.label))).join(',')];
    for (const r of report.rows) lines.push(report.columns.map((col) => q(c.text(r[col.key] ?? null))).join(','));
    if (report.totals) lines.push(report.columns.map((col, i) => q(report.totals![col.key] ?? (i === 0 ? c.label('reports:total') : ''))).join(','));
    return Buffer.from(`\uFEFF${lines.join('\r\n')}\r\n`, 'utf8');
  }

  // ── PDF ───────────────────────────────────────────────────────────────────
  private async pdfDoc(report: ReportResult, c: Awaited<ReturnType<ReportExportService['context']>>): Promise<Buffer> {
    const lang = c.langs[c.langs.length - 1];
    const display = (col: ReportColumn, cell: ReportCell): string => {
      if (cell === null || cell === undefined || cell === '') return '';
      if (typeof cell !== 'string') return esc(c.text(cell));
      switch (col.kind) {
        case 'money':
          return esc(formatCurrency(cell, { lang, numerals: c.numerals }));
        case 'percent':
          return esc(formatNumber(cell, { lang, numerals: c.numerals, scale: 2 }));
        case 'int':
          return esc(formatNumber(cell, { lang, numerals: c.numerals, scale: 0 }));
        case 'date':
          return esc(formatDate(cell, { lang, numerals: c.numerals, pattern: c.pattern }));
        default:
          return esc(cell);
      }
    };
    const numeric = (col: ReportColumn) => col.kind === 'money' || col.kind === 'int' || col.kind === 'percent';
    const th = report.columns.map((col) => `<th class="${numeric(col) ? 'num' : ''}">${c.langs.map((l) => `<div class="l-${l}">${esc(t(l, col.label))}</div>`).join('')}</th>`).join('');
    const body = report.rows.map((r) => {
      const style = r[STYLE];
      return `<tr class="${typeof style === 'string' ? style : ''}">${report.columns.map((col) => `<td class="${numeric(col) ? 'num' : ''}">${display(col, r[col.key] ?? null)}</td>`).join('')}</tr>`;
    }).join('');
    const totals = report.totals
      ? `<tfoot><tr>${report.columns.map((col, i) => `<td class="${numeric(col) ? 'num' : ''}">${report.totals![col.key] !== undefined ? display(col, report.totals![col.key]) : i === 0 ? esc(c.label('reports:total')) : ''}</td>`).join('')}</tr></tfoot>`
      : '';
    const empty = report.rows.length === 0 ? `<tr><td colspan="${report.columns.length}" class="empty">${esc(c.label('reports:noRows'))}</td></tr>` : '';
    const html = `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><style>
${this.pdf.fonts()}
*{box-sizing:border-box}
body{font-family:'Noto Sans','Noto Sans Gujarati',sans-serif;font-size:9.5px;color:#111;margin:0;line-height:1.4}
.l-gu{font-family:'Noto Sans Gujarati','Noto Sans',sans-serif}
.head{border-bottom:2px solid #1f3a5f;padding-bottom:6px;margin-bottom:8px}
.society{font-size:15px;font-weight:700;color:#1f3a5f}
.title{font-size:13px;font-weight:700;margin-top:2px}
.params{color:#444;margin-top:2px}
table{width:100%;border-collapse:collapse}
thead{display:table-header-group}
tfoot{display:table-row-group}
tr{page-break-inside:avoid}
th,td{border:1px solid #c3c8ce;padding:3px 5px;vertical-align:top;text-align:left}
th{background:#f1f3f5;font-weight:700}
th .l-gu{font-weight:700}
.num{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
tr.heading td{background:#f7f8f9;font-weight:700}
tr.total td,tfoot td{font-weight:700;border-top:1.5px solid #555}
tr.balance td{font-style:italic;font-weight:700}
.empty{text-align:center;color:#666;padding:12px}
.notes{margin-top:10px;color:#555;font-size:8.5px}
</style></head><body>
<div class="head">
  <div class="society">${esc(c.societyName)}</div>
  <div class="muted">${esc(c.label('documents:registrationNo'))}: ${esc(c.society.registration_no)}</div>
  <div class="title">${esc(c.title)}</div>
  ${c.params.map((l) => `<div class="params">${esc(l)}</div>`).join('')}
</div>
<table><thead><tr>${th}</tr></thead><tbody>${body}${empty}</tbody>${totals}</table>
<div class="notes">${report.notes.map((n) => `<div>${esc(c.label(n))}</div>`).join('')}
<div>${esc(c.label('reports:generatedOn', { date: formatDate(c.generatedOn, { lang, numerals: c.numerals, pattern: c.pattern }) }))}</div></div>
</body></html>`;
    return this.pdf.render(html, { landscape: report.columns.length > 7, pageNumbers: true });
  }
}
