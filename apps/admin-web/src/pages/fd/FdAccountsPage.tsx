import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { FD_ACCOUNT_STATUSES, FD_INTEREST_TYPES } from '@cssl/shared-validation';
import { api } from '../../lib/api';
import { useFmt, type Paged } from '../../lib/hooks';
import { useAuth } from '../../stores/auth';
import { useUi } from '../../stores/ui';
import { Button, DataTable, Input, Modal, PageHeader, Select } from '../../components/ui';
import { FdStatusBadge, OpenFdForm, useFdSchemes, useInterestLabel, type FdAccountRow } from './shared';

export function FdAccountsPage() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const navigate = useNavigate();
  const can = useAuth((s) => s.can);
  const branchId = useUi((s) => s.branchId);
  const schemes = useFdSchemes();
  const interestLabel = useInterestLabel();
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const status = params.get('status') ?? '';
  const schemeId = params.get('schemeId') ?? '';
  const interestType = params.get('interestType') ?? '';
  const [page, setPage] = useState(1);
  const [opening, setOpening] = useState(false);
  const set = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    setParams(next, { replace: true });
    setPage(1);
  };
  const rows = useQuery({
    queryKey: ['fd-accounts', page, q, status, schemeId, interestType, branchId],
    queryFn: () => api.get<Paged<FdAccountRow>>('/fd/accounts', { page, pageSize: 25, q, status, schemeId, interestType, branchId }),
  });
  return (
    <div>
      <PageHeader title={t('fd:accountsTitle')} actions={can('fd.open') && <Button onClick={() => setOpening(true)}>{t('fd:openAccount')}</Button>} />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Input className="max-w-sm" placeholder={t('fd:searchPlaceholder')} aria-label={t('fd:searchPlaceholder')} value={q} onChange={(e) => set('q', e.target.value)} />
        <Select className="w-auto" aria-label={t('common:status')} value={status} onChange={(e) => set('status', e.target.value)}>
          <option value="">{t('common:all')}</option>
          {FD_ACCOUNT_STATUSES.map((s) => <option key={s} value={s}>{t(`fd:statuses.${s}`)}</option>)}
        </Select>
        <Select className="w-auto" aria-label={t('fd:scheme')} value={schemeId} onChange={(e) => set('schemeId', e.target.value)}>
          <option value="">{t('fd:allSchemes')}</option>
          {schemes.data?.map((s) => <option key={s.id} value={s.id}>{s.code}</option>)}
        </Select>
        <Select className="w-auto" aria-label={t('fd:interestType')} value={interestType} onChange={(e) => set('interestType', e.target.value)}>
          <option value="">{t('fd:allInterestTypes')}</option>
          {FD_INTEREST_TYPES.map((s) => <option key={s} value={s}>{t(`fd:interestTypes.${s}`)}</option>)}
        </Select>
      </div>
      <DataTable<FdAccountRow>
        rows={rows.data?.data} loading={rows.isLoading} rowKey={(a) => a.id} page={page} pageSize={25} total={rows.data?.total} onPage={setPage}
        empty={t('fd:noAccounts')} onRowClick={(a) => navigate(`/fd/accounts/${a.id}`)}
        columns={[
          { key: 'no', header: t('fd:accountNo'), render: (a) => <span className="font-mono">{a.accountNo ?? '—'}</span> },
          { key: 'm', header: t('terms:member'), render: (a) => <div>{fmt.local(a.member.fullName, a.member.fullNameGu)}<div className="font-mono text-xs text-slate-500">{a.member.memberNo}</div></div> },
          { key: 's', header: t('fd:scheme'), render: (a) => <div>{a.scheme.code}<div className="text-xs text-slate-500">{interestLabel(a.interestType, a.payoutFrequency)}</div></div> },
          { key: 'p', header: t('fd:principal'), align: 'right', render: (a) => fmt.money(a.principal) },
          { key: 'r', header: t('terms:interestRate'), align: 'right', render: (a) => `${fmt.num(a.interestRate, 2)}%` },
          { key: 'd', header: t('fd:maturityDate'), render: (a) => fmt.date(a.maturityDate) },
          { key: 'ma', header: t('fd:maturityAmount'), align: 'right', render: (a) => fmt.money(a.maturityAmount) },
          { key: 'st', header: t('common:status'), render: (a) => <FdStatusBadge status={a.status} /> },
        ]}
      />
      <Modal open={opening} wide title={t('fd:openAccount')} onClose={() => setOpening(false)}>
        {opening && <OpenFdForm onDone={(id) => { setOpening(false); if (id) navigate(`/fd/accounts/${id}`); }} />}
      </Modal>
    </div>
  );
}
