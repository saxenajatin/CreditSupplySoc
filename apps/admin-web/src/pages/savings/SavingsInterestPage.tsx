import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { savingsInterestRunSchema } from '@cssl/shared-validation';
import { api, newIdempotencyKey } from '../../lib/api';
import { useErrorText, useFmt } from '../../lib/hooks';
import { applyServerErrors, fieldError, useZodForm } from '../../lib/form';
import { useAuth } from '../../stores/auth';
import { Alert, Badge, Button, Card, DataTable, Field, Input, PageHeader, Select, statusTone, useSuccess } from '../../components/ui';
import { useBranches } from '../society/BranchesPage';
import { useSavingsSchemes } from './shared';

interface Run {
  id: string; periodEndDate: string; schemeId: string | null; branchId: string | null; status: string; accountsChecked: number;
  accountsCredited: number; accountsSkipped: number; accountsFailed: number; totalInterest: string;
  errors: { accountNo: string | null; code: string }[]; requestedAt: string; finishedAt: string | null;
}
interface Accrued {
  asOf: string; total: string;
  rows: { accountId: string; accountNo: string; member: { memberNo: string; fullName: string; fullNameGu: string | null }; schemeCode: string; balance: string; fromDate: string; interest: string }[];
}

/** Last month end on or before today (the usual period to credit). */
function lastMonthEnd() {
  const d = new Date();
  return new Date(Date.UTC(d.getFullYear(), d.getMonth(), 0)).toISOString().slice(0, 10);
}

function RunForm() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const success = useSuccess();
  const errorText = useErrorText();
  const qc = useQueryClient();
  const schemes = useSavingsSchemes();
  const branches = useBranches();
  const [key, setKey] = useState(newIdempotencyKey);
  const [error, setError] = useState<string | null>(null);
  const form = useZodForm(savingsInterestRunSchema, { periodEnd: lastMonthEnd(), schemeId: '', branchId: '' });
  const onSubmit = form.handleSubmit(async (v) => {
    setError(null);
    try {
      await api.post('/savings/interest-runs', v, key);
      success(t('savings:runQueued'));
      setKey(newIdempotencyKey());
      await qc.invalidateQueries({ queryKey: ['savings-interest-runs'] });
    } catch (e) {
      if (!applyServerErrors(form, e)) setError(errorText(e));
    }
  });
  return (
    <form onSubmit={onSubmit} className="space-y-3" noValidate>
      {error && <Alert tone="error">{error}</Alert>}
      <Alert>{t('savings:runHelp')}</Alert>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
        <Field label={t('savings:periodEnd')} required error={fieldError(form, 'periodEnd')}><Input type="date" {...form.register('periodEnd')} /></Field>
        <Field label={t('savings:scheme')}>
          <Select {...form.register('schemeId')}><option value="">{t('savings:allSchemes')}</option>{schemes.data?.map((s) => <option key={s.id} value={s.id}>{s.code}</option>)}</Select>
        </Field>
        <Field label={t('nav:branch')}>
          <Select {...form.register('branchId')}><option value="">{t('common:all')}</option>{branches.data?.map((b) => <option key={b.id} value={b.id}>{b.code} · {fmt.local(b.name, b.nameGu)}</option>)}</Select>
        </Field>
        <div className="flex items-end"><Button type="submit" loading={form.formState.isSubmitting}>{t('savings:runInterest')}</Button></div>
      </div>
    </form>
  );
}

export function SavingsInterestPage() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const can = useAuth((s) => s.can);
  const schemes = useSavingsSchemes();
  const [asOf, setAsOf] = useState(new Date().toISOString().slice(0, 10));
  const runs = useQuery({
    queryKey: ['savings-interest-runs'],
    queryFn: () => api.get<Run[]>('/savings/interest-runs'),
    // Poll while a run is still being processed by the job queue.
    refetchInterval: (query) => (query.state.data?.some((r) => r.status === 'QUEUED' || r.status === 'RUNNING') ? 2000 : false),
  });
  const accrued = useQuery({ queryKey: ['savings-accrued', asOf], enabled: !!asOf, queryFn: () => api.get<Accrued>('/savings/interest/accrued', { asOf }) });
  const schemeCode = (id: string | null) => (id ? schemes.data?.find((s) => s.id === id)?.code ?? '—' : t('savings:allSchemes'));
  return (
    <div className="space-y-4">
      <PageHeader title={t('savings:interestTitle')} />
      {can('savings.interest.run') && <Card title={t('savings:runInterest')}><RunForm /></Card>}
      <Card title={t('savings:interestRuns')}>
        <DataTable<Run> rows={runs.data} loading={runs.isLoading} rowKey={(r) => r.id} columns={[
          { key: 'p', header: t('savings:periodEnd'), render: (r) => fmt.date(r.periodEndDate) },
          { key: 's', header: t('savings:scheme'), render: (r) => schemeCode(r.schemeId) },
          { key: 'st', header: t('common:status'), render: (r) => <Badge tone={r.status === 'COMPLETED' ? (r.accountsFailed ? 'amber' : 'green') : statusTone(r.status)}>{t(`savings:runStatuses.${r.status}`)}</Badge> },
          { key: 'c', header: t('savings:credited'), align: 'right', render: (r) => `${fmt.num(r.accountsCredited)} / ${fmt.num(r.accountsChecked)}` },
          { key: 'f', header: t('savings:failed'), align: 'right', render: (r) => (r.accountsFailed ? <span title={r.errors.map((e) => `${e.accountNo ?? ''} ${t(`errors:${e.code}`)}`).join('\n')} className="text-red-600">{fmt.num(r.accountsFailed)}</span> : '0') },
          { key: 't', header: t('savings:totalInterest'), align: 'right', render: (r) => fmt.money(r.totalInterest) },
          { key: 'r', header: t('savings:requestedAt'), render: (r) => fmt.dateTime(r.requestedAt) },
        ]} />
      </Card>
      <Card title={t('savings:accruedReport')} actions={<Input type="date" className="w-auto" aria-label={t('savings:asOf')} value={asOf} onChange={(e) => setAsOf(e.target.value)} />}>
        {accrued.data && <div className="mb-3 text-sm">{t('savings:accruedTotal', { amount: fmt.money(accrued.data.total), date: fmt.date(accrued.data.asOf) })}</div>}
        <DataTable rows={accrued.data?.rows} loading={accrued.isLoading} rowKey={(r) => r.accountId} columns={[
          { key: 'a', header: t('savings:accountNo'), render: (r) => <Link className="font-mono text-brand-600 underline" to={`/savings/accounts/${r.accountId}`}>{r.accountNo}</Link> },
          { key: 'm', header: t('terms:member'), render: (r) => `${r.member.memberNo} · ${fmt.local(r.member.fullName, r.member.fullNameGu)}` },
          { key: 's', header: t('savings:scheme'), render: (r) => r.schemeCode },
          { key: 'f', header: t('savings:accruedFrom'), render: (r) => fmt.date(r.fromDate) },
          { key: 'b', header: t('terms:balance'), align: 'right', render: (r) => fmt.money(r.balance) },
          { key: 'i', header: t('terms:interest'), align: 'right', render: (r) => fmt.money(r.interest) },
        ]} />
      </Card>
    </div>
  );
}
