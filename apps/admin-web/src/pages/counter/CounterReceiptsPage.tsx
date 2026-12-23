import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useErrorText, useFmt, type Paged } from '../../lib/hooks';
import { useAuth } from '../../stores/auth';
import { useUi } from '../../stores/ui';
import { Alert, Button, DataTable, DescList, Input, Modal, PageHeader, Spinner } from '../../components/ui';
import { ReceiptPdfPicker, type CounterReceiptDetail, type CounterReceiptRow } from './shared';

interface ReceiptPage extends Paged<CounterReceiptRow> { totals: { amount: string } }

/** Receipts given at the branch counter, with each receipt's accounts, vouchers and PDF. */
export function CounterReceiptsPage({ memberId }: { memberId?: string } = {}) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const can = useAuth((s) => s.can);
  const branchId = useUi((s) => s.branchId);
  const [filters, setFilters] = useState({ q: '', from: '', to: '' });
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const set = (k: keyof typeof filters) => (e: { target: { value: string } }) => { setFilters({ ...filters, [k]: e.target.value }); setPage(1); };
  const badRange = !!filters.from && !!filters.to && filters.from > filters.to;
  const filtered = !!(filters.q.trim() || filters.from || filters.to);
  const rows = useQuery({
    queryKey: ['counter-receipts', branchId ?? '', memberId ?? '', filters, page],
    enabled: !badRange,
    queryFn: () => api.get<ReceiptPage>('/counter/receipts', { ...filters, branchId, memberId, page, pageSize: 50 }),
  });
  return (
    <div>
      {!memberId && (
        <PageHeader title={t('counter:receiptsTitle')} subtitle={t('counter:receiptsSubtitle')}
          actions={can('rd.collect|savings.deposit|loans.repay') && <Link to="/counter"><Button>{t('counter:newCollection')}</Button></Link>} />
      )}
      <div className="mb-3 grid grid-cols-2 gap-2 md:grid-cols-4">
        <Input className="col-span-2" placeholder={t('counter:search')} aria-label={t('counter:search')} value={filters.q} onChange={set('q')} />
        <Input type="date" aria-label={t('counter:from')} value={filters.from} onChange={set('from')} />
        <Input type="date" aria-label={t('counter:to')} value={filters.to} onChange={set('to')} />
      </div>
      {badRange && <p className="mb-2 text-sm text-red-600" role="alert">{t('validation:dateRange')}</p>}
      {rows.data && !badRange && <p className="mb-2 text-sm text-slate-600">{t('counter:totalCollected', { amount: fmt.money(rows.data.totals.amount) })}</p>}
      <DataTable<CounterReceiptRow>
        rows={badRange ? [] : rows.data?.data} loading={rows.isLoading && !badRange} rowKey={(r) => r.id} page={page} pageSize={50} total={rows.data?.total} onPage={setPage}
        empty={filtered ? t('counter:noMatch') : t('counter:empty')} onRowClick={(r) => setOpen(r.id)}
        columns={[
          { key: 'd', header: t('counter:valueDate'), render: (r) => fmt.date(r.valueDate) },
          { key: 'r', header: t('counter:receiptNo'), render: (r) => <span className="font-mono">{r.receiptNo}</span> },
          {
            key: 'm', header: t('counter:member'), render: (r) => (
              <Link className="text-brand-700 hover:underline" to={`/members/${r.memberId}`} onClick={(e) => e.stopPropagation()}>
                {r.member.memberNo} · {fmt.local(r.member.fullName, r.member.fullNameGu)}
              </Link>
            ),
          },
          { key: 'l', header: t('counter:lines'), render: (r) => t('counter:lineCount', { count: r.lineCount }) },
          { key: 'p', header: t('terms:paymentMode'), render: (r) => <div>{t(`common:paymentModes.${r.paymentMode}`)}{r.paymentMode !== 'CASH' && r.paymentRef ? <div className="font-mono text-xs text-slate-500">{r.paymentRef}</div> : null}</div> },
          { key: 'b', header: t('counter:collectedBy'), render: (r) => r.createdByName ?? '—' },
          { key: 'a', header: t('counter:amount'), align: 'right', render: (r) => fmt.money(r.totalAmount) },
        ]}
      />
      <Modal open={!!open} wide title={t('counter:receipt')} onClose={() => setOpen(null)}>
        {open && <ReceiptDetail id={open} />}
      </Modal>
    </div>
  );
}

function ReceiptDetail({ id }: { id: string }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const errorText = useErrorText();
  const r = useQuery({ queryKey: ['counter-receipt', id], queryFn: () => api.get<CounterReceiptDetail>(`/counter/receipts/${id}`) });
  if (r.isLoading) return <Spinner />;
  if (r.isError || !r.data) return <Alert tone="error">{errorText(r.error)}</Alert>;
  const d = r.data;
  return (
    <div className="space-y-4">
      <DescList items={[
        [t('counter:receiptNo'), <span className="font-mono">{d.receiptNo}</span>],
        [t('counter:valueDate'), fmt.date(d.valueDate)],
        [t('counter:member'), `${d.member.memberNo} · ${fmt.local(d.member.fullName, d.member.fullNameGu)}`],
        [t('counter:branch'), fmt.local(d.branch.name, d.branch.nameGu)],
        [t('terms:paymentMode'), t(`common:paymentModes.${d.paymentMode}`)],
        ...(d.bankAccount ? [[t('counter:bankAccount'), `${d.bankAccount.bankName} · ${d.bankAccount.accountNo}`] as [string, string]] : []),
        ...(d.paymentMode !== 'CASH' && d.paymentRef ? [[t('counter:paymentRef'), d.paymentRef] as [string, string]] : []),
        [t('counter:collectedBy'), d.createdByName ?? '—'],
        [t('users:when'), fmt.dateTime(d.postedAt)],
        ...(d.remarks ? [[t('counter:remarks'), d.remarks] as [string, string]] : []),
      ]} />
      <DataTable
        rows={d.lines} rowKey={(l) => l.id}
        columns={[
          { key: 'a', header: t('counter:account'), render: (l) => <div>{t(`agents:accountTypes.${l.accountType}`)} · <span className="font-mono">{l.account?.accountNo ?? '—'}</span><div className="text-xs text-slate-500">{l.account ? fmt.local(l.account.product, l.account.productGu) : ''}</div></div> },
          { key: 'v', header: t('counter:voucher'), render: (l) => <span className="font-mono text-xs">{l.voucherNo ?? '—'}</span> },
          { key: 'm', header: t('counter:amount'), align: 'right', render: (l) => fmt.money(l.amount) },
          { key: 'f', header: t('counter:lateFee'), align: 'right', render: (l) => (l.lateFee !== '0.00' ? fmt.money(l.lateFee) : '—') },
          { key: 't', header: t('counter:lineTotal'), align: 'right', render: (l) => fmt.money(l.total) },
        ]}
      />
      <p className="text-right text-base font-semibold">{t('counter:total')}: {fmt.money(d.totalAmount)}</p>
      <ReceiptPdfPicker receiptId={d.id} />
    </div>
  );
}
