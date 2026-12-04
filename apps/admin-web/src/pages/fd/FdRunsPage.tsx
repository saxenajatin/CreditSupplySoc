import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { fdRunSchema } from '@cssl/shared-validation';
import { api, newIdempotencyKey } from '../../lib/api';
import { useErrorText, useFmt } from '../../lib/hooks';
import { applyServerErrors, fieldError, useZodForm } from '../../lib/form';
import { useAuth } from '../../stores/auth';
import { Alert, Badge, Button, Card, DataTable, Field, PageHeader, Select, statusTone, useSuccess } from '../../components/ui';
import { useBranches } from '../society/BranchesPage';

interface Run {
  id: string; asOfDate: string; branchId: string | null; status: string; accountsChecked: number; payoutsPosted: number; accountsMatured: number;
  accountsFailed: number; totalInterest: string; totalTds: string; errors: { accountNo: string | null; code: string }[]; requestedAt: string;
}

function RunForm() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const success = useSuccess();
  const errorText = useErrorText();
  const qc = useQueryClient();
  const branches = useBranches();
  const [key, setKey] = useState(newIdempotencyKey);
  const [error, setError] = useState<string | null>(null);
  const form = useZodForm(fdRunSchema, { branchId: '' });
  const onSubmit = form.handleSubmit(async (v) => {
    setError(null);
    try {
      await api.post('/fd/runs', v, key);
      success(t('fd:runQueued'));
      setKey(newIdempotencyKey());
      await qc.invalidateQueries({ queryKey: ['fd-runs'] });
    } catch (e) {
      if (!applyServerErrors(form, e)) setError(errorText(e));
    }
  });
  return (
    <form onSubmit={onSubmit} className="space-y-3" noValidate>
      {error && <Alert tone="error">{error}</Alert>}
      <Alert>{t('fd:runHelp')}</Alert>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label={t('nav:branch')} error={fieldError(form, 'branchId')}>
          <Select {...form.register('branchId')}><option value="">{t('common:all')}</option>{branches.data?.map((b) => <option key={b.id} value={b.id}>{b.code} · {fmt.local(b.name, b.nameGu)}</option>)}</Select>
        </Field>
        <div className="flex items-end"><Button type="submit" loading={form.formState.isSubmitting}>{t('fd:runNow')}</Button></div>
      </div>
    </form>
  );
}

export function FdRunsPage() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const can = useAuth((s) => s.can);
  const runs = useQuery({
    queryKey: ['fd-runs'],
    queryFn: () => api.get<Run[]>('/fd/runs'),
    // Poll while a run is still being processed by the job queue.
    refetchInterval: (query) => (query.state.data?.some((r) => r.status === 'QUEUED' || r.status === 'RUNNING') ? 2000 : false),
  });
  return (
    <div className="space-y-4">
      <PageHeader title={t('fd:runsTitle')} />
      {can('fd.run') && <Card title={t('fd:runNow')}><RunForm /></Card>}
      <Card title={t('fd:runs')}>
        <DataTable<Run> rows={runs.data} loading={runs.isLoading} rowKey={(r) => r.id} columns={[
          { key: 'a', header: t('fd:asOf'), render: (r) => fmt.date(r.asOfDate) },
          { key: 'st', header: t('common:status'), render: (r) => <Badge tone={r.status === 'COMPLETED' ? (r.accountsFailed ? 'amber' : 'green') : statusTone(r.status)}>{t(`fd:runStatuses.${r.status}`)}</Badge> },
          { key: 'c', header: t('fd:checked'), align: 'right', render: (r) => fmt.num(r.accountsChecked) },
          { key: 'p', header: t('fd:payoutsPosted'), align: 'right', render: (r) => fmt.num(r.payoutsPosted) },
          { key: 'i', header: t('fd:interest'), align: 'right', render: (r) => fmt.money(r.totalInterest) },
          { key: 't', header: t('fd:tds'), align: 'right', render: (r) => fmt.money(r.totalTds) },
          { key: 'm', header: t('fd:matured'), align: 'right', render: (r) => fmt.num(r.accountsMatured) },
          { key: 'f', header: t('fd:failed'), align: 'right', render: (r) => (r.accountsFailed ? <span title={r.errors.map((e) => `${e.accountNo ?? ''} ${t(`errors:${e.code}`)}`).join('\n')} className="text-red-600">{fmt.num(r.accountsFailed)}</span> : '0') },
          { key: 'r', header: t('fd:requestedAt'), render: (r) => fmt.dateTime(r.requestedAt) },
        ]} />
      </Card>
    </div>
  );
}
