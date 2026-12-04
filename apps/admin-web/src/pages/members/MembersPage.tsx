import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useFmt, type Paged } from '../../lib/hooks';
import { useAuth } from '../../stores/auth';
import { useUi } from '../../stores/ui';
import { AuthImage, Badge, Button, DataTable, Input, PageHeader, Select, statusTone } from '../../components/ui';
import type { MemberListRow } from './shared';

const STATUSES = ['PENDING_APPROVAL', 'ACTIVE', 'SUSPENDED', 'CLOSED', 'REJECTED', 'DECEASED'];

export function MembersPage() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const navigate = useNavigate();
  const can = useAuth((s) => s.can);
  const branchId = useUi((s) => s.branchId);
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const status = params.get('status') ?? '';
  const [page, setPage] = useState(1);
  const set = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    setParams(next, { replace: true });
    setPage(1);
  };
  const rows = useQuery({
    queryKey: ['members', page, q, status, branchId],
    queryFn: () => api.get<Paged<MemberListRow>>('/members', { page, pageSize: 25, q, status, branchId }),
  });
  return (
    <div>
      <PageHeader title={t('members:register')} actions={can('members.create') && <Button onClick={() => navigate('/members/new')}>{t('members:newMember')}</Button>} />
      <div className="mb-3 flex flex-wrap gap-2">
        <Input className="max-w-sm" placeholder={t('nav:globalSearch')} value={q} onChange={(e) => set('q', e.target.value)} />
        <Select className="w-auto" value={status} onChange={(e) => set('status', e.target.value)}>
          <option value="">{t('common:all')}</option>
          {STATUSES.map((s) => <option key={s} value={s}>{t(`members:statuses.${s}`)}</option>)}
        </Select>
      </div>
      <DataTable<MemberListRow>
        rows={rows.data?.data} loading={rows.isLoading} rowKey={(m) => m.id} page={page} pageSize={25} total={rows.data?.total} onPage={setPage}
        onRowClick={(m) => navigate(`/members/${m.id}`)}
        columns={[
          { key: 'p', header: '', render: (m) => <AuthImage fileId={m.photoFileId} alt="" className="h-9 w-9 rounded-full object-cover" /> },
          { key: 'no', header: t('members:memberNo'), render: (m) => <span className="font-mono">{m.memberNo ?? <span className="text-slate-500">{m.applicationNo}</span>}</span> },
          { key: 'n', header: t('members:fullName'), render: (m) => <div>{m.fullName}{m.fullNameGu && <div className="text-xs text-slate-500" lang="gu">{m.fullNameGu}</div>}</div> },
          { key: 'm', header: t('common:mobile'), render: (m) => m.mobile },
          { key: 'b', header: t('nav:branch'), render: (m) => m.branch.code },
          { key: 'd', header: t('members:admissionDate'), render: (m) => fmt.date(m.admissionDate ?? m.applicationDate) },
          { key: 's', header: t('common:status'), render: (m) => <Badge tone={statusTone(m.status)}>{t(`members:statuses.${m.status}`)}</Badge> },
        ]}
      />
    </div>
  );
}
