import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { agentSchema } from '@cssl/shared-validation';
import { api } from '../../lib/api';
import { useErrorText, useFmt } from '../../lib/hooks';
import { applyServerErrors, fieldError, useZodForm } from '../../lib/form';
import { useAuth } from '../../stores/auth';
import { useUi } from '../../stores/ui';
import { Alert, Badge, Button, DataTable, Field, Input, Modal, PageHeader, Select, Textarea, statusTone, useSuccess } from '../../components/ui';
import { useBranches } from '../society/BranchesPage';
import { useAreas, usePlans, type AgentDetail, type AgentRow } from './shared';

interface EligibleUser { id: string; username: string; fullName: string; fullNameGu: string | null }

/** Create or edit an agent. The user is fixed once the agent exists; changing branch needs no accounts or cash held. */
export function AgentForm({ agent, onDone }: { agent?: AgentDetail; onDone: (id?: string) => void }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const qc = useQueryClient();
  const success = useSuccess();
  const errorText = useErrorText();
  const currentBranch = useUi((s) => s.branchId);
  const branches = useBranches();
  const plans = usePlans();
  const [error, setError] = useState<string | null>(null);
  const form = useZodForm(agentSchema, agent
    ? { userId: agent.userId, branchId: agent.branchId, areaId: agent.areaId ?? '', commissionPlanId: agent.commissionPlanId ?? '', cashLimit: agent.cashLimit ?? '', joiningDate: agent.joiningDate, status: agent.status, remarks: agent.remarks ?? '' }
    : { userId: '', branchId: currentBranch ?? '', areaId: '', commissionPlanId: '', cashLimit: '', joiningDate: new Date().toISOString().slice(0, 10), status: 'ACTIVE', remarks: '' });
  const branchId = form.watch('branchId');
  const areas = useAreas(branchId || undefined);
  const eligible = useQuery({
    queryKey: ['agent-eligible', branchId],
    enabled: !agent && !!branchId,
    queryFn: () => api.get<EligibleUser[]>('/agents/eligible-users', { branchId }),
  });
  const onSubmit = form.handleSubmit(async (v) => {
    setError(null);
    try {
      const r = agent ? await api.put<{ id: string }>(`/agents/${agent.id}`, v) : await api.post<{ id: string; importedAllocations: number }>('/agents', v);
      const imported = (r as { importedAllocations?: number }).importedAllocations;
      success(imported ? t('agents:createdWithImport', { count: imported }) : t('common:savedSuccessfully'));
      await Promise.all([qc.invalidateQueries({ queryKey: ['agents'] }), qc.invalidateQueries({ queryKey: ['agent'] })]);
      onDone(r.id);
    } catch (e) {
      if (!applyServerErrors(form, e)) setError(errorText(e));
    }
  });
  return (
    <form onSubmit={onSubmit} className="space-y-3" noValidate>
      {error && <Alert tone="error">{error}</Alert>}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label={t('terms:branch')} required error={fieldError(form, 'branchId')}>
          <Select {...form.register('branchId')} placeholder={t('common:selectPlaceholder')}>
            {branches.data?.map((b) => <option key={b.id} value={b.id}>{b.code} · {fmt.local(b.name, b.nameGu)}</option>)}
          </Select>
        </Field>
        {agent ? (
          <Field label={t('agents:user')}><div className="py-2 text-sm font-medium">{fmt.local(agent.user.fullName, agent.user.fullNameGu)} ({agent.user.username})</div></Field>
        ) : (
          <Field label={t('agents:user')} required error={fieldError(form, 'userId')} hint={eligible.data && !eligible.data.length ? t('agents:noEligibleUsers') : t('agents:userHint')}>
            <Select {...form.register('userId')} placeholder={t('common:selectPlaceholder')}>
              {eligible.data?.map((u) => <option key={u.id} value={u.id}>{fmt.local(u.fullName, u.fullNameGu)} ({u.username})</option>)}
            </Select>
          </Field>
        )}
        <Field label={t('agents:area')} error={fieldError(form, 'areaId')}>
          <Select {...form.register('areaId')}>
            <option value="">{t('common:none')}</option>
            {areas.data?.filter((a) => a.status === 'ACTIVE').map((a) => <option key={a.id} value={a.id}>{a.code} · {fmt.local(a.name, a.nameGu)}</option>)}
          </Select>
        </Field>
        <Field label={t('agents:plan')} error={fieldError(form, 'commissionPlanId')}>
          <Select {...form.register('commissionPlanId')}>
            <option value="">{t('agents:noPlan')}</option>
            {plans.data?.filter((p) => p.status === 'ACTIVE').map((p) => <option key={p.id} value={p.id}>{p.code} · {fmt.local(p.name, p.nameGu)}</option>)}
          </Select>
        </Field>
        <Field label={t('agents:cashLimit')} error={fieldError(form, 'cashLimit')} hint={t('agents:cashLimitHint')}><Input inputMode="decimal" {...form.register('cashLimit')} /></Field>
        <Field label={t('agents:joiningDate')} required error={fieldError(form, 'joiningDate')}><Input type="date" {...form.register('joiningDate')} /></Field>
        <Field label={t('common:status')}>
          <Select {...form.register('status')}>
            <option value="ACTIVE">{t('common:active')}</option>
            <option value="INACTIVE">{t('common:inactive')}</option>
          </Select>
        </Field>
      </div>
      <Field label={t('common:remarks')}><Textarea {...form.register('remarks')} /></Field>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={() => onDone()}>{t('common:cancel')}</Button>
        <Button type="submit" loading={form.formState.isSubmitting}>{t('common:save')}</Button>
      </div>
    </form>
  );
}

