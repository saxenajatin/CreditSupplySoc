import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { rdStatusRunSchema } from '@cssl/shared-validation';
import { api, newIdempotencyKey } from '../../lib/api';
import { useErrorText, useFmt } from '../../lib/hooks';
import { applyServerErrors, fieldError, useZodForm } from '../../lib/form';
import { useAuth } from '../../stores/auth';
import { Alert, Badge, Button, Card, DataTable, Field, PageHeader, Select, statusTone, useSuccess } from '../../components/ui';
import { useBranches } from '../society/BranchesPage';

interface Run {
  id: string; asOfDate: string; branchId: string | null; status: string; accountsChecked: number; accountsMatured: number;
  accountsDefaulted: number; accountsFailed: number; errors: { accountNo: string | null; code: string }[]; requestedAt: string;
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
  const form = useZodForm(rdStatusRunSchema, { branchId: '' });
  const onSubmit = form.handleSubmit(async (v) => {
    setError(null);
    try {
      await api.post('/rd/status-runs', v, key);
      success(t('rd:runQueued'));
      setKey(newIdempotencyKey());
      await qc.invalidateQueries({ queryKey: ['rd-status-runs'] });
    } catch (e) {
      if (!applyServerErrors(form, e)) setError(errorText(e));
    }
  });
  return (
    <form onSubmit={onSubmit} className="space-y-3" noValidate>
      {error && <Alert tone="error">{error}</Alert>}
      <Alert>{t('rd:statusHelp')}</Alert>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label={t('nav:branch')} error={fieldError(form, 'branchId')}>
          <Select {...form.register('branchId')}><option value="">{t('common:all')}</option>{branches.data?.map((b) => <option key={b.id} value={b.id}>{b.code} · {fmt.local(b.name, b.nameGu)}</option>)}</Select>
        </Field>
        <div className="flex items-end"><Button type="submit" loading={form.formState.isSubmitting}>{t('rd:runStatus')}</Button></div>
      </div>
    </form>
  );
}

export function RdStatusPage() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const can = useAuth((s) => s.can);
  const runs = useQuery({
    queryKey: ['rd-status-runs'],
    queryFn: () => api.get<Run[]>('/rd/status-runs'),
    // Poll while a run is still being processed by the job queue.
    refetchInterval: (query) => (query.state.data?.some((r) => r.status === 'QUEUED' || r.status === 'RUNNING') ? 2000 : false),
  });
  return (
    <div className="space-y-4">
      <PageHeader title={t('rd:statusTitle')} />
      {can('rd.status.run') && <Card title={t('rd:runStatus')}><RunForm /></Card>}
      <Card title={t('rd:runs')}>
        <DataTable<Run> rows={runs.data} loading={runs.isLoading} rowKey={(r) => r.id} columns={[
          { key: 'a', header: t('rd:asOf'), render: (r) => fmt.date(r.asOfDate) },
          { key: 'st', header: t('common:status'), render: (r) => <Badge tone={r.status === 'COMPLETED' ? (r.accountsFailed ? 'amber' : 'green') : statusTone(r.status)}>{t(`rd:runStatuses.${r.status}`)}</Badge> },
          { key: 'c', header: t('rd:checked'), align: 'right', render: (r) => fmt.num(r.accountsChecked) },
          { key: 'm', header: t('rd:matured'), align: 'right', render: (r) => fmt.num(r.accountsMatured) },
          { key: 'd', header: t('rd:defaulted'), align: 'right', render: (r) => fmt.num(r.accountsDefaulted) },
          { key: 'f', header: t('rd:failed'), align: 'right', render: (r) => (r.accountsFailed ? <span title={r.errors.map((e) => `${e.accountNo ?? ''} ${t(`errors:${e.code}`)}`).join('\n')} className="text-red-600">{fmt.num(r.accountsFailed)}</span> : '0') },
          { key: 'r', header: t('rd:requestedAt'), render: (r) => fmt.dateTime(r.requestedAt) },
        ]} />
      </Card>
    </div>
  );
}
