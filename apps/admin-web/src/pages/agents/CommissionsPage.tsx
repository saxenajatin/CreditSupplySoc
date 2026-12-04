import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { commissionPaymentSchema, commissionRunSchema } from '@cssl/shared-validation';
import { api, newIdempotencyKey } from '../../lib/api';
import { useErrorText, useFmt } from '../../lib/hooks';
import { applyServerErrors, fieldError, useZodForm } from '../../lib/form';
import { fromPaise, toPaise } from '../../lib/money';
import { useAuth } from '../../stores/auth';
import { useUi } from '../../stores/ui';
import { Alert, Button, Card, DataTable, DescList, Field, Input, Modal, PageHeader, Select, Textarea, useSuccess } from '../../components/ui';
import { PaymentFields } from '../members/shared';
import { statusBadge, type AgentRef } from './shared';

export interface CommissionRow {
  id: string; agentId: string; branchId: string; periodStart: string; periodEnd: string; totalCollection: string; transactionCount: number;
  commission: string; status: 'PENDING_APPROVAL' | 'APPROVED' | 'PAID' | 'REJECTED'; paidDate: string | null; paidAmount: string | null;
  shortageRecovered: string | null; paymentMode: string | null; paymentRef: string | null; remarks: string | null; shortageOutstanding: string;
  breakdown: { productCode: string; collection: string; commission: string }[];
  agent: AgentRef; plan: { code: string; name: string; nameGu: string | null };
}

interface RunResult { month: string; created: { id: string; agentCode: string; commission: string; approval: { status: string } }[]; skipped: { agentCode: string; reason: string }[] }

const lastMonth = () => {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() - 1);
  return d.toISOString().slice(0, 7);
};

export function CommissionsTable({ rows, loading, hideAgent, onPay }: { rows?: CommissionRow[]; loading?: boolean; hideAgent?: boolean; onPay?: (c: CommissionRow) => void }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  return (
    <DataTable<CommissionRow>
      rows={rows} loading={loading} rowKey={(c) => c.id} empty={t('agents:noCommissions')}
      columns={[
        { key: 'm', header: t('agents:month'), render: (c) => c.periodStart.slice(0, 7) },
        ...(hideAgent ? [] : [{ key: 'a', header: t('agents:agent'), render: (c: CommissionRow) => `${c.agent.agentCode} · ${fmt.local(c.agent.user.fullName, c.agent.user.fullNameGu)}` }]),
        { key: 'p', header: t('agents:plan'), render: (c) => c.plan.code },
        { key: 'n', header: t('agents:transactions'), align: 'right', render: (c) => fmt.num(c.transactionCount) },
        { key: 'tc', header: t('agents:totalCollection'), align: 'right', render: (c) => fmt.money(c.totalCollection) },
        { key: 'c', header: t('agents:commission'), align: 'right', render: (c) => fmt.money(c.commission) },
        {
          key: 'pd', header: t('agents:paid'), align: 'right', render: (c) => c.status === 'PAID'
            ? <div>{fmt.money(c.paidAmount)}{c.shortageRecovered && c.shortageRecovered !== '0' ? <div className="text-xs text-slate-500">{t('agents:recoveredNote', { amount: fmt.money(c.shortageRecovered) })}</div> : null}</div>
            : '—',
        },
        { key: 's', header: t('common:status'), render: (c) => statusBadge(t, 'commission', c.status) },
        ...(onPay ? [{ key: 'x', header: '', render: (c: CommissionRow) => (c.status === 'APPROVED' ? <Button variant="secondary" onClick={() => onPay(c)}>{t('agents:pay')}</Button> : null) }] : []),
      ]}
    />
  );
}

export function CommissionsPage() {
  const { t } = useTranslation();
  const can = useAuth((s) => s.can);
  const branchId = useUi((s) => s.branchId);
  const [month, setMonth] = useState('');
  const [status, setStatus] = useState('');
  const [computing, setComputing] = useState(false);
  const [paying, setPaying] = useState<CommissionRow | null>(null);
  const rows = useQuery({
    queryKey: ['agent-commissions', branchId ?? '', month, status],
    queryFn: () => api.get<CommissionRow[]>('/agents/commissions', { branchId, month, status }),
  });
  const manage = can('agents.commission.manage');
  return (
    <div>
      <PageHeader title={t('agents:commissionsTitle')} subtitle={t('agents:commissionsSubtitle')} actions={manage && <Button onClick={() => setComputing(true)}>{t('agents:computeCommission')}</Button>} />
      <div className="mb-3 flex flex-wrap gap-2">
        <Input type="month" className="w-44" aria-label={t('agents:month')} value={month} onChange={(e) => setMonth(e.target.value)} />
        <Select className="w-auto" aria-label={t('common:status')} value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">{t('common:all')}</option>
          {['PENDING_APPROVAL', 'APPROVED', 'PAID', 'REJECTED'].map((s) => <option key={s} value={s}>{t(`agents:commissionStatuses.${s}`)}</option>)}
        </Select>
      </div>
      <CommissionsTable rows={rows.data} loading={rows.isLoading} onPay={manage ? setPaying : undefined} />
      <p className="mt-3 text-xs text-slate-500">{t('agents:commissionNote')}</p>
      <Modal open={computing} wide title={t('agents:computeCommission')} onClose={() => setComputing(false)}>
        {computing && <ComputeForm onDone={() => setComputing(false)} />}
      </Modal>
      <Modal open={!!paying} wide title={t('agents:payCommission')} onClose={() => setPaying(null)}>
        {paying && <PayForm commission={paying} onDone={() => setPaying(null)} />}
      </Modal>
    </div>
  );
}

