import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useFmt } from '../../lib/hooks';
import { useUi } from '../../stores/ui';
import { Alert, Card, DataTable, Input, PageHeader, Tabs } from '../../components/ui';

type Tab = 'clearing' | 'collections' | 'targets';
type Pair = { count: number; amount: string };

interface ClearingRow { agentId: string; agentCode: string; name: string; nameGu: string | null; cashHeld: string; inPendingSettlement: string; toSettle: string; shortageOutstanding: string; commissionPayable: string }
interface Clearing {
  rows: ClearingRow[];
  totals: Omit<ClearingRow, 'agentId' | 'agentCode' | 'name' | 'nameGu'>;
  mismatches: { clearing: { agentId: string; agentCode: string; unsettledCollections: string; ledgerClearing: string }[]; commission: { agentId: string; agentCode: string; summaryPayable: string; ledgerPayable: string }[] };
}
interface SummaryRow { agentId: string; agentCode: string; name: string; nameGu: string | null; cash: Pair; digital: Pair; pending: Pair; rejected: Pair }
interface Summary { from: string; to: string; rows: SummaryRow[]; totals: Record<'cash' | 'digital' | 'pending' | 'rejected', Pair> }
interface TargetRow {
  agentId: string; agentCode: string; name: string; nameGu: string | null; collectionTarget: string | null; collected: string; collections: number;
  accountTarget: number | null; accountsCollected: number; achievementPercent: string | null;
}

export function AgentReportsPage() {
  const { t } = useTranslation();
  const [tab, setTab] = useState<Tab>('clearing');
  return (
    <div className="space-y-5">
      <PageHeader title={t('agents:reportsTitle')} subtitle={t('agents:reportsSubtitle')} />
      <Tabs value={tab} onChange={setTab} tabs={[
        { key: 'clearing', label: t('agents:clearingReport') },
        { key: 'collections', label: t('agents:collectionSummary') },
        { key: 'targets', label: t('agents:targetReport') },
      ]} />
      {tab === 'clearing' && <ClearingReport />}
      {tab === 'collections' && <CollectionSummary />}
      {tab === 'targets' && <TargetReport />}
    </div>
  );
}

const agentLink = (r: { agentId: string; agentCode: string }) => <Link className="font-mono text-brand-700 hover:underline" to={`/agents/${r.agentId}`}>{r.agentCode}</Link>;

function ClearingReport() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const branchId = useUi((s) => s.branchId);
  const q = useQuery({ queryKey: ['agent-report-clearing', branchId ?? ''], queryFn: () => api.get<Clearing>('/agents/reports/clearing', { branchId }) });
  const d = q.data;
  const mismatchCount = d ? d.mismatches.clearing.length + d.mismatches.commission.length : 0;
  return (
    <div className="space-y-3">
      {d && (mismatchCount === 0
        ? <Alert tone="success">{t('agents:reconciled')}</Alert>
        : (
          <Alert tone="error">
            <div className="font-semibold">{t('agents:mismatchFound', { count: mismatchCount })}</div>
            <ul className="mt-1 list-disc pl-5">
              {d.mismatches.clearing.map((m) => <li key={`c-${m.agentId}`}>{t('agents:clearingMismatch', { agent: m.agentCode, summary: fmt.money(m.unsettledCollections), ledger: fmt.money(m.ledgerClearing) })}</li>)}
              {d.mismatches.commission.map((m) => <li key={`p-${m.agentId}`}>{t('agents:commissionMismatch', { agent: m.agentCode, summary: fmt.money(m.summaryPayable), ledger: fmt.money(m.ledgerPayable) })}</li>)}
            </ul>
          </Alert>
        ))}
      <DataTable<ClearingRow>
        rows={d ? [...d.rows, { agentId: '', agentCode: '', name: t('accounting:total'), nameGu: null, ...d.totals }] : undefined}
        loading={q.isLoading} rowKey={(r) => r.agentId || 'total'} empty={t('agents:noAgents')}
        columns={[
          { key: 'c', header: t('agents:agentCode'), render: (r) => (r.agentId ? agentLink(r) : '') },
          { key: 'n', header: t('common:name'), render: (r) => (r.agentId ? fmt.local(r.name, r.nameGu) : <strong>{r.name}</strong>) },
          { key: 'h', header: t('agents:cashHeld'), align: 'right', render: (r) => fmt.money(r.cashHeld) },
          { key: 'p', header: t('agents:inPendingSettlement'), align: 'right', render: (r) => fmt.money(r.inPendingSettlement) },
          { key: 's', header: t('agents:toSettle'), align: 'right', render: (r) => fmt.money(r.toSettle) },
          { key: 'sh', header: t('agents:shortageOutstanding'), align: 'right', render: (r) => fmt.money(r.shortageOutstanding) },
          { key: 'cp', header: t('agents:commissionPayable'), align: 'right', render: (r) => fmt.money(r.commissionPayable) },
        ]}
      />
      <p className="text-xs text-slate-500">{t('agents:clearingNote')}</p>
    </div>
  );
}

