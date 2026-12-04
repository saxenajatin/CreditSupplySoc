import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useFmt, type Paged } from '../../lib/hooks';
import { useUi } from '../../stores/ui';
import { Badge, DataTable, PageHeader, statusTone, Tabs } from '../../components/ui';

export interface ApprovalRow {
  id: string; actionCode: string; entityType: string; entityId: string | null; branchId: string | null; amount: string | null;
  status: string; requiredLevels: number; approvedLevels: number; makerId: string; createdAt: string; decidedAt: string | null;
  summary: Record<string, unknown>; maker?: { fullName: string; username: string } | null; canDecide?: boolean;
}

export function ApprovalsPage() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const navigate = useNavigate();
  const branchId = useUi((s) => s.branchId);
  const [tab, setTab] = useState<'inbox' | 'mine' | 'history'>('inbox');
  const [page, setPage] = useState(1);
  const query = tab === 'inbox' ? { status: 'PENDING' } : tab === 'mine' ? { mine: true } : { status: 'APPROVED' };
  const rows = useQuery({
    queryKey: ['approvals', tab, page, branchId],
    queryFn: () => api.get<Paged<ApprovalRow>>('/approvals', { ...query, page, pageSize: 25, branchId }),
  });
  return (
    <div>
      <PageHeader title={t('approvals:title')} />
      <Tabs value={tab} onChange={(k) => { setTab(k); setPage(1); }} tabs={[
        { key: 'inbox', label: t('approvals:inbox') },
        { key: 'mine', label: t('approvals:myRequests') },
        { key: 'history', label: t('approvals:history') },
      ]} />
      <DataTable<ApprovalRow>
        rows={rows.data?.data} loading={rows.isLoading} rowKey={(r) => r.id} page={page} pageSize={25} total={rows.data?.total} onPage={setPage}
        onRowClick={(r) => navigate(`/approvals/${r.id}`)}
        columns={[
          { key: 'a', header: t('approvals:action'), render: (r) => <div className="font-medium">{t(`approvals:actionCodes.${r.actionCode}`)}<div className="text-xs text-slate-500">{String(r.summary.name ?? r.summary.voucherNo ?? '')} {String(r.summary.accountNo ?? '')} {String(r.summary.memberNo ?? r.summary.applicationNo ?? '')}</div></div> },
          { key: 'm', header: t('approvals:maker'), render: (r) => r.maker?.fullName ?? '—' },
          { key: 'd', header: t('approvals:requestedAt'), render: (r) => fmt.dateTime(r.createdAt) },
          { key: 'amt', header: t('approvals:amount'), align: 'right', render: (r) => (r.amount ? fmt.money(r.amount) : '—') },
          { key: 'l', header: '', render: (r) => t('approvals:level', { current: r.approvedLevels, required: r.requiredLevels }) },
          { key: 's', header: t('common:status'), render: (r) => <Badge tone={statusTone(r.status)}>{t(`approvals:statuses.${r.status}`)}</Badge> },
        ]}
      />
    </div>
  );
}