function ComputeForm({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const qc = useQueryClient();
  const errorText = useErrorText();
  const branchId = useUi((s) => s.branchId);
  const [key] = useState(newIdempotencyKey);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<RunResult | null>(null);
  const form = useZodForm(commissionRunSchema, { month: lastMonth(), branchId: branchId ?? '' });
  const onSubmit = form.handleSubmit(async (v) => {
    setError(null);
    try {
      const r = await api.post<RunResult>('/agents/commissions/compute', v, `${key}-${v.month}-${v.branchId ?? ''}`);
      setResult(r);
      await Promise.all([qc.invalidateQueries({ queryKey: ['agent-commissions'] }), qc.invalidateQueries({ queryKey: ['approvals-count'] })]);
    } catch (e) {
      if (!applyServerErrors(form, e)) setError(errorText(e));
    }
  });
  if (result) {
    return (
      <div className="space-y-3">
        <Alert tone="success">{t('agents:computeDone', { count: result.created.length, month: result.month })}</Alert>
        {result.created.length > 0 && (
          <DataTable rows={result.created} rowKey={(r) => r.id} columns={[
            { key: 'a', header: t('agents:agentCode'), render: (r) => <span className="font-mono">{r.agentCode}</span> },
            { key: 'c', header: t('agents:commission'), align: 'right', render: (r) => fmt.money(r.commission) },
            { key: 's', header: t('common:status'), render: (r) => (r.approval.status === 'PENDING' ? t('common:submittedForApproval') : t('common:executedImmediately')) },
          ]} />
        )}
        {result.skipped.length > 0 && (
          <DataTable rows={result.skipped} rowKey={(r) => r.agentCode} columns={[
            { key: 'a', header: t('agents:agentCode'), render: (r) => <span className="font-mono">{r.agentCode}</span> },
            { key: 'r', header: t('agents:skipped'), render: (r) => t(`agents:skipReasons.${r.reason}`) },
          ]} />
        )}
        <div className="flex justify-end"><Button onClick={onDone}>{t('common:close')}</Button></div>
      </div>
    );
  }
  return (
    <form onSubmit={onSubmit} className="space-y-3" noValidate>
      {error && <Alert tone="error">{error}</Alert>}
      <Alert>{t('agents:computeNote')}</Alert>
      <Field label={t('agents:month')} required error={fieldError(form, 'month')}><Input type="month" {...form.register('month')} /></Field>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onDone}>{t('common:cancel')}</Button>
        <Button type="submit" loading={form.formState.isSubmitting}>{t('agents:computeCommission')}</Button>
      </div>
    </form>
  );
}

function PayForm({ commission: c, onDone }: { commission: CommissionRow; onDone: () => void }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const qc = useQueryClient();
  const success = useSuccess();
  const errorText = useErrorText();
  const [key] = useState(newIdempotencyKey);
  const [error, setError] = useState<string | null>(null);
  const form = useZodForm(commissionPaymentSchema, {
    paymentDate: new Date().toISOString().slice(0, 10), payment: { paymentMode: 'CASH', bankAccountId: '', paymentRef: '' }, recoverShortage: '0', remarks: '',
  });
  const recover = String(form.watch('recoverShortage') ?? '');
  const net = /^\d+(\.\d{1,2})?$/.test(recover) ? toPaise(c.commission) - toPaise(recover) : null;
  const onSubmit = form.handleSubmit(async (v) => {
    setError(null);
    try {
      await api.post(`/agents/commissions/${c.id}/pay`, v, key);
      success(t('agents:commissionPaid'));
      await Promise.all([qc.invalidateQueries({ queryKey: ['agent-commissions'] }), qc.invalidateQueries({ queryKey: ['agent'] })]);
      onDone();
    } catch (e) {
      if (!applyServerErrors(form, e)) setError(errorText(e));
    }
  });
  return (
    <form onSubmit={onSubmit} className="space-y-3" noValidate>
      {error && <Alert tone="error">{error}</Alert>}
      <Card>
        <DescList items={[
          [t('agents:agent'), `${c.agent.agentCode} · ${fmt.local(c.agent.user.fullName, c.agent.user.fullNameGu)}`],
          [t('agents:month'), c.periodStart.slice(0, 7)],
          [t('agents:commission'), fmt.money(c.commission)],
          [t('agents:shortageOutstanding'), fmt.money(c.shortageOutstanding)],
        ]} />
      </Card>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label={t('agents:paymentDate')} required error={fieldError(form, 'paymentDate')}><Input type="date" {...form.register('paymentDate')} /></Field>
        <Field label={t('agents:recoverShortage')} error={fieldError(form, 'recoverShortage')} hint={t('agents:recoverHint')}>
          <Input inputMode="decimal" disabled={c.shortageOutstanding === '0.00'} {...form.register('recoverShortage')} />
        </Field>
      </div>
      {net !== null && <p className="text-sm">{net < 0n ? <span className="text-red-700">{t('agents:recoveryTooHigh')}</span> : t('agents:netPayable', { amount: fmt.money(fromPaise(net)) })}</p>}
      {net !== 0n && <PaymentFields form={form} prefix="payment" branchId={c.branchId} />}
      <Field label={t('common:remarks')}><Textarea {...form.register('remarks')} /></Field>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onDone}>{t('common:cancel')}</Button>
        <Button type="submit" loading={form.formState.isSubmitting}>{t('agents:pay')}</Button>
      </div>
    </form>
  );
}
