import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { formatCurrency, formatDate } from '@cssl/i18n';
import { languageSettingsSchema } from '@cssl/shared-validation';
import { api } from '../../lib/api';
import { useNotifyError } from '../../lib/hooks';
import { applyServerErrors, fieldError, useZodForm } from '../../lib/form';
import { useAuth } from '../../stores/auth';
import { Alert, Button, Card, Checkbox, Field, PageHeader, Select, Spinner, useSuccess } from '../../components/ui';

export function LanguageSettingsPage() {
  const { t } = useTranslation();
  const can = useAuth((s) => s.can);
  const qc = useQueryClient();
  const notifyError = useNotifyError();
  const success = useSuccess();
  const q = useQuery({ queryKey: ['society'], queryFn: () => api.get<Record<string, unknown>>('/society') });
  const form = useZodForm(languageSettingsSchema, {});
  useEffect(() => {
    if (q.data) {
      form.reset({
        defaultLanguage: q.data.defaultLanguage, enabledLanguages: q.data.enabledLanguages, gujaratiNumerals: q.data.gujaratiNumerals,
        documentLanguage: q.data.documentLanguage, notificationLanguage: q.data.notificationLanguage, reportLanguage: q.data.reportLanguage,
      });
    }
  }, [q.data, form]);

  const enabled: string[] = form.watch('enabledLanguages') ?? [];
  const numerals = form.watch('gujaratiNumerals');
  const toggle = (lang: string, on: boolean) =>
    form.setValue('enabledLanguages', on ? [...new Set([...enabled, lang])] : enabled.filter((l) => l !== lang), { shouldDirty: true });

  const onSubmit = form.handleSubmit(async (v) => {
    try {
      await api.put('/society/languages', v);
      success(t('common:savedSuccessfully'));
      await qc.invalidateQueries({ queryKey: ['society'] });
      await qc.invalidateQueries({ queryKey: ['setup-status'] });
    } catch (e) {
      if (!applyServerErrors(form, e)) notifyError(e);
    }
  });

  if (q.isLoading) return <Spinner />;
  const manage = can('society.manage');
  const docOptions = (['en', 'gu', 'en+gu'] as const).map((l) => <option key={l} value={l}>{t(`settings:docLang.${l}`)}</option>);
  return (
    <div className="space-y-5">
      <PageHeader title={t('settings:languageSettings')} />
      <Alert>{t('settings:languageNote')}</Alert>
      <Card>
        <form onSubmit={onSubmit} className="grid max-w-2xl grid-cols-1 gap-4" noValidate>
          <fieldset disabled={!manage} className="contents">
            <Field label={t('settings:enabledLanguages')} error={fieldError(form, 'enabledLanguages')}>
              <div className="flex gap-6 pt-1">
                <Checkbox label={t('common:english')} checked={enabled.includes('en')} onChange={(e) => toggle('en', e.target.checked)} />
                <Checkbox label={t('common:gujarati')} checked={enabled.includes('gu')} onChange={(e) => toggle('gu', e.target.checked)} />
              </div>
            </Field>
            <Field label={t('settings:defaultLanguage')} error={fieldError(form, 'defaultLanguage')}>
              <Select {...form.register('defaultLanguage')}><option value="en">{t('common:english')}</option><option value="gu">{t('common:gujarati')}</option></Select>
            </Field>
            <Checkbox label={t('settings:gujaratiNumerals')} {...form.register('gujaratiNumerals')} />
            <Field label={t('settings:documentLanguage')}><Select {...form.register('documentLanguage')}>{docOptions}</Select></Field>
            <Field label={t('settings:reportLanguage')}><Select {...form.register('reportLanguage')}>{docOptions}</Select></Field>
            <Field label={t('settings:notificationLanguage')}>
              <Select {...form.register('notificationLanguage')}><option value="en">{t('common:english')}</option><option value="gu">{t('common:gujarati')}</option></Select>
            </Field>
          </fieldset>
          <Card title={t('settings:preview')}>
            <p className="text-sm" lang="gu">
              {t('settings:previewSample', {
                lng: 'gu',
                amount: formatCurrency('1234567.50', { lang: 'gu', numerals: numerals ? 'gujr' : 'latn' }),
                date: formatDate('2026-03-31', { lang: 'gu', numerals: numerals ? 'gujr' : 'latn', pattern: 'DD MMM YYYY' }),
              })}
            </p>
            <p className="text-sm">{t('settings:previewSample', { lng: 'en', amount: formatCurrency('1234567.50', { lang: 'en' }), date: formatDate('2026-03-31', { lang: 'en', pattern: 'DD MMM YYYY' }) })}</p>
          </Card>
          {manage && <div><Button type="submit" loading={form.formState.isSubmitting}>{t('common:save')}</Button></div>}
        </form>
      </Card>
    </div>
  );
}
