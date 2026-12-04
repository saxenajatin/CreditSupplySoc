import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useFmt, type Paged } from '../../lib/hooks';
import { useUi } from '../../stores/ui';
import { Button, Card, DataTable, DescList, Input, PageHeader, Select, Spinner } from '../../components/ui';
import { SettlementsTable } from './AgentDetailPage';
import { AccountCell, statusBadge, useAgents, type CollectionRow, type SettlementRow } from './shared';

export function SettlementsPage() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const navigate = useNavigate();
  const branchId = useUi((s) => s.branchId);
  const agents = useAgents(branchId);
  const [filters, setFilters] = useState({ agentId: '', status: '', from: '', to: '' });
  const [page, setPage] = useState(1);
  const set = (k: keyof typeof filters) => (e: { target: { value: string } }) => { setFilters({ ...filters, [k]: e.target.value }); setPage(1); };
  const rows = useQuery({
    queryKey: ['agent-settlements', 'all', branchId ?? '', filters, page],
    queryFn: () => api.get<Paged<SettlementRow>>('/agents/settlements', { ...filters, branchId, page, pageSize: 50 }),
  });
  return (
    <div>
      <PageHeader title={t('agents:settlementsTitle')} subtitle={t('agents:settlementsSubtitle')} />
      <div className="mb-3 flex flex-wrap gap-2">
        <Select className="w-auto" aria-label={t('agents:agent')} value={filters.agentId} onChange={set('agentId')}>
          <option value="">{t('agents:allAgents')}</option>
          {agents.data?.map((a) => <option key={a.id} value={a.id}>{a.agentCode} · {fmt.local(a.user.fullName, a.user.fullNameGu)}</option>)}
        </Select>
        <Select className="w-auto" aria-label={t('common:status')} value={filters.status} onChange={set('status')}>
          <option value="">{t('common:all')}</option>
          {['PENDING_APPROVAL', 'SETTLED', 'REJECTED'].map((s) => <option key={s} value={s}>{t(`agents:settlementStatuses.${s}`)}</option>)}
        </Select>
        <Input type="date" className="w-auto" aria-label={t('common:from')} value={filters.from} onChange={set('from')} />
        <Input type="date" className="w-auto" aria-label={t('common:to')} value={filters.to} onChange={set('to')} />
      </div>
      <p className="mb-2 text-sm text-slate-600">{t('agents:settlementsHowTo')}</p>
      <SettlementsTable rows={rows.data?.data} loading={rows.isLoading} onOpen={(s) => navigate(`/agents/settlements/${s.id}`)} />
      {rows.data && rows.data.total > 50 && (
        <div className="mt-3 flex justify-end gap-2">
          <Button variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>{t('common:previous')}</Button>
          <Button variant="secondary" disabled={page * 50 >= rows.data.total} onClick={() => setPage(page + 1)}>{t('common:next')}</Button>
        </div>
      )}
    </div>
  );
}

interface SettlementDetail extends Omit<SettlementRow, 'agent'> {
  agent: SettlementRow['agent'] & { userId: string; branchId: string };
  collections: CollectionRow[];
}

export function SettlementDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { t } = useTranslation();
  const fmt = useFmt();
  const q = useQuery({ queryKey: ['agent-settlement', id], queryFn: () => api.get<SettlementDetail>(`/agents/settlements/${id}`) });
  if (q.isLoading || !q.data) return <Spinner />;
  const s = q.data;
  return (
    <div className="space-y-5">
      <PageHeader title={<span className="font-mono">{s.settlementNo}</span>} subtitle={statusBadge(t, 'settlement', s.status)}
        actions={<>
          {s.voucherId && <Link to={`/accounting/vouchers/${s.voucherId}`}><Button variant="secondary">{t('agents:voucher')}</Button></Link>}
          {s.approvalId && <Link to={`/approvals/${s.approvalId}`}><Button variant="secondary">{t('agents:approval')}</Button></Link>}
        </>} />
      <Card>
        <DescList items={[
          [t('agents:agent'), <Link className="text-brand-700 hover:underline" to={`/agents/${s.agent.id}`}>{s.agent.agentCode} · {fmt.local(s.agent.user.fullName, s.agent.user.fullNameGu)}</Link>],
          [t('agents:settlementDate'), fmt.date(s.settlementDate)],
          [t('agents:expected'), fmt.money(s.expectedAmount)],
          [t('agents:received'), fmt.money(s.receivedAmount)],
          [t('agents:shortage'), s.shortage !== '0' ? <span className="text-red-700">{fmt.money(s.shortage)}</span> : '—'],
          [t('agents:excess'), s.excess !== '0' ? <span className="text-amber-700">{fmt.money(s.excess)}</span> : '—'],
          [t('agents:collectionCount'), fmt.num(s.collectionCount)],
          [t('common:remarks'), s.remarks],
        ]} />
      </Card>
      {s.status === 'REJECTED' && <p className="text-sm text-slate-600">{t('agents:settlementRejectedNote')}</p>}
      <Card title={t('agents:settledCollections')}>
        <DataTable<CollectionRow>
          rows={s.collections} rowKey={(r) => r.id} empty={t('agents:noCollections')}
          columns={[
            { key: 'd', header: t('agents:valueDate'), render: (r) => fmt.date(r.valueDate) },
            { key: 'r', header: t('terms:receiptNumber'), render: (r) => <span className="font-mono">{r.receiptNo}</span> },
            { key: 'a', header: t('agents:account'), render: (r) => <AccountCell type={r.accountType} account={r.account} /> },
            { key: 'amt', header: t('terms:amount'), align: 'right', render: (r) => fmt.money(r.amount) },
            { key: 'lf', header: t('agents:lateFee'), align: 'right', render: (r) => (r.lateFee !== '0' ? fmt.money(r.lateFee) : '—') },
          ]}
        />
      </Card>
    </div>
  );
}