export function AgentsPage() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const navigate = useNavigate();
  const can = useAuth((s) => s.can);
  const branchId = useUi((s) => s.branchId);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [creating, setCreating] = useState(false);
  const rows = useQuery({ queryKey: ['agents', branchId ?? '', q, status], queryFn: () => api.get<AgentRow[]>('/agents', { branchId, q, status }) });
  return (
    <div>
      <PageHeader title={t('agents:agentsTitle')} subtitle={t('agents:agentsSubtitle')} actions={can('agents.manage') && <Button onClick={() => setCreating(true)}>{t('agents:newAgent')}</Button>} />
      <div className="mb-3 flex flex-wrap gap-2">
        <Input className="max-w-sm" placeholder={t('agents:searchAgents')} aria-label={t('agents:searchAgents')} value={q} onChange={(e) => setQ(e.target.value)} />
        <Select className="w-auto" aria-label={t('common:status')} value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">{t('common:all')}</option>
          <option value="ACTIVE">{t('common:active')}</option>
          <option value="INACTIVE">{t('common:inactive')}</option>
        </Select>
      </div>
      <DataTable<AgentRow>
        rows={rows.data} loading={rows.isLoading} rowKey={(a) => a.id} empty={t('agents:noAgents')} onRowClick={(a) => navigate(`/agents/${a.id}`)}
        columns={[
          { key: 'code', header: t('agents:agentCode'), render: (a) => <span className="font-mono">{a.agentCode}</span> },
          { key: 'name', header: t('common:name'), render: (a) => <div>{fmt.local(a.user.fullName, a.user.fullNameGu)}<div className="text-xs text-slate-500">{a.user.mobile}</div></div> },
          { key: 'area', header: t('agents:area'), render: (a) => (a.area ? fmt.local(a.area.name, a.area.nameGu) : '—') },
          { key: 'plan', header: t('agents:plan'), render: (a) => a.plan?.code ?? '—' },
          { key: 'acc', header: t('agents:allocatedAccounts'), align: 'right', render: (a) => fmt.num(a.allocatedAccounts) },
          { key: 'cash', header: t('agents:cashHeld'), align: 'right', render: (a) => <span>{fmt.money(a.cashHeld)}{a.cashLimit ? <div className="text-xs text-slate-500">{t('agents:ofLimit', { limit: fmt.money(a.cashLimit) })}</div> : null}</span> },
          { key: 'st', header: t('common:status'), render: (a) => <Badge tone={statusTone(a.status)}>{t(a.status === 'ACTIVE' ? 'common:active' : 'common:inactive')}</Badge> },
        ]}
      />
      <Modal open={creating} wide title={t('agents:newAgent')} onClose={() => setCreating(false)}>
        {creating && <AgentForm onDone={(id) => { setCreating(false); if (id) navigate(`/agents/${id}`); }} />}
      </Modal>
    </div>
  );
}
