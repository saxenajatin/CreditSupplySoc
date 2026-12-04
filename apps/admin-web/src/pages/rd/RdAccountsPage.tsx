import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { RD_ACCOUNT_STATUSES } from '@cssl/shared-validation';
import { api } from '../../lib/api';
import { useFmt, type Paged } from '../../lib/hooks';
import { useAuth } from '../../stores/auth';
import { useUi } from '../../stores/ui';
import { Button, Checkbox, DataTable, Input, Modal, PageHeader, Select } from '../../components/ui';
import { OpenRdForm, RdStatusBadge, useRdSchemes, type RdAccountRow } from './shared';

export function RdAccountsPage() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const navigate = useNavigate();
  const can = useAuth((s) => s.can);
  const branchId = useUi((s) => s.branchId);
  const schemes = useRdSchemes();
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const status = params.get('status') ?? '';
  const schemeId = params.get('schemeId') ?? '';
  const defaulted = params.get('defaulted') === 'true';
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
    queryKey: ['rd-accounts', page, q, status, schemeId, defaulted, branchId],
    queryFn: () => api.get<Paged<RdAccountRow>>('/rd/accounts', { page, pageSize: 25, q, status, schemeId, branchId, defaulted: defaulted ? 'true' : '' }),
  });
  return (
    <div>
      <PageHeader title={t('rd:accountsTitle')} actions={can('rd.open') && <Button onClick={() => setOpening(true)}>{t('rd:openAccount')}</Button>} />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Input className="max-w-sm" placeholder={t('rd:searchPlaceholder')} aria-label={t('rd:searchPlaceholder')} value={q} onChange={(e) => set('q', e.target.value)} />
        <Select className="w-auto" aria-label={t('common:status')} value={status} onChange={(e) => set('status', e.target.value)}>
          <option value="">{t('common:all')}</option>
          {RD_ACCOUNT_STATUSES.map((s) => <option key={s} value={s}>{t(`rd:statuses.${s}`)}</option>)}
        </Select>
        <Select className="w-auto" aria-label={t('rd:scheme')} value={schemeId} onChange={(e) => set('schemeId', e.target.value)}>
          <option value="">{t('rd:allSchemes')}</option>
          {schemes.data?.map((s) => <option key={s.id} value={s.id}>{s.code}</option>)}
        </Select>
        <Checkbox label={t('rd:defaultersOnly')} checked={defaulted} onChange={(e) => set('defaulted', e.target.checked ? 'true' : '')} />
      </div>
      <DataTable<RdAccountRow>
        rows={rows.data?.data} loading={rows.isLoading} rowKey={(a) => a.id} page={page} pageSize={25} total={rows.data?.total} onPage={setPage}
        empty={t('rd:noAccounts')} onRowClick={(a) => navigate(`/rd/accounts/${a.id}`)}
        columns={[
          { key: 'no', header: t('rd:accountNo'), render: (a) => <span className="font-mono">{a.accountNo ?? '—'}</span> },
          { key: 'm', header: t('terms:member'), render: (a) => <div>{fmt.local(a.member.fullName, a.member.fullNameGu)}<div className="font-mono text-xs text-slate-500">{a.member.memberNo}</div></div> },
          { key: 's', header: t('rd:scheme'), render: (a) => <div>{a.scheme.code}<div className="text-xs text-slate-500">{t(`rd:frequencies.${a.frequency}`)}</div></div> },
          { key: 'i', header: t('rd:installmentAmount'), align: 'right', render: (a) => fmt.money(a.installmentAmount) },
          { key: 'p', header: t('rd:progress'), align: 'right', render: (a) => t('rd:progressValue', { paid: fmt.num(a.paidInstallments), count: fmt.num(a.installmentCount) }) },
          { key: 'd', header: t('rd:maturityDate'), render: (a) => fmt.date(a.maturityDate) },
          { key: 'b', header: t('terms:balance'), align: 'right', render: (a) => fmt.money(a.balance) },
          { key: 'st', header: t('common:status'), render: (a) => <RdStatusBadge status={a.status} isDefault={a.isDefault} /> },
        ]}
      />
      <Modal open={opening} wide title={t('rd:openAccount')} onClose={() => setOpening(false)}>
        {opening && <OpenRdForm onDone={(id) => { setOpening(false); if (id) navigate(`/rd/accounts/${id}`); }} />}
      </Modal>
    </div>
  );
}
