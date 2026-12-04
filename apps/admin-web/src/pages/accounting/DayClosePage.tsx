import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api, newIdempotencyKey } from '../../lib/api';
import { useFmt, useNotifyError } from '../../lib/hooks';
import { useAuth } from '../../stores/auth';
import { useUi } from '../../stores/ui';
import { Alert, Badge, Button, Card, DataTable, DescList, Field, Input, Modal, PageHeader, Spinner, Textarea, useSuccess } from '../../components/ui';
import { BranchPicker, todayIso } from './booksShared';

interface DayClose {
  id: string; branchId: string; businessDate: string; status: 'CLOSED' | 'REOPENED'; openingCash: string; cashReceipts: string; cashPayments: string;
  bookCash: string; physicalCash: string; voucherCount: number; remarks: string | null; closedAt: string; reopenedAt: string | null; reopenReason: string | null;
}
interface Summary {
  branchId: string; businessDate: string; openingCash: string; cashReceipts: string; cashPayments: string; bookCash: string; voucherCount: number;
  warnings: { pendingApprovals: number; pendingManualVouchers: number; agentCashUnsettled: string };
  close: DayClose | null;
}

const monthStart = (d: string) => `${d.slice(0, 7)}-01`;

export function DayClosePage() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const me = useAuth((s) => s.me);
  const can = useAuth((s) => s.can);
  const qc = useQueryClient();
  const notifyError = useNotifyError();
  const success = useSuccess();
  const topBranch = useUi((s) => s.branchId);
  const [branchId, setBranchId] = useState<string | null>(topBranch ?? me?.branches[0]?.id ?? null);
  const [date, setDate] = useState(todayIso());
  const [physical, setPhysical] = useState('');
  const [remarks, setRemarks] = useState('');
  const [idemKey, setIdemKey] = useState(newIdempotencyKey);
  const [reopening, setReopening] = useState<DayClose | null>(null);
  const [reason, setReason] = useState('');
  const manage = can('accounting.dayClose.manage');

  const summary = useQuery({
    queryKey: ['day-close-summary', branchId, date],
    queryFn: () => api.get<Summary>('/accounting/day-close/summary', { branchId, date }),
    enabled: !!branchId && !!date,
  });
  const history = useQuery({
    queryKey: ['day-close-history', branchId, date.slice(0, 7)],
    queryFn: () => api.get<DayClose[]>('/accounting/day-closes', { branchId, from: monthStart(date), to: date }),
    enabled: !!branchId && !!date,
  });
  const refresh = () => qc.invalidateQueries({ predicate: (x) => String(x.queryKey[0]).startsWith('day-close') });
  const close = useMutation({
    mutationFn: () => api.post('/accounting/day-closes', { branchId, businessDate: date, physicalCash: physical, remarks: remarks || null }, idemKey),
    onSuccess: async () => { success(t('accounting:dayClose.closed')); setPhysical(''); setRemarks(''); setIdemKey(newIdempotencyKey()); await refresh(); },
    onError: notifyError,
  });
  const reopen = useMutation({
    mutationFn: () => api.post(`/accounting/day-closes/${reopening!.id}/reopen`, { reason }),
    onSuccess: async () => { success(t('accounting:dayClose.reopened')); setReopening(null); setReason(''); await refresh(); },
    onError: notifyError,
  });

  const s = summary.data;
  const isClosed = s?.close?.status === 'CLOSED';
  const w = s?.warnings;
  return (
    <div className="space-y-4">
      <PageHeader title={t('accounting:dayClose.title')} subtitle={t('accounting:dayClose.subtitle')} />
      <div className="flex flex-wrap items-end gap-3">
        <BranchPicker value={branchId} onChange={setBranchId} allowAll={false} />
        <Field label={t('accounting:dayClose.businessDate')} className="w-auto"><Input type="date" className="w-auto" max={todayIso()} value={date} onChange={(e) => setDate(e.target.value)} /></Field>
      </div>
      {!branchId ? <Alert>{t('accounting:dayClose.chooseBranch')}</Alert> : summary.isLoading || !s ? <Spinner /> : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Card title={t('accounting:dayClose.cashPosition')}
            actions={isClosed ? <Badge tone="green">{t('accounting:dayClose.statuses.CLOSED')}</Badge> : s.close ? <Badge tone="amber">{t('accounting:dayClose.statuses.REOPENED')}</Badge> : <Badge>{t('accounting:dayClose.open')}</Badge>}>
            <DescList items={[
              [t('accounting:dayClose.openingCash'), fmt.money(s.openingCash)],
              [t('accounting:dayClose.cashReceipts'), fmt.money(s.cashReceipts)],
              [t('accounting:dayClose.cashPayments'), fmt.money(s.cashPayments)],
              [t('accounting:dayClose.bookCash'), <strong key="b">{fmt.money(s.bookCash)}</strong>],
              [t('accounting:dayClose.voucherCount'), fmt.num(s.voucherCount)],
              ...(s.close ? [[t('accounting:dayClose.physicalCash'), fmt.money(s.close.physicalCash)] as [string, string], [t('accounting:dayClose.closedAt'), fmt.dateTime(s.close.closedAt)] as [string, string]] : []),
            ]} />
          </Card>
          <div className="space-y-3">
            {w && w.pendingApprovals > 0 && <Alert tone="warning">{t('accounting:dayClose.warnPendingApprovals', { count: w.pendingApprovals })}</Alert>}
            {w && w.pendingManualVouchers > 0 && <Alert tone="warning">{t('accounting:dayClose.warnPendingManual', { count: w.pendingManualVouchers })}</Alert>}
            {w && !/^-?0(\.0+)?$/.test(w.agentCashUnsettled) && <Alert tone="warning">{t('accounting:dayClose.warnAgentCash', { amount: fmt.money(w.agentCashUnsettled) })}</Alert>}
            {manage && !isClosed && (
              <Card title={t('accounting:dayClose.closeDay')}>
                <p className="mb-3 text-sm text-slate-600">{t('accounting:dayClose.closeHint')}</p>
                <Field label={t('accounting:dayClose.physicalCash')} required>
                  <Input inputMode="decimal" value={physical} onChange={(e) => setPhysical(e.target.value.trim())} placeholder={s.bookCash} />
                </Field>
                <Field label={t('common:remarks')}><Textarea rows={2} value={remarks} onChange={(e) => setRemarks(e.target.value)} /></Field>
                <Button loading={close.isPending} disabled={!/^\d+(\.\d{1,2})?$/.test(physical)} onClick={() => close.mutate()}>{t('accounting:dayClose.closeDay')}</Button>
              </Card>
            )}
            {isClosed && <Alert tone="success">{t('accounting:dayClose.closedHint')}</Alert>}
          </div>
        </div>
      )}
      {branchId && (
        <Card title={t('accounting:dayClose.history')}>
          <DataTable<DayClose> rows={history.data} loading={history.isLoading} rowKey={(r) => r.id} columns={[
            { key: 'd', header: t('accounting:dayClose.businessDate'), render: (r) => fmt.date(r.businessDate) },
            { key: 'b', header: t('accounting:dayClose.bookCash'), align: 'right', render: (r) => fmt.money(r.bookCash) },
            { key: 'p', header: t('accounting:dayClose.physicalCash'), align: 'right', render: (r) => fmt.money(r.physicalCash) },
            { key: 'n', header: t('accounting:dayClose.voucherCount'), align: 'right', render: (r) => fmt.num(r.voucherCount) },
            { key: 's', header: t('common:status'), render: (r) => (
              <div><Badge tone={r.status === 'CLOSED' ? 'green' : 'amber'}>{t(`accounting:dayClose.statuses.${r.status}`)}</Badge>
                {r.reopenReason && <div className="text-xs text-slate-500">{r.reopenReason}</div>}</div>
            ) },
            { key: 'a', header: '', render: (r) => manage && me?.allBranches && r.status === 'CLOSED' && (
              <div className="text-right"><Button variant="ghost" onClick={() => setReopening(r)}>{t('accounting:dayClose.reopen')}</Button></div>
            ) },
          ]} />
        </Card>
      )}
      <Modal open={!!reopening} title={t('accounting:dayClose.reopenTitle')} onClose={() => setReopening(null)}
        footer={<><Button variant="secondary" onClick={() => setReopening(null)}>{t('common:cancel')}</Button>
          <Button variant="danger" loading={reopen.isPending} disabled={reason.trim().length < 3} onClick={() => reopen.mutate()}>{t('accounting:dayClose.reopen')}</Button></>}>
        <Alert tone="warning">{t('accounting:dayClose.reopenWarning', { date: reopening ? fmt.date(reopening.businessDate) : '' })}</Alert>
        <div className="mt-3"><Field label={t('accounting:dayClose.reopenReason')} required><Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} /></Field></div>
      </Modal>
    </div>
  );
}
