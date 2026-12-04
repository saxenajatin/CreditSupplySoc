import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useFmt } from '../../lib/hooks';
import { useUi } from '../../stores/ui';
import { Alert, Badge, Button, Card, PageHeader, Spinner, Tabs } from '../../components/ui';
import { BranchPicker, PeriodFields, usePeriod, useSignedMoney } from './booksShared';

type Tab = 'tb' | 'pl' | 'bs' | 'cf';
interface Named { code: string; name: string; nameGu: string | null }
interface GroupBlock extends Named { groupId: string; total: string; accounts: (Named & { accountId: string; amount: string })[] }

interface TrialBalance {
  rows: (Named & { accountId: string; groupName: string; groupNameGu: string | null; openingDr: string; openingCr: string; debit: string; credit: string; closingDr: string; closingCr: string })[];
  totals: Record<'openingDr' | 'openingCr' | 'debit' | 'credit' | 'closingDr' | 'closingCr', string>;
  balanced: boolean;
}
interface ProfitAndLoss { income: GroupBlock[]; expenditure: GroupBlock[]; totalIncome: string; totalExpenditure: string; surplus: string }
interface BalanceSheet {
  assets: GroupBlock[]; liabilities: GroupBlock[]; equity: GroupBlock[]; currentSurplus: string;
  totalAssets: string; totalLiabilities: string; totalEquity: string; totalLiabilitiesAndEquity: string; balanced: boolean;
}
interface CashFlow {
  openingCash: string; closingCash: string; netChange: string; reconciles: boolean;
  sections: { category: string; inflow: string; outflow: string; net: string; items: (Named & { groupId: string; inflow: string; outflow: string; net: string })[] }[];
}

export function StatementsPage() {
  const { t } = useTranslation();
  const [tab, setTab] = useState<Tab>('tb');
  const period = usePeriod();
  const topBranch = useUi((s) => s.branchId);
  const [branchId, setBranchId] = useState<string | null>(topBranch);
  return (
    <div>
      <PageHeader title={t('accounting:statements.title')} subtitle={t('accounting:statements.templateNote')}
        actions={<Button variant="secondary" onClick={() => window.print()}>{t('common:print')}</Button>} />
      <Tabs<Tab> value={tab} onChange={setTab} tabs={[
        { key: 'tb', label: t('accounting:statements.trialBalance') },
        { key: 'pl', label: t('accounting:statements.profitAndLoss') },
        { key: 'bs', label: t('accounting:statements.balanceSheet') },
        { key: 'cf', label: t('accounting:statements.cashFlow') },
      ]} />
      <div className="mb-4 flex flex-wrap items-end gap-3 no-print">
        <PeriodFields period={period} single={tab === 'bs'} />
        <BranchPicker value={branchId} onChange={setBranchId} />
      </div>
      {!period.ready ? <Alert>{t('accounting:books.choosePeriod')}</Alert>
        : tab === 'tb' ? <TrialBalanceView q={{ from: period.from, to: period.to, branchId }} />
          : tab === 'pl' ? <ProfitAndLossView q={{ from: period.from, to: period.to, branchId }} />
            : tab === 'bs' ? <BalanceSheetView q={{ asOf: period.to, branchId }} />
              : <CashFlowView q={{ from: period.from, to: period.to, branchId }} />}
    </div>
  );
}

function OkBadge({ ok, yes, no }: { ok: boolean; yes: string; no: string }) {
  return <Badge tone={ok ? 'green' : 'red'}>{ok ? yes : no}</Badge>;
}

const th = 'px-3 py-2 text-left text-xs font-semibold uppercase tracking-wide text-slate-600';
const num = 'num px-3 py-1.5 text-right whitespace-nowrap';

