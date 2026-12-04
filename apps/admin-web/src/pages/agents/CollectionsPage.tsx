import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useFmt, type Paged } from '../../lib/hooks';
import { useAuth } from '../../stores/auth';
import { useUi } from '../../stores/ui';
import { Button, DataTable, Input, Modal, PageHeader, Select } from '../../components/ui';
import { ACCOUNT_TYPES, AccountCell, CollectionForm, ReceiptButton, VerifyForm, statusBadge, useAgents, type CollectionRow } from './shared';

interface CollectionPage extends Paged<CollectionRow> { totals?: { amount: string; lateFee: string } }

export function CollectionsPage() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const can = useAuth((s) => s.can);
  const branchId = useUi((s) => s.branchId);
  const agents = useAgents(branchId);
  const [filters, setFilters] = useState({ agentId: '', status: '', paymentMode: '', accountType: '', from: '', to: '', q: '' });
  const [page, setPage] = useState(1);
  const [recording, setRecording] = useState(false);
  const [verifying, setVerifying] = useState<CollectionRow | null>(null);
  const set = (k: keyof typeof filters) => (e: { target: { value: string } }) => { setFilters({ ...filters, [k]: e.target.value }); setPage(1); };
  const rows = useQuery({
    queryKey: ['agent-collections', 'all', branchId ?? '', filters, page],
    queryFn: () => api.get<CollectionPage>('/agents/collections', { ...filters, branchId, page, pageSize: 50 }),
  });
  const canVerify = can('agents.collections.verify');
  return (
    <div>
      <PageHeader title={t('agents:collectionsTitle')} subtitle={t('agents:collectionsSubtitle')}
        actions={can('agents.collect') && <Button onClick={() => setRecording(true)}>{t('agents:recordCollection')}</Button>} />
      <div className="mb-3 grid grid-cols-2 gap-2 md:grid-cols-4 lg:grid-cols-7">
        <Input className="col-span-2" placeholder={t('agents:searchCollections')} aria-label={t('agents:searchCollections')} value={filters.q} onChange={set('q')} />
        <Select aria-label={t('agents:agent')} value={filters.agentId} onChange={set('agentId')}>
          <option value="">{t('agents:allAgents')}</option>
          {agents.data?.map((a) => <option key={a.id} value={a.id}>{a.agentCode} · {fmt.local(a.user.fullName, a.user.fullNameGu)}</option>)}
        </Select>
        <Select aria-label={t('common:status')} value={filters.status} onChange={set('status')}>
          <option value="">{t('common:all')}</option>
          {['PENDING_VERIFICATION', 'POSTED', 'REJECTED'].map((s) => <option key={s} value={s}>{t(`agents:collectionStatuses.${s}`)}</option>)}
        </Select>
        <Select aria-label={t('terms:paymentMode')} value={filters.paymentMode} onChange={set('paymentMode')}>
          <option value="">{t('agents:allModes')}</option>
          {['CASH', 'UPI', 'BANK_TRANSFER'].map((m) => <option key={m} value={m}>{t(`common:paymentModes.${m}`)}</option>)}
        </Select>
        <Input type="date" aria-label={t('common:from')} value={filters.from} onChange={set('from')} />
        <Input type="date" aria-label={t('common:to')} value={filters.to} onChange={set('to')} />
        <Select aria-label={t('agents:accountType')} value={filters.accountType} onChange={set('accountType')}>
          <option value="">{t('agents:allAccountTypes')}</option>
          {ACCOUNT_TYPES.map((k) => <option key={k} value={k}>{t(`agents:accountTypes.${k}`)}</option>)}
        </Select>
      </div>
      {rows.data?.totals && (
        <p className="mb-2 text-sm text-slate-600">{t('agents:collectionTotals', { count: rows.data.total, amount: fmt.money(rows.data.totals.amount), lateFee: fmt.money(rows.data.totals.lateFee) })}</p>
      )}
      <DataTable<CollectionRow>
        rows={rows.data?.data} loading={rows.isLoading} rowKey={(r) => r.id} page={page} pageSize={50} total={rows.data?.total} onPage={setPage}
        empty={t('agents:noCollections')}
        columns={[
          { key: 'd', header: t('agents:valueDate'), render: (r) => fmt.date(r.valueDate) },
          { key: 'r', header: t('terms:receiptNumber'), render: (r) => <span className="font-mono">{r.receiptNo ?? '—'}</span> },
          { key: 'ag', header: t('agents:agent'), render: (r) => (r.agent ? <Link className="text-brand-700 hover:underline" to={`/agents/${r.agentId}`}>{r.agent.agentCode}</Link> : '—') },
          { key: 'a', header: t('agents:account'), render: (r) => <AccountCell type={r.accountType} account={r.account} /> },
          { key: 'm', header: t('terms:paymentMode'), render: (r) => <div>{t(`common:paymentModes.${r.paymentMode}`)}{r.paymentRef && r.paymentMode !== 'CASH' ? <div className="font-mono text-xs text-slate-500">{r.paymentRef}</div> : null}</div> },
          { key: 'amt', header: t('terms:amount'), align: 'right', render: (r) => <div>{fmt.money(r.amount)}{r.lateFee !== '0' ? <div className="text-xs text-slate-500">+{fmt.money(r.lateFee)}</div> : null}</div> },
          { key: 's', header: t('common:status'), render: (r) => <div>{statusBadge(t, 'collection', r.status)}{r.rejectionReason ? <div className="text-xs text-red-700">{r.rejectionReason}</div> : null}</div> },
          {
            key: 'x', header: '', render: (r) => r.status === 'POSTED' ? <ReceiptButton collectionId={r.id} />
              : r.status === 'PENDING_VERIFICATION' && canVerify ? <Button variant="secondary" onClick={() => setVerifying(r)}>{t('agents:verify')}</Button> : null,
          },
        ]}
      />
      <Modal open={recording} wide title={t('agents:recordCollection')} onClose={() => setRecording(false)}>
        {recording && <CollectionForm onDone={() => setRecording(false)} />}
      </Modal>
      <Modal open={!!verifying} wide title={t('agents:verifyCollection')} onClose={() => setVerifying(null)}>
        {verifying && <VerifyForm collection={verifying} onDone={() => setVerifying(null)} />}
      </Modal>
    </div>
  );
}
