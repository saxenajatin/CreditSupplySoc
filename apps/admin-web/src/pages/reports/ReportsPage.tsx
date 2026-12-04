import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { ReportCell, ReportColumn, ReportDefinitionInfo, ReportResult } from '@cssl/shared-types';
import type { Paged } from '@cssl/shared-types';
import { api } from '../../lib/api';
import { useErrorText, useFmt, useSetupStatus } from '../../lib/hooks';
import { useAuth } from '../../stores/auth';
import { useUi, useToasts } from '../../stores/ui';
import { Alert, Button, Card, Field, Input, Modal, PageHeader, Select, Spinner } from '../../components/ui';
import { BranchPicker, todayIso, usePeriod } from '../accounting/booksShared';
import { useAccounts } from '../accounting/AccountsPage';
import { useSavingsSchemes } from '../savings/shared';
import { useRdSchemes } from '../rd/shared';
import { useFdSchemes } from '../fd/shared';
import { useLoanProducts } from '../loans/shared';
import type { AgentRow } from '../agents/shared';

type Lang = 'en' | 'gu' | 'en+gu';
const CATEGORIES = ['registers', 'deposits', 'loans', 'collections', 'accounting', 'templates'] as const;
const STYLE = '_style';

interface MemberOption { id: string; memberNo: string | null; fullName: string; fullNameGu: string | null }

/** Reports hub: every register, book and template report with its filters, an on-screen preview, print and exports. */
export function ReportsPage() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const [params, setParams] = useSearchParams();
  const catalogue = useQuery({ queryKey: ['reports-catalogue'], queryFn: () => api.get<ReportDefinitionInfo[]>('/reports') });
  const code = params.get('code') ?? '';
  const def = catalogue.data?.find((d) => d.code === code);
  const title = (d: ReportDefinitionInfo) => (typeof d.title === 'string' ? t(d.title) : fmt.local(d.title.en, d.title.gu));

  return (
    <div>
      <div className="no-print"><PageHeader title={t('reports:title')} subtitle={t('reports:subtitle')} /></div>
      <div className="grid gap-4 lg:grid-cols-[17rem_1fr] print:block">
        <nav aria-label={t('reports:title')} className="no-print space-y-3">
          {catalogue.isLoading && <Spinner />}
          {CATEGORIES.map((cat) => {
            const items = catalogue.data?.filter((d) => d.category === cat) ?? [];
            if (!items.length) return null;
            return (
              <Card key={cat} title={t(`reports:categories.${cat}`)}>
                <ul className="-mx-2 space-y-0.5">
                  {items.map((d) => (
                    <li key={d.code}>
                      <button type="button" onClick={() => setParams({ code: d.code })} aria-current={d.code === code ? 'page' : undefined}
                        className={`w-full rounded px-2 py-1.5 text-left text-sm ${d.code === code ? 'bg-brand-50 font-semibold text-brand-700' : 'text-slate-700 hover:bg-slate-100'}`}>
                        {title(d)}
                      </button>
                    </li>
                  ))}
                </ul>
              </Card>
            );
          })}
        </nav>
        <div className="min-w-0">
          {def ? <ReportRunner key={def.code} def={def} title={title(def)} /> : !catalogue.isLoading && <Alert>{t('reports:chooseReport')}</Alert>}
        </div>
      </div>
    </div>
  );
}

