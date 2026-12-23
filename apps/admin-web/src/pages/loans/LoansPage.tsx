import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { LOAN_STATUSES } from '@cssl/shared-validation';
import { api } from '../../lib/api';
import { useFmt, type Paged } from '../../lib/hooks';
import { useAuth } from '../../stores/auth';
import { useUi } from '../../stores/ui';
import { Button, DataTable, Input, Modal, PageHeader, Select } from '../../components/ui';
import { ApplyLoanForm, DpdBadge, LoanStatusBadge, useLoanProducts, type LoanRow } from './shared';

export function LoansPage() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const navigate = useNavigate();
  const can = useAuth((s) => s.can);
  const branchId = useUi((s) => s.branchId);
  const products = useLoanProducts();
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const status = params.get('status') ?? '';
  const productId = params.get('productId') ?? '';
  const [page, setPage] = useState(1);
  const set = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    setParams(next, { replace: true });
    if (k !== 'new') setPage(1);
  };
  // The application form is driven by ?new=1 so the "New loan application" menu entry opens it from anywhere.
  // Only for users who may apply: the API refuses the save anyway, but a read-only role must not be offered the form.
  const applying = can('loans.apply') && params.get('new') === '1';
  const setApplying = (open: boolean) => set('new', open ? '1' : '');
  const rows = useQuery({
    queryKey: ['loan-accounts', page, q, status, productId, branchId],
    queryFn: () => api.get<Paged<LoanRow>>('/loans/accounts', { page, pageSize: 25, q, status, productId, branchId }),
  });
  return (
    <div>
      <PageHeader title={t('loans:accountsTitle')} actions={can('loans.apply') && <Button onClick={() => setApplying(true)}>{t('loans:newApplication')}</Button>} />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Input className="max-w-sm" placeholder={t('loans:searchPlaceholder')} aria-label={t('loans:searchPlaceholder')} value={q} onChange={(e) => set('q', e.target.value)} />
        <Select className="w-auto" aria-label={t('common:status')} value={status} onChange={(e) => set('status', e.target.value)}>
          <option value="">{t('common:all')}</option>
          {LOAN_STATUSES.map((s) => <option key={s} value={s}>{t(`loans:statuses.${s}`)}</option>)}
        </Select>
        <Select className="w-auto" aria-label={t('loans:product')} value={productId} onChange={(e) => set('productId', e.target.value)}>
          <option value="">{t('loans:allProducts')}</option>
          {products.data?.map((p) => <option key={p.id} value={p.id}>{p.code}</option>)}
        </Select>
      </div>
      <DataTable<LoanRow>
        rows={rows.data?.data} loading={rows.isLoading} rowKey={(a) => a.id} page={page} pageSize={25} total={rows.data?.total} onPage={setPage}
        empty={t('loans:noAccounts')} onRowClick={(a) => navigate(`/loans/${a.id}`)}
        columns={[
          { key: 'no', header: t('loans:accountNo'), render: (a) => <div className="font-mono">{a.accountNo ?? '—'}<div className="text-xs text-slate-500">{a.applicationNo}</div></div> },
          { key: 'm', header: t('loans:borrower'), render: (a) => <div>{fmt.local(a.member.fullName, a.member.fullNameGu)}<div className="font-mono text-xs text-slate-500">{a.member.memberNo}</div></div> },
          { key: 'p', header: t('loans:product'), render: (a) => <div>{a.product.code}<div className="text-xs text-slate-500">{t(`loans:categories.${a.category}`)}</div></div> },
          { key: 'a', header: t('loans:amount'), align: 'right', render: (a) => fmt.money(a.loanAmount ?? a.requestedAmount) },
          { key: 'r', header: t('terms:interestRate'), align: 'right', render: (a) => (a.interestRate ? `${fmt.num(a.interestRate, 2)}%` : '—') },
          { key: 'o', header: t('loans:outstanding'), align: 'right', render: (a) => (a.status === 'ACTIVE' ? fmt.money(a.principalOutstanding) : '—') },
          { key: 'd', header: t('loans:dpd'), render: (a) => (a.status === 'ACTIVE' ? <DpdBadge dpd={a.dpd} assetClass={a.assetClass} /> : null) },
          { key: 'st', header: t('common:status'), render: (a) => <LoanStatusBadge status={a.status} /> },
        ]}
      />
      <Modal open={applying} wide title={t('loans:newApplication')} onClose={() => setApplying(false)}>
        {applying && <ApplyLoanForm onDone={(id) => { setApplying(false); if (id) navigate(`/loans/${id}`); }} />}
      </Modal>
    </div>
  );
}
