import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { loanRunSchema } from '@cssl/shared-validation';
import { api, newIdempotencyKey } from '../../lib/api';
import { useErrorText, useFmt } from '../../lib/hooks';
import { applyServerErrors, fieldError, useZodForm } from '../../lib/form';
import { useAuth } from '../../stores/auth';
import { Alert, Badge, Button, Card, DataTable, Field, PageHeader, Select, statusTone, useSuccess } from '../../components/ui';
import { useBranches } from '../society/BranchesPage';

interface Run {
  id: string; asOfDate: string; branchId: string | null; status: string; accountsChecked: number; adjustmentsPosted: number;
  classificationChanges: number; accountsClosed: number; accountsFailed: number; totalOverdue: string;
  errors: { accountNo: string | null; code: string }[]; requestedAt: string;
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
  const form = useZodForm(loanRunSchema, { branchId: '' });
  const onSubmit = form.handleSubmit(async (v) => {
    setError(null);
    try {
      await api.post('/loans/runs', v, key);
      success(t('loans:runQueued'));
      setKey(newIdempotencyKey());
      await qc.invalidateQueries({ queryKey: ['loan-runs'] });
    } catch (e) {
      if (!applyServerErrors(form, e)) setError(errorText(e));
    }
  });
  return (
    <form onSubmit={onSubmit} className="space-y-3" noValidate>
      {error && <Alert tone="error">{error}</Alert>}
      <Alert>{t('loans:runHelp')}</Alert>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label={t('nav:branch')} error={fieldError(form, 'branchId')}>
          <Select {...form.register('branchId')}><option value="">{t('common:all')}</option>{branches.data?.map((b) => <option key={b.id} value={b.id}>{b.code} · {fmt.local(b.name, b.nameGu)}</option>)}</Select>
        </Field>
        <div className="flex items-end"><Button type="submit" loading={form.formState.isSubmitting}>{t('loans:runNow')}</Button></div>
      </div>
    </form>
  );
}

export function LoanRunsPage() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const can = useAuth((s) => s.can);
  const runs = useQuery({
    queryKey: ['loan-runs'],
    queryFn: () => api.get<Run[]>('/loans/runs'),
    // Poll while a run is still being processed by the job queue.
    refetchInterval: (query) => (query.state.data?.some((r) => r.status === 'QUEUED' || r.status === 'RUNNING') ? 2000 : false),
  });
  return (
    <div className="space-y-4">
      <PageHeader title={t('loans:runsTitle')} />
      {can('loans.run') && <Card title={t('loans:runNow')}><RunForm /></Card>}
      <Card title={t('loans:runs')}>
        <DataTable<Run> rows={runs.data} loading={runs.isLoading} rowKey={(r) => r.id} columns={[
          { key: 'a', header: t('loans:asOf'), render: (r) => fmt.date(r.asOfDate) },
          { key: 'st', header: t('common:status'), render: (r) => <Badge tone={r.status === 'COMPLETED' ? (r.accountsFailed ? 'amber' : 'green') : statusTone(r.status)}>{t(`fd:runStatuses.${r.status}`)}</Badge> },
          { key: 'c', header: t('loans:checked'), align: 'right', render: (r) => fmt.num(r.accountsChecked) },
          { key: 'ad', header: t('loans:adjustmentsPosted'), align: 'right', render: (r) => fmt.num(r.adjustmentsPosted) },
          { key: 'cc', header: t('loans:classificationChanges'), align: 'right', render: (r) => fmt.num(r.classificationChanges) },
          { key: 'cl', header: t('loans:accountsClosed'), align: 'right', render: (r) => fmt.num(r.accountsClosed) },
          { key: 'o', header: t('loans:totalOverdue'), align: 'right', render: (r) => fmt.money(r.totalOverdue) },
          { key: 'f', header: t('loans:failed'), align: 'right', render: (r) => (r.accountsFailed ? <span title={r.errors.map((e) => `${e.accountNo ?? ''} ${t(`errors:${e.code}`)}`).join('\n')} className="text-red-600">{fmt.num(r.accountsFailed)}</span> : '0') },
          { key: 'r', header: t('loans:requestedAt'), render: (r) => fmt.dateTime(r.requestedAt) },
        ]} />
      </Card>
    </div>
  );
}
