import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { branchSchema } from '@cssl/shared-validation';
import { api } from '../../lib/api';
import { useFmt, useNotifyError } from '../../lib/hooks';
import { applyServerErrors, fieldError, useZodForm } from '../../lib/form';
import { useAuth } from '../../stores/auth';
import { Badge, Button, Checkbox, DataTable, Field, Input, Modal, PageHeader, Select, statusTone, Textarea, useSuccess } from '../../components/ui';

export interface Branch {
  id: string; code: string; name: string; nameGu: string | null; address: string | null; addressGu: string | null; district: string | null;
  phone: string | null; email: string | null; isHeadOffice: boolean; openedDate: string | null; weeklyOffDays: number[]; status: string;
}

export function useBranches() {
  return useQuery({ queryKey: ['branches'], queryFn: () => api.get<Branch[]>('/branches') });
}

function BranchForm({ branch, onDone }: { branch: Branch | null; onDone: () => void }) {
  const { t } = useTranslation();
  const notifyError = useNotifyError();
  const success = useSuccess();
  const qc = useQueryClient();
  const form = useZodForm(branchSchema, {
    code: branch?.code ?? '', name: branch?.name ?? '', nameGu: branch?.nameGu ?? '', address: branch?.address ?? '', addressGu: branch?.addressGu ?? '',
    district: branch?.district ?? '', phone: branch?.phone ?? '', email: branch?.email ?? '', openedDate: branch?.openedDate ?? '',
    weeklyOffDays: branch?.weeklyOffDays ?? [0], status: branch?.status ?? 'ACTIVE',
  });
  const off: number[] = form.watch('weeklyOffDays') ?? [];
  const onSubmit = form.handleSubmit(async (v) => {
    try {
      if (branch) await api.put(`/branches/${branch.id}`, v);
      else await api.post('/branches', v);
      success(t('common:savedSuccessfully'));
      await qc.invalidateQueries({ queryKey: ['branches'] });
      onDone();
    } catch (e) {
      if (!applyServerErrors(form, e)) notifyError(e);
    }
  });
  return (
    <form onSubmit={onSubmit} className="grid grid-cols-1 gap-3 sm:grid-cols-2" noValidate>
      <Field label={t('common:code')} required error={fieldError(form, 'code')}><Input className="uppercase" {...form.register('code')} /></Field>
      <Field label={t('common:status')}><Select {...form.register('status')}><option value="ACTIVE">{t('common:statusActive')}</option><option value="INACTIVE">{t('common:statusInactive')}</option></Select></Field>
      <Field label={t('common:name')} required error={fieldError(form, 'name')}><Input {...form.register('name')} /></Field>
      <Field label={t('common:nameGu')} error={fieldError(form, 'nameGu')}><Input lang="gu" {...form.register('nameGu')} /></Field>
      <Field label={t('common:address')} className="sm:col-span-2"><Textarea {...form.register('address')} /></Field>
      <Field label={t('common:addressGu')} className="sm:col-span-2"><Textarea lang="gu" {...form.register('addressGu')} /></Field>
      <Field label={t('settings:district')}><Input {...form.register('district')} /></Field>
      <Field label={t('settings:openedDate')} error={fieldError(form, 'openedDate')}><Input type="date" {...form.register('openedDate')} /></Field>
      <Field label={t('common:mobile')} error={fieldError(form, 'phone')}><Input inputMode="numeric" {...form.register('phone')} /></Field>
      <Field label={t('common:email')} error={fieldError(form, 'email')}><Input type="email" {...form.register('email')} /></Field>
      <Field label={t('settings:weeklyOff')} className="sm:col-span-2">
        <div className="flex flex-wrap gap-3 pt-1">
          {[0, 1, 2, 3, 4, 5, 6].map((d) => (
            <Checkbox key={d} label={t(`common:weekday${d}`)} checked={off.includes(d)}
              onChange={(e) => form.setValue('weeklyOffDays', e.target.checked ? [...off, d] : off.filter((x) => x !== d), { shouldDirty: true })} />
          ))}
        </div>
      </Field>
      <div className="sm:col-span-2 flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onDone}>{t('common:cancel')}</Button>
        <Button type="submit" loading={form.formState.isSubmitting}>{t('common:save')}</Button>
      </div>
    </form>
  );
}

export function BranchesPage() {
  const { t } = useTranslation();
  const can = useAuth((s) => s.can);
  const fmt = useFmt();
  const branches = useBranches();
  const [editing, setEditing] = useState<Branch | null | 'new'>(null);
  return (
    <div>
      <PageHeader title={t('settings:branches')} actions={can('branches.manage') && <Button onClick={() => setEditing('new')}>{t('settings:newBranch')}</Button>} />
      <DataTable<Branch>
        rows={branches.data}
        loading={branches.isLoading}
        rowKey={(b) => b.id}
        onRowClick={can('branches.manage') ? (b) => setEditing(b) : undefined}
        columns={[
          { key: 'code', header: t('common:code'), render: (b) => <span className="font-mono">{b.code}</span> },
          { key: 'name', header: t('common:name'), render: (b) => <>{fmt.local(b.name, b.nameGu)} {b.isHeadOffice && <Badge tone="blue">{t('settings:headOfficeBadge')}</Badge>}</> },
          { key: 'district', header: t('settings:district'), render: (b) => b.district },
          { key: 'off', header: t('settings:weeklyOff'), render: (b) => b.weeklyOffDays.map((d) => t(`common:weekday${d}`)).join(', ') },
          { key: 'status', header: t('common:status'), render: (b) => <Badge tone={statusTone(b.status)}>{b.status === 'ACTIVE' ? t('common:statusActive') : t('common:statusInactive')}</Badge> },
        ]}
      />
      <Modal open={editing !== null} title={editing === 'new' ? t('settings:newBranch') : t('settings:editBranch')} onClose={() => setEditing(null)} wide>
        {editing !== null && <BranchForm branch={editing === 'new' ? null : editing} onDone={() => setEditing(null)} />}
      </Modal>
    </div>
  );
}
