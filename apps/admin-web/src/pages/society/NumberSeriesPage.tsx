import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { numberSeriesUpdateSchema } from '@cssl/shared-validation';
import { api } from '../../lib/api';
import { useNotifyError } from '../../lib/hooks';
import { applyServerErrors, fieldError, useZodForm } from '../../lib/form';
import { useAuth } from '../../stores/auth';
import { Alert, Button, Checkbox, DataTable, Field, Input, Modal, PageHeader, useSuccess } from '../../components/ui';

interface Series { id: string; code: string; scopeKey: string; template: string; resetYearly: boolean; perBranch: boolean; startValue: string; description: string | null; counters: { scopeKey: string; lastValue: string }[] }

function SeriesForm({ s, onDone }: { s: Series; onDone: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const notifyError = useNotifyError();
  const success = useSuccess();
  const form = useZodForm(numberSeriesUpdateSchema, { template: s.template, resetYearly: s.resetYearly, perBranch: s.perBranch, startValue: Number(s.startValue), description: s.description ?? '' });
  const inUse = s.counters.length > 0;
  const onSubmit = form.handleSubmit(async (v) => {
    try {
      await api.put(`/number-series/${s.id}`, v);
      success(t('common:savedSuccessfully'));
      await qc.invalidateQueries({ queryKey: ['number-series'] });
      onDone();
    } catch (e) {
      if (!applyServerErrors(form, e)) notifyError(e);
    }
  });
  return (
    <form onSubmit={onSubmit} className="space-y-3" noValidate>
      {inUse && <Alert tone="warning">{t('settings:seriesInUse')}</Alert>}
      <Field label={t('settings:template')} hint={t('settings:templateHint')} error={fieldError(form, 'template')}><Input className="font-mono" {...form.register('template')} /></Field>
      <Field label={t('settings:startValue')} error={fieldError(form, 'startValue')}><Input type="number" {...form.register('startValue', { valueAsNumber: true })} /></Field>
      <Checkbox label={t('settings:resetYearly')} disabled={inUse} {...form.register('resetYearly')} />
      <Checkbox label={t('settings:perBranch')} disabled={inUse} {...form.register('perBranch')} />
      <Field label={t('common:description')}><Input {...form.register('description')} /></Field>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onDone}>{t('common:cancel')}</Button>
        <Button type="submit" loading={form.formState.isSubmitting}>{t('common:save')}</Button>
      </div>
    </form>
  );
}

export function NumberSeriesPage() {
  const { t, i18n } = useTranslation();
  // A seeded description (unchanged English default) shows in the current language; an edited one shows as entered.
  const seriesDescription = (s: Series) => {
    const key = `settings:seriesNames.${s.code}`;
    if (!i18n.exists(key)) return s.description;
    return !s.description || s.description === i18n.t(key, { lng: 'en' }) ? t(key) : s.description;
  };
  const can = useAuth((s) => s.can);
  const q = useQuery({ queryKey: ['number-series'], queryFn: () => api.get<Series[]>('/number-series') });
  const [editing, setEditing] = useState<Series | null>(null);
  return (
    <div>
      <PageHeader title={t('settings:numberSeries')} />
      <DataTable<Series>
        rows={q.data}
        loading={q.isLoading}
        rowKey={(s) => s.id}
        onRowClick={can('numberSeries.manage') ? setEditing : undefined}
        columns={[
          { key: 'code', header: t('common:code'), render: (s) => <span className="font-mono">{s.code}</span> },
          { key: 'desc', header: t('common:description'), render: (s) => seriesDescription(s) },
          { key: 'tpl', header: t('settings:template'), render: (s) => <span className="font-mono">{s.template}</span> },
          { key: 'reset', header: t('settings:resetYearly'), render: (s) => (s.resetYearly ? t('common:yes') : t('common:no')) },
          { key: 'branch', header: t('settings:perBranch'), render: (s) => (s.perBranch ? t('common:yes') : t('common:no')) },
          { key: 'last', header: t('settings:lastIssued'), align: 'right', render: (s) => s.counters.reduce((m, c) => Math.max(m, Number(c.lastValue)), 0) || '—' },
        ]}
      />
      <Modal open={!!editing} title={editing?.code ?? ''} onClose={() => setEditing(null)}>
        {editing && <SeriesForm s={editing} onDone={() => setEditing(null)} />}
      </Modal>
    </div>
  );
}
