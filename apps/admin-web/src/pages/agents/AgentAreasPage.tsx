import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { agentAreaSchema } from '@cssl/shared-validation';
import { api } from '../../lib/api';
import { useErrorText, useFmt } from '../../lib/hooks';
import { applyServerErrors, fieldError, useZodForm } from '../../lib/form';
import { useAuth } from '../../stores/auth';
import { useUi } from '../../stores/ui';
import { Alert, Badge, Button, DataTable, Field, Input, Modal, PageHeader, Select, Textarea, statusTone, useSuccess } from '../../components/ui';
import { useBranches } from '../society/BranchesPage';
import { useAreas, type Area } from './shared';

function AreaForm({ area, onDone }: { area?: Area; onDone: () => void }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const qc = useQueryClient();
  const success = useSuccess();
  const errorText = useErrorText();
  const branches = useBranches();
  const currentBranch = useUi((s) => s.branchId);
  const [error, setError] = useState<string | null>(null);
  const form = useZodForm(agentAreaSchema, area
    ? { branchId: area.branchId, code: area.code, name: area.name, nameGu: area.nameGu ?? '', description: area.description ?? '', status: area.status }
    : { branchId: currentBranch ?? '', code: '', name: '', nameGu: '', description: '', status: 'ACTIVE' });
  const onSubmit = form.handleSubmit(async (v) => {
    setError(null);
    try {
      if (area) await api.put(`/agents/areas/${area.id}`, v);
      else await api.post('/agents/areas', v);
      success(t('common:savedSuccessfully'));
      await qc.invalidateQueries({ queryKey: ['agent-areas'] });
      onDone();
    } catch (e) {
      if (!applyServerErrors(form, e)) setError(errorText(e));
    }
  });
  return (
    <form onSubmit={onSubmit} className="space-y-3" noValidate>
      {error && <Alert tone="error">{error}</Alert>}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label={t('terms:branch')} required error={fieldError(form, 'branchId')}>
          {area ? (
            <div className="py-2 text-sm font-medium">{(() => { const b = branches.data?.find((x) => x.id === area.branchId); return b ? `${b.code} · ${fmt.local(b.name, b.nameGu)}` : ''; })()}</div>
          ) : (
            <Select {...form.register('branchId')} placeholder={t('common:selectPlaceholder')}>
              {branches.data?.map((b) => <option key={b.id} value={b.id}>{b.code} · {fmt.local(b.name, b.nameGu)}</option>)}
            </Select>
          )}
        </Field>
        <Field label={t('common:code')} required error={fieldError(form, 'code')}><Input className="uppercase" readOnly={!!area} {...form.register('code')} /></Field>
        <Field label={t('common:name')} required error={fieldError(form, 'name')}><Input {...form.register('name')} /></Field>
        <Field label={t('common:nameGu')} error={fieldError(form, 'nameGu')}><Input {...form.register('nameGu')} /></Field>
        <Field label={t('common:status')}>
          <Select {...form.register('status')}>
            <option value="ACTIVE">{t('common:active')}</option>
            <option value="INACTIVE">{t('common:inactive')}</option>
          </Select>
        </Field>
      </div>
      <Field label={t('common:description')} error={fieldError(form, 'description')}><Textarea {...form.register('description')} /></Field>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onDone}>{t('common:cancel')}</Button>
        <Button type="submit" loading={form.formState.isSubmitting}>{t('common:save')}</Button>
      </div>
    </form>
  );
}

export function AgentAreasPage() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const can = useAuth((s) => s.can);
  const branchId = useUi((s) => s.branchId);
  const areas = useAreas(branchId);
  const [editing, setEditing] = useState<Area | 'new' | null>(null);
  const manage = can('agents.manage');
  return (
    <div>
      <PageHeader title={t('agents:areasTitle')} subtitle={t('agents:areasSubtitle')} actions={manage && <Button onClick={() => setEditing('new')}>{t('agents:newArea')}</Button>} />
      <DataTable<Area>
        rows={areas.data} loading={areas.isLoading} rowKey={(a) => a.id} empty={t('agents:noAreas')} onRowClick={manage ? (a) => setEditing(a) : undefined}
        columns={[
          { key: 'c', header: t('common:code'), render: (a) => <span className="font-mono">{a.code}</span> },
          { key: 'n', header: t('common:name'), render: (a) => fmt.local(a.name, a.nameGu) },
          { key: 'd', header: t('common:description'), render: (a) => a.description },
          { key: 'ag', header: t('agents:agentCount'), align: 'right', render: (a) => fmt.num(a.agentCount) },
          { key: 's', header: t('common:status'), render: (a) => <Badge tone={statusTone(a.status)}>{t(a.status === 'ACTIVE' ? 'common:active' : 'common:inactive')}</Badge> },
        ]}
      />
      <Modal open={!!editing} wide title={editing === 'new' ? t('agents:newArea') : t('agents:editArea')} onClose={() => setEditing(null)}>
        {editing && <AreaForm area={editing === 'new' ? undefined : editing} onDone={() => setEditing(null)} />}
      </Modal>
    </div>
  );
}
