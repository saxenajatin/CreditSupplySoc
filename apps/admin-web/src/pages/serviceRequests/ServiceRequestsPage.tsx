import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { SERVICE_REQUEST_STATUSES, SERVICE_REQUEST_TYPES } from '@cssl/shared-validation';
import { api } from '../../lib/api';
import { useFmt, type Paged } from '../../lib/hooks';
import { useUi } from '../../stores/ui';
import { Badge, DataTable, Input, PageHeader, Select } from '../../components/ui';

export interface ServiceRequestRow {
  id: string; requestNo: string; requestType: string; accountType: string | null; accountId: string | null; accountNo: string | null;
  fromDate: string | null; toDate: string | null; subject: string; description: string; status: string; resolution: string | null;
  createdAt: string; updatedAt: string; closedAt: string | null;
  member?: { id: string; memberNo: string; fullName: string; fullNameGu: string | null; mobile?: string | null };
  branch?: { code: string; name: string; nameGu: string | null };
  _count?: { messages: number };
}

export const requestTone = (s: string) =>
  s === 'OPEN' ? 'amber' as const : s === 'IN_PROGRESS' ? 'blue' as const : s === 'RESOLVED' ? 'green' as const : s === 'REJECTED' ? 'red' as const : 'slate' as const;

/** Staff inbox for the requests and complaints members raise from the customer app. */
export function ServiceRequestsPage() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const navigate = useNavigate();
  const branchId = useUi((s) => s.branchId);
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const status = params.get('status') ?? '';
  const requestType = params.get('type') ?? '';
  const [page, setPage] = useState(1);
  const set = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    setParams(next, { replace: true });
    setPage(1);
  };
  const rows = useQuery({
    queryKey: ['service-requests', page, q, status, requestType, branchId],
    queryFn: () => api.get<Paged<ServiceRequestRow>>('/service-requests', { page, pageSize: 25, q, status, requestType, branchId }),
  });
  return (
    <div>
      <PageHeader title={t('serviceRequests:title')} subtitle={t('serviceRequests:subtitle')} />
      <div className="mb-3 flex flex-wrap gap-2">
        <Input className="max-w-sm" placeholder={t('serviceRequests:search')} value={q} onChange={(e) => set('q', e.target.value)} />
        <Select className="w-auto" value={status} onChange={(e) => set('status', e.target.value)}>
          <option value="">{t('serviceRequests:allStatuses')}</option>
          {SERVICE_REQUEST_STATUSES.map((s) => <option key={s} value={s}>{t(`serviceRequests:statuses.${s}`)}</option>)}
        </Select>
        <Select className="w-auto" value={requestType} onChange={(e) => set('type', e.target.value)}>
          <option value="">{t('serviceRequests:allTypes')}</option>
          {SERVICE_REQUEST_TYPES.map((s) => <option key={s} value={s}>{t(`serviceRequests:types.${s}`)}</option>)}
        </Select>
      </div>
      <DataTable<ServiceRequestRow>
        rows={rows.data?.data} loading={rows.isLoading} rowKey={(r) => r.id} page={page} pageSize={25} total={rows.data?.total} onPage={setPage}
        onRowClick={(r) => navigate(`/service-requests/${r.id}`)}
        columns={[
          { key: 'no', header: t('serviceRequests:requestNo'), render: (r) => <span className="font-mono text-xs">{r.requestNo}</span> },
          { key: 'm', header: t('serviceRequests:member'), render: (r) => <div>{fmt.local(r.member?.fullName, r.member?.fullNameGu)}<div className="text-xs text-slate-500">{r.member?.memberNo}</div></div> },
          { key: 't', header: t('serviceRequests:type'), render: (r) => <div>{t(`serviceRequests:types.${r.requestType}`)}{r.accountNo && <div className="text-xs text-slate-500">{r.accountNo}</div>}</div> },
          { key: 's', header: t('serviceRequests:subject'), render: (r) => <div className="max-w-xs truncate">{r.subject}</div> },
          { key: 'b', header: t('serviceRequests:branch'), render: (r) => r.branch?.code ?? '—' },
          { key: 'c', header: t('serviceRequests:raisedOn'), render: (r) => fmt.dateTime(r.createdAt) },
          { key: 'n', header: t('serviceRequests:messages'), align: 'right', render: (r) => fmt.num(r._count?.messages ?? 0) },
          { key: 'st', header: t('serviceRequests:status'), render: (r) => <Badge tone={requestTone(r.status)}>{t(`serviceRequests:statuses.${r.status}`)}</Badge> },
        ]}
      />
    </div>
  );
}
