import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useNotifyError } from '../../lib/hooks';
import { applyServerErrors, useZodForm } from '../../lib/form';
import { useAuth } from '../../stores/auth';
import { AuthImage, Button, Card, FileButton, PageHeader, Spinner, useSuccess } from '../../components/ui';
import { SocietyFields, societyDefaults, societyFormSchema, toSocietyPayload } from './SocietyFields';

export function SocietyProfilePage() {
  const { t } = useTranslation();
  const can = useAuth((s) => s.can);
  const qc = useQueryClient();
  const notifyError = useNotifyError();
  const success = useSuccess();
  const q = useQuery({ queryKey: ['society'], queryFn: () => api.get<Record<string, unknown>>('/society') });
  const form = useZodForm(societyFormSchema, societyDefaults());
  useEffect(() => {
    if (q.data) form.reset(societyDefaults(q.data));
  }, [q.data, form]);

  const onSubmit = form.handleSubmit(async (v) => {
    try {
      await api.put('/society', toSocietyPayload(v));
      success(t('common:savedSuccessfully'));
      await qc.invalidateQueries({ queryKey: ['society'] });
      await qc.invalidateQueries({ queryKey: ['setup-status'] });
    } catch (e) {
      if (!applyServerErrors(form, e)) notifyError(e);
    }
  });

  if (q.isLoading) return <Spinner />;
  const manage = can('society.manage');
  return (
    <div className="space-y-5">
      <PageHeader title={t('settings:societyProfile')} />
      <Card title={t('settings:logo')}>
        <div className="flex items-center gap-4">
          <AuthImage fileId={q.data?.logoFileId as string | null} alt={t('settings:logo')} className="h-20 w-20 rounded border object-contain" />
          {manage && (
            <FileButton label={t('settings:changeLogo')} accept="image/png,image/jpeg,image/webp" purpose="society-logo" onError={notifyError}
              onUploaded={async (f) => {
                try {
                  await api.put('/society/logo', { fileId: f.id });
                  await qc.invalidateQueries({ queryKey: ['society'] });
                  await qc.invalidateQueries({ queryKey: ['setup-status'] });
                  success(t('common:savedSuccessfully'));
                } catch (e) {
                  notifyError(e);
                }
              }} />
          )}
        </div>
      </Card>
      <Card>
        <form onSubmit={onSubmit} className="space-y-5" noValidate>
          <SocietyFields form={form} disabled={!manage} />
          {manage && <Button type="submit" loading={form.formState.isSubmitting}>{t('common:save')}</Button>}
        </form>
      </Card>
    </div>
  );
}
