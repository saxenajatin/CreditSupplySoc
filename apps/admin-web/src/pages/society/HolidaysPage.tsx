import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { holidaySchema } from '@cssl/shared-validation';
import { api } from '../../lib/api';
import { useFmt, useNotifyError } from '../../lib/hooks';
import { applyServerErrors, fieldError, useZodForm } from '../../lib/form';
import { useAuth } from '../../stores/auth';
import { Button, Checkbox, ConfirmDialog, DataTable, Field, Input, Modal, PageHeader, Select, useSuccess } from '../../components/ui';
import { useBranches } from './BranchesPage';

interface Holiday { id: string; scopeKey: string; holidayDate: string; name: string; nameGu: string | null; holidayType: string; isWorking: boolean }

function HolidayForm({ h, onDone }: { h: Holiday | null; onDone: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const notifyError = useNotifyError();
  const success = useSuccess();
  const branches = useBranches();
  const fmt = useFmt();
  const form = useZodForm(holidaySchema, {
    branchId: h && h.scopeKey !== '*' ? h.scopeKey : '', holidayDate: h?.holidayDate ?? '', name: h?.name ?? '', nameGu: h?.nameGu ?? '',
    holidayType: h?.holidayType ?? 'PUBLIC', isWorking: h?.isWorking ?? false,
  });
  const onSubmit = form.handleSubmit(async (v) => {
    try {
      if (h) await api.put(`/holidays/${h.id}`, v);
      else await api.post('/holidays', v);
      success(t('common:savedSuccessfully'));
      await qc.invalidateQueries({ queryKey: ['holidays'] });
      onDone();
    } catch (e) {
      if (!applyServerErrors(form, e)) notifyError(e);
    }
  });
  return (
    <form onSubmit={onSubmit} className="grid grid-cols-1 gap-3 sm:grid-cols-2" noValidate>
      <Field label={t('settings:holidayDate')} required error={fieldError(form, 'holidayDate')}><Input type="date" {...form.register('holidayDate')} /></Field>
      <Field label={t('nav:branch')}>
        <Select {...form.register('branchId')}>
          <option value="">{t('common:allBranches')}</option>
          {branches.data?.map((b) => <option key={b.id} value={b.id}>{b.code} · {fmt.local(b.name, b.nameGu)}</option>)}
        </Select>
      </Field>
      <Field label={t('common:name')} required error={fieldError(form, 'name')}><Input {...form.register('name')} /></Field>
      <Field label={t('common:nameGu')}><Input lang="gu" {...form.register('nameGu')} /></Field>
      <Field label={t('common:status')}>
        <Select {...form.register('holidayType')}>
          {['PUBLIC', 'SOCIETY', 'WEEKLY_OFF_OVERRIDE'].map((k) => <option key={k} value={k}>{t(`settings:holidayType.${k}`)}</option>)}
        </Select>
      </Field>
      <Checkbox className="self-end" label={t('settings:isWorking')} {...form.register('isWorking')} />
      <div className="sm:col-span-2 flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onDone}>{t('common:cancel')}</Button>
        <Button type="submit" loading={form.formState.isSubmitting}>{t('common:save')}</Button>
      </div>
    </form>
  );
}

export function HolidaysPage() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const can = useAuth((s) => s.can);
  const qc = useQueryClient();
  const notifyError = useNotifyError();
  const branches = useBranches();
  const [year, setYear] = useState(new Date().getFullYear());
  const [editing, setEditing] = useState<Holiday | null | 'new'>(null);
  const [deleting, setDeleting] = useState<Holiday | null>(null);
  const q = useQuery({ queryKey: ['holidays', year], queryFn: () => api.get<Holiday[]>('/holidays', { year }) });
  const del = useMutation({
    mutationFn: (id: string) => api.del(`/holidays/${id}`),
    onSuccess: async () => {
      setDeleting(null);
      await qc.invalidateQueries({ queryKey: ['holidays'] });
    },
    onError: notifyError,
  });
  const branchName = (k: string) => {
    if (k === '*') return t('common:allBranches');
    const b = branches.data?.find((x) => x.id === k);
    return b ? fmt.local(b.name, b.nameGu) : k;
  };
  const manage = can('holidays.manage');
  return (
    <div>
      <PageHeader title={t('settings:holidays')} actions={<>
        <Select aria-label={t('settings:year')} value={year} onChange={(e) => setYear(Number(e.target.value))} className="w-auto">
          {Array.from({ length: 5 }, (_, i) => new Date().getFullYear() - 2 + i).map((y) => <option key={y} value={y}>{y}</option>)}
        </Select>
        {manage && <Button onClick={() => setEditing('new')}>{t('settings:newHoliday')}</Button>}
      </>} />
      <DataTable<Holiday>
        rows={q.data}
        loading={q.isLoading}
        rowKey={(h) => h.id}
        columns={[
          { key: 'date', header: t('settings:holidayDate'), render: (h) => fmt.date(h.holidayDate) },
          { key: 'name', header: t('common:name'), render: (h) => fmt.local(h.name, h.nameGu) },
          { key: 'type', header: t('common:status'), render: (h) => t(`settings:holidayType.${h.holidayType}`) },
          { key: 'branch', header: t('nav:branch'), render: (h) => branchName(h.scopeKey) },
          { key: 'a', header: '', render: (h) => manage && <div className="flex gap-1"><Button variant="ghost" onClick={() => setEditing(h)}>{t('common:edit')}</Button><Button variant="ghost" onClick={() => setDeleting(h)}>{t('common:delete')}</Button></div> },
        ]}
      />
      <Modal open={editing !== null} title={editing === 'new' ? t('settings:newHoliday') : t('common:edit')} onClose={() => setEditing(null)}>
        {editing !== null && <HolidayForm h={editing === 'new' ? null : editing} onDone={() => setEditing(null)} />}
      </Modal>
      <ConfirmDialog open={!!deleting} tone="danger" busy={del.isPending} message={deleting ? `${fmt.date(deleting.holidayDate)} — ${fmt.local(deleting.name, deleting.nameGu)}` : ''}
        onClose={() => setDeleting(null)} onConfirm={() => deleting && del.mutate(deleting.id)} />
    </div>
  );
}
