import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { SAVINGS_ACCOUNT_STATUSES } from '@cssl/shared-validation';
import { api } from '../../lib/api';
import { useFmt, type Paged } from '../../lib/hooks';
import { useAuth } from '../../stores/auth';
import { useUi } from '../../stores/ui';
import { Button, DataTable, Input, Modal, PageHeader, Select } from '../../components/ui';
import { OpenAccountForm, SavingsStatusBadge, useSavingsSchemes, type SavingsAccountRow } from './shared';

export function SavingsAccountsPage() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const navigate = useNavigate();
  const can = useAuth((s) => s.can);
  const branchId = useUi((s) => s.branchId);
  const schemes = useSavingsSchemes();
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const status = params.get('status') ?? '';
  const schemeId = params.get('schemeId') ?? '';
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
    queryKey: ['savings-accounts', page, q, status, schemeId, branchId],
    queryFn: () => api.get<Paged<SavingsAccountRow>>('/savings/accounts', { page, pageSize: 25, q, status, schemeId, branchId }),
  });
  return (
    <div>
      <PageHeader title={t('savings:accountsTitle')} actions={can('savings.open') && <Button onClick={() => setOpening(true)}>{t('savings:openAccount')}</Button>} />
      <div className="mb-3 flex flex-wrap gap-2">
        <Input className="max-w-sm" placeholder={t('savings:searchPlaceholder')} aria-label={t('savings:searchPlaceholder')} value={q} onChange={(e) => set('q', e.target.value)} />
        <Select className="w-auto" aria-label={t('common:status')} value={status} onChange={(e) => set('status', e.target.value)}>
          <option value="">{t('common:all')}</option>
          {SAVINGS_ACCOUNT_STATUSES.map((s) => <option key={s} value={s}>{t(`savings:statuses.${s}`)}</option>)}
        </Select>
        <Select className="w-auto" aria-label={t('savings:scheme')} value={schemeId} onChange={(e) => set('schemeId', e.target.value)}>
          <option value="">{t('savings:allSchemes')}</option>
          {schemes.data?.map((s) => <option key={s.id} value={s.id}>{s.code}</option>)}
        </Select>
      </div>
      <DataTable<SavingsAccountRow>
        rows={rows.data?.data} loading={rows.isLoading} rowKey={(a) => a.id} page={page} pageSize={25} total={rows.data?.total} onPage={setPage}
        onRowClick={(a) => navigate(`/savings/accounts/${a.id}`)}
        columns={[
          { key: 'no', header: t('savings:accountNo'), render: (a) => <span className="font-mono">{a.accountNo ?? '—'}</span> },
          { key: 'm', header: t('terms:member'), render: (a) => <div>{fmt.local(a.member.fullName, a.member.fullNameGu)}<div className="font-mono text-xs text-slate-500">{a.member.memberNo}</div></div> },
          { key: 's', header: t('savings:scheme'), render: (a) => a.scheme.code },
          { key: 'o', header: t('savings:openingDate'), render: (a) => fmt.date(a.openedDate) },
          { key: 'b', header: t('terms:balance'), align: 'right', render: (a) => fmt.money(a.balance) },
          { key: 'st', header: t('common:status'), render: (a) => <SavingsStatusBadge status={a.status} freezeType={a.freezeType} /> },
        ]}
      />
      <Modal open={opening} wide title={t('savings:openAccount')} onClose={() => setOpening(false)}>
        {opening && <OpenAccountForm onDone={(id) => { setOpening(false); if (id) navigate(`/savings/accounts/${id}`); }} />}
      </Modal>
    </div>
  );
}