function ReportRunner({ def, title }: { def: ReportDefinitionInfo; title: string }) {
  const { t, i18n } = useTranslation();
  const fmt = useFmt();
  const errorText = useErrorText();
  const notify = useToasts((s) => s.push);
  const setup = useSetupStatus();
  const period = usePeriod();
  const topBranch = useUi((s) => s.branchId);
  const [asOf, setAsOf] = useState(todayIso());
  const [branchId, setBranchId] = useState<string | null>(topBranch);
  const [agentId, setAgentId] = useState('');
  const [memberId, setMemberId] = useState('');
  const [accountId, setAccountId] = useState('');
  const [productId, setProductId] = useState('');
  const [status, setStatus] = useState('');
  const [lang, setLang] = useState<Lang>(() => (i18n.language === 'gu' ? 'gu' : 'en'));
  const [busy, setBusy] = useState<string | null>(null);
  const [pdf, setPdf] = useState<string | null>(null);
  const has = (f: string) => def.filters.includes(f);

  const query = useMemo(() => ({
    ...(has('period') ? { from: period.from, to: period.to } : {}),
    ...(has('asOf') ? { asOf } : {}),
    ...(has('branch') ? { branchId } : {}),
    ...(has('agent') ? { agentId } : {}),
    ...(has('member') ? { memberId } : {}),
    ...(has('account') ? { accountId } : {}),
    ...(has('product') ? { productId } : {}),
    ...(has('status') ? { status } : {}),
  }), [def, period.from, period.to, asOf, branchId, agentId, memberId, accountId, productId, status]);
  const ready = (!has('period') || period.ready) && (!def.required.includes('account') || !!accountId) && (!has('asOf') || !!asOf);
  const report = useQuery({
    queryKey: ['report', def.code, query],
    queryFn: () => api.get<ReportResult>(`/reports/${encodeURIComponent(def.code)}`, query),
    enabled: ready,
  });

  const exportFile = async (format: 'pdf' | 'xlsx' | 'csv') => {
    setBusy(format);
    try {
      const url = await api.blobUrl(`/reports/${encodeURIComponent(def.code)}/export`, { ...query, format, lang });
      if (format === 'pdf') {
        setPdf(url);
      } else {
        const a = document.createElement('a');
        a.href = url;
        a.download = `${def.code}-${has('asOf') ? asOf : `${period.from}_${period.to}`}.${format}`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
      }
    } catch (e) {
      notify('error', errorText(e) || t('reports:exportFailed'));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-4">
      <Card className="no-print" title={title}>
        <div className="flex flex-wrap items-end gap-3">
          {has('period') && <>
            <Field label={t('reports:filters.from')} className="w-auto"><Input type="date" className="w-auto" value={period.from} onChange={(e) => period.setFrom(e.target.value)} /></Field>
            <Field label={t('reports:filters.to')} className="w-auto"><Input type="date" className="w-auto" value={period.to} onChange={(e) => period.setTo(e.target.value)} /></Field>
          </>}
          {has('asOf') && <Field label={t('reports:filters.asOf')} className="w-auto"><Input type="date" className="w-auto" value={asOf} onChange={(e) => setAsOf(e.target.value)} /></Field>}
          {has('branch') && <BranchPicker value={branchId} onChange={setBranchId} label={t('reports:filters.branch')} />}
          {has('agent') && <AgentFilter branchId={branchId} value={agentId} onChange={setAgentId} />}
          {has('product') && def.productKind && <ProductFilter kind={def.productKind} value={productId} onChange={setProductId} />}
          {has('status') && def.statuses && (
            <Field label={t('reports:filters.status')} className="w-auto">
              <Select className="w-auto" value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="">{t('reports:filters.allStatuses')}</option>
                {def.statuses.map((s) => <option key={s} value={s}>{t(`${def.statusKeys}.${s}`)}</option>)}
              </Select>
            </Field>
          )}
          {has('account') && def.accountKind === 'ledger' && <LedgerAccountFilter value={accountId} onChange={setAccountId} />}
          {has('member') && <MemberFilter value={memberId} onChange={setMemberId} />}
        </div>
        <div className="mt-4 flex flex-wrap items-end gap-2 border-t border-slate-100 pt-3">
          <Field label={t('reports:outputLanguage')} className="w-auto">
            <Select className="w-auto" value={lang} onChange={(e) => setLang(e.target.value as Lang)}>
              <option value="en">{t('reports:languages.en')}</option>
              <option value="gu">{t('reports:languages.gu')}</option>
              <option value="en+gu">{t('reports:languages.both')}</option>
            </Select>
          </Field>
          <Button variant="secondary" disabled={!report.data} onClick={() => window.print()}>{t('reports:print')}</Button>
          <Button variant="secondary" disabled={!ready} loading={busy === 'pdf'} onClick={() => exportFile('pdf')}>{t('reports:exportPdf')}</Button>
          <Button variant="secondary" disabled={!ready} loading={busy === 'xlsx'} onClick={() => exportFile('xlsx')}>{t('reports:exportXlsx')}</Button>
          <Button variant="secondary" disabled={!ready} loading={busy === 'csv'} onClick={() => exportFile('csv')}>{t('reports:exportCsv')}</Button>
        </div>
      </Card>
      {!ready && def.required.includes('account') && !accountId && <Alert>{t('reports:filters.chooseAccount')}</Alert>}
      {report.isError && <Alert tone="error">{errorText(report.error)}</Alert>}
      {ready && report.isLoading && <Spinner />}
      {report.data && <ReportTable report={report.data} title={title} societyName={fmt.local(setup.data?.society?.name, setup.data?.society?.nameGu)} />}
      <Modal open={!!pdf} title={title} wide onClose={() => { if (pdf) URL.revokeObjectURL(pdf); setPdf(null); }}>
        {pdf && <iframe title={title} src={pdf} className="h-[70vh] w-full" />}
      </Modal>
    </div>
  );
}

/** On-screen preview; also the print layout (the filters and menus are hidden when printing). */
export function ReportTable({ report, title, societyName }: { report: ReportResult; title: string; societyName?: string }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const text = (cell: ReportCell): string => {
    if (cell === null || cell === undefined) return '';
    if (typeof cell === 'string') return cell;
    if ('t' in cell) return t(cell.t);
    return fmt.local(cell.en, cell.gu);
  };
  const value = (col: ReportColumn, cell: ReportCell) => {
    if (typeof cell !== 'string' || cell === '') return text(cell);
    switch (col.kind) {
      case 'money': return cell.startsWith('-') ? `−${fmt.money(cell.slice(1))}` : fmt.money(cell);
      case 'int': return fmt.num(cell);
      case 'percent': return fmt.num(cell, 2);
      case 'date': return fmt.date(cell);
      default: return cell;
    }
  };
  const numeric = (col: ReportColumn) => col.kind === 'money' || col.kind === 'int' || col.kind === 'percent';
  const p = report.params;
  const period = p.from && p.to ? `${t('reports:filters.period')}: ${fmt.date(p.from)} – ${fmt.date(p.to)}` : p.asOf ? `${t('reports:filters.asOf')}: ${fmt.date(p.asOf)}` : '';
  return (
    <section className="rounded-lg border border-slate-200 bg-white shadow-sm print:border-0 print:shadow-none">
      <header className="border-b border-slate-200 px-4 py-3">
        {societyName && <div className="hidden text-base font-bold text-slate-900 print:block">{societyName}</div>}
        <h2 className="text-base font-semibold text-slate-900">{title}</h2>
        <p className="text-xs text-slate-600">{[period, t('reports:rowCount', { count: report.rows.filter((r) => !r[STYLE]).length })].filter(Boolean).join(' · ')}</p>
      </header>
      <div className="overflow-x-auto">
        <table className="min-w-full divide-y divide-slate-200 text-sm print:text-[10px]">
          <thead className="bg-slate-50">
            <tr>{report.columns.map((c) => <th key={c.key} scope="col" className={`px-3 py-2 text-xs font-semibold uppercase tracking-wide text-slate-600 ${numeric(c) ? 'text-right' : 'text-left'}`}>{t(c.label)}</th>)}</tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {report.rows.length === 0 && <tr><td colSpan={report.columns.length} className="px-3 py-6 text-center text-slate-500">{t('reports:noRows')}</td></tr>}
            {report.rows.map((r, i) => {
              const style = r[STYLE];
              const cls = style === 'heading' ? 'bg-slate-50 font-semibold' : style === 'total' ? 'border-t-2 border-slate-300 font-semibold' : style === 'balance' ? 'italic font-semibold text-slate-700' : '';
              return (
                <tr key={i} className={cls}>
                  {report.columns.map((c) => <td key={c.key} className={`px-3 py-1.5 ${numeric(c) ? 'num whitespace-nowrap text-right' : ''}`}>{value(c, r[c.key] ?? null)}</td>)}
                </tr>
              );
            })}
          </tbody>
          {report.totals && (
            <tfoot className="bg-slate-50 font-semibold">
              <tr>{report.columns.map((c, i) => <td key={c.key} className={`px-3 py-2 ${numeric(c) ? 'num whitespace-nowrap text-right' : ''}`}>{report.totals![c.key] !== undefined ? value(c, report.totals![c.key]) : i === 0 ? t('reports:total') : ''}</td>)}</tr>
            </tfoot>
          )}
        </table>
      </div>
      {report.notes.length > 0 && <footer className="space-y-0.5 border-t border-slate-100 px-4 py-2 text-xs text-slate-600">{report.notes.map((n) => <p key={n}>{t(n)}</p>)}</footer>}
    </section>
  );
}

function AgentFilter({ branchId, value, onChange }: { branchId: string | null; value: string; onChange: (v: string) => void }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const can = useAuth((s) => s.can);
  const agents = useQuery({ queryKey: ['agents', branchId ?? ''], queryFn: () => api.get<AgentRow[]>('/agents', { branchId }), enabled: can('agents.view') });
  if (!can('agents.view')) return null;
  return (
    <Field label={t('reports:filters.agent')} className="w-auto">
      <Select className="w-auto" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{t('reports:filters.allAgents')}</option>
        {agents.data?.map((a) => <option key={a.id} value={a.id}>{a.agentCode} · {fmt.local(a.user.fullName, a.user.fullNameGu)}</option>)}
      </Select>
    </Field>
  );
}

function ProductFilter({ kind, value, onChange }: { kind: 'savings' | 'rd' | 'fd' | 'loan'; value: string; onChange: (v: string) => void }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const savings = useSavingsSchemes();
  const rd = useRdSchemes();
  const fd = useFdSchemes();
  const loans = useLoanProducts();
  const list: { id: string; code: string; name: string; nameGu: string | null }[] =
    (kind === 'savings' ? savings.data : kind === 'rd' ? rd.data : kind === 'fd' ? fd.data : loans.data) ?? [];
  return (
    <Field label={t('reports:filters.product')} className="w-auto">
      <Select className="w-auto" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{t('reports:filters.allProducts')}</option>
        {list.map((s) => <option key={s.id} value={s.id}>{s.code} · {fmt.local(s.name, s.nameGu)}</option>)}
      </Select>
    </Field>
  );
}

function LedgerAccountFilter({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const accounts = useAccounts();
  return (
    <Field label={t('reports:filters.account')} required className="w-auto">
      <Select className="w-auto max-w-xs" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{t('reports:filters.chooseAccount')}</option>
        {accounts.data?.filter((a) => a.isPostable).map((a) => <option key={a.id} value={a.id}>{a.code} · {fmt.local(a.name, a.nameGu)}</option>)}
      </Select>
    </Field>
  );
}

/** Any admitted member (whatever the status), found by number or name. */
function MemberFilter({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const [search, setSearch] = useState('');
  const term = search.trim().length >= 2 ? search.trim() : '';
  const members = useQuery({
    queryKey: ['report-member-search', term],
    queryFn: () => api.get<Paged<MemberOption>>('/members', { q: term || undefined, pageSize: 50 }),
    enabled: !!term,
  });
  const [picked, setPicked] = useState<MemberOption | null>(null);
  useEffect(() => { if (!value) setPicked(null); }, [value]);
  const options = [...(picked ? [picked] : []), ...(members.data?.data ?? []).filter((m) => m.memberNo && m.id !== picked?.id)];
  return (
    <Field label={t('reports:filters.member')} className="w-auto" hint={t('reports:filters.memberHint')}>
      <div className="flex gap-2">
        <Input className="w-40" value={search} onChange={(e) => setSearch(e.target.value)} aria-label={t('reports:filters.memberHint')} />
        <Select className="w-auto" value={value} aria-label={t('reports:filters.member')}
          onChange={(e) => { onChange(e.target.value); setPicked(options.find((m) => m.id === e.target.value) ?? null); }}>
          <option value="">{t('reports:filters.anyMember')}</option>
          {options.map((m) => <option key={m.id} value={m.id}>{m.memberNo} · {fmt.local(m.fullName, m.fullNameGu)}</option>)}
        </Select>
      </div>
    </Field>
  );
}