function CollectionSummary() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const branchId = useUi((s) => s.branchId);
  const today = new Date().toISOString().slice(0, 10);
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const q = useQuery({ queryKey: ['agent-report-collections', branchId ?? '', from, to], queryFn: () => api.get<Summary>('/agents/reports/collections', { from, to, branchId }) });
  const cell = (p: Pair) => <div>{fmt.money(p.amount)}<div className="text-xs text-slate-500">{fmt.num(p.count)}</div></div>;
  const d = q.data;
  return (
    <Card actions={<div className="flex gap-2">
      <Input type="date" className="w-40" aria-label={t('common:from')} value={from} onChange={(e) => setFrom(e.target.value)} />
      <Input type="date" className="w-40" aria-label={t('common:to')} value={to} onChange={(e) => setTo(e.target.value)} />
    </div>} title={t('agents:collectionSummary')}>
      <DataTable<SummaryRow>
        rows={d ? (d.rows.length ? [...d.rows, { agentId: '', agentCode: '', name: t('accounting:total'), nameGu: null, ...d.totals }] : []) : undefined}
        loading={q.isLoading} rowKey={(r) => r.agentId || 'total'} empty={t('agents:noCollections')}
        columns={[
          { key: 'c', header: t('agents:agentCode'), render: (r) => (r.agentId ? agentLink(r) : '') },
          { key: 'n', header: t('common:name'), render: (r) => (r.agentId ? fmt.local(r.name, r.nameGu) : <strong>{r.name}</strong>) },
          { key: 'cash', header: t('agents:cashPosted'), align: 'right', render: (r) => cell(r.cash) },
          { key: 'dig', header: t('agents:digitalPosted'), align: 'right', render: (r) => cell(r.digital) },
          { key: 'pen', header: t('agents:collectionStatuses.PENDING_VERIFICATION'), align: 'right', render: (r) => cell(r.pending) },
          { key: 'rej', header: t('agents:collectionStatuses.REJECTED'), align: 'right', render: (r) => cell(r.rejected) },
        ]}
      />
    </Card>
  );
}

function TargetReport() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const branchId = useUi((s) => s.branchId);
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7));
  const q = useQuery({ queryKey: ['agent-report-targets', branchId ?? '', month], queryFn: () => api.get<{ rows: TargetRow[] }>('/agents/reports/targets', { month, branchId }) });
  return (
    <Card title={t('agents:targetReport')} actions={<Input type="month" className="w-44" aria-label={t('agents:month')} value={month} onChange={(e) => setMonth(e.target.value)} />}>
      <DataTable<TargetRow>
        rows={q.data?.rows} loading={q.isLoading} rowKey={(r) => r.agentId} empty={t('agents:noAgents')}
        columns={[
          { key: 'c', header: t('agents:agentCode'), render: agentLink },
          { key: 'n', header: t('common:name'), render: (r) => fmt.local(r.name, r.nameGu) },
          { key: 'tg', header: t('agents:collectionTarget'), align: 'right', render: (r) => (r.collectionTarget ? fmt.money(r.collectionTarget) : '—') },
          { key: 'col', header: t('agents:collected'), align: 'right', render: (r) => <div>{fmt.money(r.collected)}<div className="text-xs text-slate-500">{t('agents:nCollections', { count: r.collections })}</div></div> },
          { key: 'pct', header: t('agents:achievement'), align: 'right', render: (r) => (r.achievementPercent ? `${fmt.num(r.achievementPercent, 2)}%` : '—') },
          { key: 'at', header: t('agents:accountTarget'), align: 'right', render: (r) => (r.accountTarget ? fmt.num(r.accountTarget) : '—') },
          { key: 'ac', header: t('agents:accountsCollected'), align: 'right', render: (r) => fmt.num(r.accountsCollected) },
        ]}
      />
    </Card>
  );
}
