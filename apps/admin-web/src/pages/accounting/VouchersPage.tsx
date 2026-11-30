import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api, newIdempotencyKey } from '../../lib/api';
import { useFmt, useNotifyError, type Paged } from '../../lib/hooks';
import { useAuth } from '../../stores/auth';
import { useUi } from '../../stores/ui';
import { Alert, Badge, Button, Card, DataTable, DescList, Field, Input, Modal, PageHeader, Spinner, Textarea, useSuccess } from '../../components/ui';

interface VoucherRow { id: string; voucherNo: string; voucherType: string; valueDate: string; postedAt: string; narration: string; totalAmount: string; sourceType: string; sourceId: string; reversesVoucherId: string | null; reversedBy: string | null }
interface VoucherDetail extends VoucherRow {
  eventCode: string; branchId: string; sourcePurpose: string;
  lines: { id: string; lineNo: number; drCr: 'DR' | 'CR'; amount: string; narration: string | null; memberId: string | null; account: { code: string; name: string; nameGu: string | null } }[];
  reversal: { id: string; voucherNo: string } | null;
}

export function VouchersPage() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const navigate = useNavigate();
  const branchId = useUi((s) => s.branchId);
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const rows = useQuery({
    queryKey: ['vouchers', page, q, from, to, branchId],
    queryFn: () => api.get<Paged<VoucherRow>>('/accounting/vouchers', { page, pageSize: 50, q, from, to, branchId }),
  });
  return (
    <div>
      <PageHeader title={t('accounting:vouchers')} />
      <div className="mb-3 flex flex-wrap gap-2">
        <Input className="max-w-xs" placeholder={t('common:searchPlaceholder')} value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
        <Input type="date" className="w-auto" aria-label={t('common:from')} value={from} onChange={(e) => { setFrom(e.target.value); setPage(1); }} />
        <Input type="date" className="w-auto" aria-label={t('common:to')} value={to} onChange={(e) => { setTo(e.target.value); setPage(1); }} />
      </div>
      <DataTable<VoucherRow>
        rows={rows.data?.data} loading={rows.isLoading} rowKey={(v) => v.id} page={page} pageSize={50} total={rows.data?.total} onPage={setPage}
        onRowClick={(v) => navigate(`/accounting/vouchers/${v.id}`)}
        columns={[
          { key: 'd', header: t('accounting:valueDate'), render: (v) => fmt.date(v.valueDate) },
          { key: 'n', header: t('accounting:voucherNo'), render: (v) => <span className="font-mono">{v.voucherNo}</span> },
          { key: 't', header: t('accounting:voucherType'), render: (v) => t(`accounting:voucherTypes.${v.voucherType}`) },
          { key: 'x', header: t('accounting:narration'), render: (v) => <span className="line-clamp-2">{v.narration}</span> },
          { key: 'a', header: t('accounting:total'), align: 'right', render: (v) => fmt.money(v.totalAmount) },
          { key: 'r', header: '', render: (v) => v.reversedBy && <Badge tone="red">{t('accounting:reversedBy', { no: v.reversedBy })}</Badge> },
        ]}
      />
    </div>
  );
}

export function VoucherDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { t } = useTranslation();
  const fmt = useFmt();
  const can = useAuth((s) => s.can);
  const notifyError = useNotifyError();
  const success = useSuccess();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [valueDate, setValueDate] = useState('');
  const [key] = useState(newIdempotencyKey);
  const q = useQuery({ queryKey: ['voucher', id], queryFn: () => api.get<VoucherDetail>(`/accounting/vouchers/${id}`) });
  const reverse = useMutation({
    mutationFn: () => api.post<{ status: string; approvalId: string }>(`/accounting/vouchers/${id}/reversal`, { reason, valueDate: valueDate || null }, key),
    onSuccess: (r) => {
      success(r.status === 'PENDING' ? t('common:submittedForApproval') : t('common:executedImmediately'));
      setOpen(false);
      navigate(`/approvals/${r.approvalId}`);
    },
    onError: notifyError,
  });
  if (q.isLoading || !q.data) return <Spinner />;
  const v = q.data;
  // Debit total = credit total = voucher total (enforced by the database); never re-add amounts in floating point.
  const totals = { DR: v.totalAmount, CR: v.totalAmount };
  const canReverse = can('accounting.vouchers.reverse') && v.voucherType !== 'REVERSAL' && !v.reversal && ['MANUAL', 'TEST'].includes(v.sourceType);
  return (
    <div className="space-y-5">
      <PageHeader title={`${t('accounting:voucher')} ${v.voucherNo}`} subtitle={<Badge tone="slate">{t('accounting:immutableNote')}</Badge>}
        actions={canReverse && <Button variant="danger" onClick={() => setOpen(true)}>{t('accounting:requestReversal')}</Button>} />
      {v.reversal && <Alert tone="warning"><Link className="underline" to={`/accounting/vouchers/${v.reversal.id}`}>{t('accounting:reversedBy', { no: v.reversal.voucherNo })}</Link></Alert>}
      {v.reversesVoucherId && <Alert><Link className="underline" to={`/accounting/vouchers/${v.reversesVoucherId}`}>{t('accounting:reversalOf')}</Link></Alert>}
      <Card>
        <DescList items={[
          [t('accounting:voucherType'), t(`accounting:voucherTypes.${v.voucherType}`)],
          [t('accounting:valueDate'), fmt.date(v.valueDate)],
          [t('accounting:postedAt'), fmt.dateTime(v.postedAt)],
          [t('accounting:source'), `${v.sourceType} · ${v.sourcePurpose}`],
          [t('accounting:narration'), v.narration],
          [t('accounting:total'), fmt.money(v.totalAmount)],
        ]} />
      </Card>
      <DataTable rows={v.lines} rowKey={(l) => l.id} columns={[
        { key: 'n', header: '#', render: (l) => l.lineNo },
        { key: 'a', header: t('accounting:account'), render: (l) => <div>{l.account.code} · {fmt.local(l.account.name, l.account.nameGu)}{l.memberId && <Link className="ml-2 text-xs text-brand-600 underline" to={`/members/${l.memberId}`}>{t('terms:member')}</Link>}</div> },
        { key: 'd', header: t('accounting:debit'), align: 'right', render: (l) => (l.drCr === 'DR' ? fmt.money(l.amount) : '') },
        { key: 'c', header: t('accounting:credit'), align: 'right', render: (l) => (l.drCr === 'CR' ? fmt.money(l.amount) : '') },
      ]} />
      <div className="flex justify-end gap-6 text-sm font-semibold"><span>{t('accounting:debit')}: {fmt.money(totals.DR)}</span><span>{t('accounting:credit')}: {fmt.money(totals.CR)}</span></div>
      <Modal open={open} title={t('accounting:requestReversal')} onClose={() => setOpen(false)}
        footer={<><Button variant="secondary" onClick={() => setOpen(false)}>{t('common:cancel')}</Button><Button variant="danger" disabled={!reason.trim()} loading={reverse.isPending} onClick={() => reverse.mutate()}>{t('common:submit')}</Button></>}>
        <div className="space-y-3">
          <Alert>{t('accounting:reversalNote')}</Alert>
          <Field label={t('accounting:reversalReason')} required><Textarea value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          <Field label={t('accounting:valueDate')}><Input type="date" value={valueDate} onChange={(e) => setValueDate(e.target.value)} /></Field>
        </div>
      </Modal>
    </div>
  );
}