function TrialBalanceView({ q }: { q: Record<string, string | null> }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const r = useQuery({ queryKey: ['tb', q], queryFn: () => api.get<TrialBalance>('/accounting/statements/trial-balance', q) });
  if (r.isLoading || !r.data) return <Spinner />;
  const d = r.data;
  const m = (v: string) => (v === '0.00' ? '' : fmt.money(v));
  return (
    <Card actions={<OkBadge ok={d.balanced} yes={t('accounting:statements.balanced')} no={t('accounting:statements.notBalanced')} />} title={t('accounting:statements.trialBalance')}>
      <div className="overflow-x-auto">
        <table className="min-w-full divide-y divide-slate-200 text-sm">
          <thead className="bg-slate-50">
            <tr>
              <th className={th} rowSpan={2}>{t('accounting:account')}</th>
              <th className={`${th} text-center`} colSpan={2}>{t('accounting:books.opening')}</th>
              <th className={`${th} text-center`} colSpan={2}>{t('accounting:statements.transactions')}</th>
              <th className={`${th} text-center`} colSpan={2}>{t('accounting:books.closing')}</th>
            </tr>
            <tr>{[0, 1, 2].flatMap((i) => [<th key={`d${i}`} className={`${th} text-right`}>{t('accounting:debit')}</th>, <th key={`c${i}`} className={`${th} text-right`}>{t('accounting:credit')}</th>])}</tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {d.rows.length === 0 && <tr><td colSpan={7} className="px-3 py-6 text-center text-slate-500">{t('common:noData')}</td></tr>}
            {d.rows.map((x) => (
              <tr key={x.accountId}>
                <td className="px-3 py-1.5">{x.code} · {fmt.local(x.name, x.nameGu)}<div className="text-xs text-slate-500">{fmt.local(x.groupName, x.groupNameGu)}</div></td>
                <td className={num}>{m(x.openingDr)}</td><td className={num}>{m(x.openingCr)}</td>
                <td className={num}>{m(x.debit)}</td><td className={num}>{m(x.credit)}</td>
                <td className={num}>{m(x.closingDr)}</td><td className={num}>{m(x.closingCr)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot className="bg-slate-50 font-semibold">
            <tr>
              <td className="px-3 py-2">{t('accounting:total')}</td>
              {(['openingDr', 'openingCr', 'debit', 'credit', 'closingDr', 'closingCr'] as const).map((k) => <td key={k} className={num}>{fmt.money(d.totals[k])}</td>)}
            </tr>
          </tfoot>
        </table>
      </div>
    </Card>
  );
}

function GroupTable({ title, groups, extra, total }: { title: ReactNode; groups: GroupBlock[]; extra?: ReactNode; total: [ReactNode, string] }) {
  const fmt = useFmt();
  const signed = useSignedMoney();
  return (
    <Card title={title}>
      <table className="min-w-full text-sm">
        <tbody>
          {groups.map((g) => [
            <tr key={g.groupId} className="bg-slate-50 font-semibold"><td className="px-3 py-1.5">{fmt.local(g.name, g.nameGu)}</td><td className={num}>{signed(g.total)}</td></tr>,
            ...g.accounts.map((a) => <tr key={a.accountId}><td className="px-3 py-1 pl-6">{a.code} · {fmt.local(a.name, a.nameGu)}</td><td className={num}>{signed(a.amount)}</td></tr>),
          ])}
          {extra}
        </tbody>
        <tfoot><tr className="border-t-2 border-slate-300 font-bold"><td className="px-3 py-2">{total[0]}</td><td className={num}>{signed(total[1])}</td></tr></tfoot>
      </table>
    </Card>
  );
}

function ProfitAndLossView({ q }: { q: Record<string, string | null> }) {
  const { t } = useTranslation();
  const signed = useSignedMoney();
  const r = useQuery({ queryKey: ['pl', q], queryFn: () => api.get<ProfitAndLoss>('/accounting/statements/profit-and-loss', q) });
  if (r.isLoading || !r.data) return <Spinner />;
  const d = r.data;
  const deficit = d.surplus.startsWith('-');
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <GroupTable title={t('accounting:statements.expenditure')} groups={d.expenditure} total={[t('accounting:statements.totalExpenditure'), d.totalExpenditure]} />
        <GroupTable title={t('accounting:statements.income')} groups={d.income} total={[t('accounting:statements.totalIncome'), d.totalIncome]} />
      </div>
      <Alert tone={deficit ? 'warning' : 'success'}>
        <span className="font-semibold">{deficit ? t('accounting:statements.deficit') : t('accounting:statements.surplus')}: {signed(deficit ? d.surplus.slice(1) : d.surplus)}</span>
      </Alert>
    </div>
  );
}

function BalanceSheetView({ q }: { q: Record<string, string | null> }) {
  const { t } = useTranslation();
  const signed = useSignedMoney();
  const r = useQuery({ queryKey: ['bs', q], queryFn: () => api.get<BalanceSheet>('/accounting/statements/balance-sheet', q) });
  if (r.isLoading || !r.data) return <Spinner />;
  const d = r.data;
  return (
    <div className="space-y-3">
      <div className="flex justify-end"><OkBadge ok={d.balanced} yes={t('accounting:statements.balanced')} no={t('accounting:statements.notBalanced')} /></div>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="space-y-4">
          <GroupTable title={t('accounting:statements.ownedFunds')} groups={d.equity} total={[t('accounting:statements.totalOwnedFunds'), d.totalEquity]}
            extra={<tr className="font-semibold"><td className="px-3 py-1.5">{t('accounting:statements.currentSurplus')}</td><td className={num}>{signed(d.currentSurplus)}</td></tr>} />
          <GroupTable title={t('accounting:statements.liabilities')} groups={d.liabilities} total={[t('accounting:statements.totalLiabilities'), d.totalLiabilities]} />
          <Card><div className="flex justify-between font-bold"><span>{t('accounting:statements.totalLiabilitiesAndFunds')}</span><span className="num">{signed(d.totalLiabilitiesAndEquity)}</span></div></Card>
        </div>
        <GroupTable title={t('accounting:statements.assets')} groups={d.assets} total={[t('accounting:statements.totalAssets'), d.totalAssets]} />
      </div>
    </div>
  );
}

function CashFlowView({ q }: { q: Record<string, string | null> }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const signed = useSignedMoney();
  const r = useQuery({ queryKey: ['cf', q], queryFn: () => api.get<CashFlow>('/accounting/statements/cash-flow', q) });
  if (r.isLoading || !r.data) return <Spinner />;
  const d = r.data;
  return (
    <Card title={t('accounting:statements.cashFlow')} actions={<OkBadge ok={d.reconciles} yes={t('accounting:statements.reconciles')} no={t('accounting:statements.notReconciled')} />}>
      <p className="mb-3 text-sm text-slate-600">{t('accounting:statements.cashFlowNote')}</p>
      <table className="min-w-full text-sm">
        <thead><tr><th className={th}></th><th className={`${th} text-right`}>{t('accounting:statements.inflow')}</th><th className={`${th} text-right`}>{t('accounting:statements.outflow')}</th><th className={`${th} text-right`}>{t('accounting:statements.net')}</th></tr></thead>
        <tbody>
          <tr className="font-semibold"><td className="px-3 py-1.5">{t('accounting:statements.openingCash')}</td><td /><td /><td className={num}>{signed(d.openingCash)}</td></tr>
          {d.sections.map((s) => [
            <tr key={s.category} className="bg-slate-50 font-semibold"><td className="px-3 py-1.5">{t(`accounting:statements.categories.${s.category}`)}</td><td className={num}>{fmt.money(s.inflow)}</td><td className={num}>{fmt.money(s.outflow)}</td><td className={num}>{signed(s.net)}</td></tr>,
            ...s.items.map((i) => <tr key={i.groupId}><td className="px-3 py-1 pl-6">{fmt.local(i.name, i.nameGu)}</td><td className={num}>{fmt.money(i.inflow)}</td><td className={num}>{fmt.money(i.outflow)}</td><td className={num}>{signed(i.net)}</td></tr>),
          ])}
          <tr className="font-semibold"><td className="px-3 py-1.5">{t('accounting:statements.netChange')}</td><td /><td /><td className={num}>{signed(d.netChange)}</td></tr>
        </tbody>
        <tfoot><tr className="border-t-2 border-slate-300 font-bold"><td className="px-3 py-2">{t('accounting:statements.closingCash')}</td><td /><td /><td className={num}>{signed(d.closingCash)}</td></tr></tfoot>
      </table>
    </Card>
  );
}
