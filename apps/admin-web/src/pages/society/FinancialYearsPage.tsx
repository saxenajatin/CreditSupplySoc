import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useFmt, useNotifyError } from '../../lib/hooks';
import { useAuth } from '../../stores/auth';
import { Alert, Badge, Button, Card, ConfirmDialog, Field, Input, Modal, PageHeader, Spinner, statusTone, useSuccess } from '../../components/ui';
import { FyClosingModal, FyOpeningBalancesModal } from './FyClosing';

interface Period { id: string; periodNo: number; startDate: string; endDate: string; status: 'OPEN' | 'CLOSED' | 'LOCKED' }
interface FY { id: string; code: string; startDate: string; endDate: string; status: string; periods: Period[] }

export function FinancialYearsPage() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const can = useAuth((s) => s.can);
  const qc = useQueryClient();
  const notifyError = useNotifyError();
  const success = useSuccess();
  const fys = useQuery({ queryKey: ['financial-years'], queryFn: () => api.get<FY[]>('/financial-years') });
  const [creating, setCreating] = useState(false);
  const [start, setStart] = useState('');
  const [pending, setPending] = useState<{ period: Period; status: Period['status'] } | null>(null);
  const [closingFy, setClosingFy] = useState<FY | null>(null);
  const [openingFy, setOpeningFy] = useState<FY | null>(null);

  const create = useMutation({
    mutationFn: () => api.post('/financial-years', { startDate: start }),
    onSuccess: async () => {
      success(t('common:savedSuccessfully'));
      setCreating(false);
      await qc.invalidateQueries({ queryKey: ['financial-years'] });
    },
    onError: notifyError,
  });
  const setStatus = useMutation({
    mutationFn: (p: { id: string; status: string }) => api.put(`/periods/${p.id}/status`, { status: p.status }),
    onSuccess: async () => {
      setPending(null);
      await qc.invalidateQueries({ queryKey: ['financial-years'] });
    },
    onError: notifyError,
  });

  if (fys.isLoading) return <Spinner />;
  const manage = can('financialYears.manage');
  return (
    <div className="space-y-5">
      <PageHeader title={t('settings:financialYears')} actions={manage && <Button onClick={() => setCreating(true)}>{t('settings:newFinancialYear')}</Button>} />
      <Alert>{t('settings:periodHint')}</Alert>
      {fys.data?.map((fy) => (
        <Card key={fy.id} title={<span>{t('nav:financialYear')} {fy.code} <Badge tone={statusTone(fy.status)}>{t(`settings:periodStatus.${fy.status}`)}</Badge></span>}
          actions={<div className="flex flex-wrap items-center gap-2">
            <span className="text-sm text-slate-600">{fmt.date(fy.startDate)} – {fmt.date(fy.endDate)}</span>
            {can('accounting.books.view') && <Button variant="ghost" onClick={() => setOpeningFy(fy)}>{t('accounting:closing.openingBalances')}</Button>}
            <Button variant="secondary" onClick={() => setClosingFy(fy)}>{t('accounting:closing.yearEnd')}</Button>
          </div>}>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {fy.periods.map((p) => (
              <div key={p.id} className="flex items-center justify-between rounded border border-slate-200 px-3 py-2">
                <div>
                  <div className="text-sm font-medium">{t(`settings:months.${Number(p.startDate.slice(5, 7))}`)} {p.startDate.slice(0, 4)}</div>
                  <Badge tone={statusTone(p.status === 'OPEN' ? 'OPEN' : 'LOCKED')}>{t(`settings:periodStatus.${p.status}`)}</Badge>
                </div>
                {manage && fy.status === 'OPEN' && (
                  <div className="flex gap-1">
                    {p.status === 'OPEN' && <Button variant="secondary" onClick={() => setPending({ period: p, status: 'CLOSED' })}>{t('settings:closePeriod')}</Button>}
                    {p.status === 'CLOSED' && <Button variant="secondary" onClick={() => setPending({ period: p, status: 'LOCKED' })}>{t('settings:lockPeriod')}</Button>}
                    {p.status !== 'OPEN' && <Button variant="ghost" onClick={() => setPending({ period: p, status: 'OPEN' })}>{t('settings:reopenPeriod')}</Button>}
                  </div>
                )}
              </div>
            ))}
          </div>
        </Card>
      ))}
      <Modal open={creating} title={t('settings:newFinancialYear')} onClose={() => setCreating(false)}
        footer={<><Button variant="secondary" onClick={() => setCreating(false)}>{t('common:cancel')}</Button><Button loading={create.isPending} disabled={!start} onClick={() => create.mutate()}>{t('common:save')}</Button></>}>
        <Field label={t('settings:startDate')} required><Input type="date" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
      </Modal>
      {closingFy && <FyClosingModal fy={closingFy} onClose={() => setClosingFy(null)} />}
      {openingFy && <FyOpeningBalancesModal fy={openingFy} onClose={() => setOpeningFy(null)} />}
      <ConfirmDialog open={!!pending} busy={setStatus.isPending} onClose={() => setPending(null)}
        message={pending ? `${t(`settings:months.${Number(pending.period.startDate.slice(5, 7))}`)} ${pending.period.startDate.slice(0, 4)} → ${t(`settings:periodStatus.${pending.status}`)}` : ''}
        onConfirm={() => pending && setStatus.mutate({ id: pending.period.id, status: pending.status })} />
    </div>
  );
}
