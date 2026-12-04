import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import { zIsoDate, zOptionalText, zText } from '@cssl/shared-validation';
import { api } from '../../lib/api';
import { useErrorText } from '../../lib/hooks';
import { applyServerErrors, fieldError, useZodForm } from '../../lib/form';
import { useAuth } from '../../stores/auth';
import { Alert, Button, Card, Field, Input, Textarea, useSuccess } from '../../components/ui';
import { LanguageSwitcher } from '../../components/LanguageSwitcher';
import { SocietyFields, societyDefaults, societyFormSchema, toSocietyPayload } from './SocietyFields';

const schema = z.object({
  society: societyFormSchema,
  headOffice: z.object({ code: zText(20), name: zText(150), nameGu: zOptionalText(150), address: zOptionalText(1000) }),
  firstFinancialYearStart: zIsoDate,
});

export function SetupPage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const can = useAuth((s) => s.can);
  const logout = useAuth((s) => s.logout);
  const errorText = useErrorText();
  const success = useSuccess();
  const [error, setError] = useState<string | null>(null);
  const now = new Date();
  const fyYear = now.getMonth() + 1 >= 4 ? now.getFullYear() : now.getFullYear() - 1;
  const form = useZodForm(schema, {
    society: societyDefaults(),
    headOffice: { code: 'HO', name: '', nameGu: '', address: '' },
    firstFinancialYearStart: `${fyYear}-04-01`,
  });

  const onSubmit = form.handleSubmit(async (v) => {
    setError(null);
    try {
      await api.post('/setup', { ...v, society: toSocietyPayload(v.society) });
      success(t('settings:setupDone'));
      await qc.invalidateQueries({ queryKey: ['setup-status'] });
    } catch (e) {
      if (!applyServerErrors(form, e)) setError(errorText(e));
    }
  });

  return (
    <div className="min-h-screen bg-slate-100 p-4">
      <div className="mx-auto max-w-4xl space-y-4">
        <div className="flex items-center justify-between">
          <LanguageSwitcher />
          <Button variant="ghost" onClick={() => void logout()}>{t('auth:signOut')}</Button>
        </div>
        <Card title={t('settings:setupTitle')}>
          <p className="mb-4 text-sm text-slate-600">{t('settings:setupIntro')}</p>
          {!can('society.manage') && <Alert tone="warning">{t('errors:SOCIETY_NOT_CONFIGURED')}</Alert>}
          <form onSubmit={onSubmit} className="space-y-6" noValidate>
            {error && <Alert tone="error">{error}</Alert>}
            <SocietyFields form={form} prefix="society." disabled={!can('society.manage')} />
            <div>
              <h3 className="mb-3 font-semibold">{t('settings:headOffice')}</h3>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <Field label={t('settings:branchCode')} required error={fieldError(form, 'headOffice.code')}><Input className="uppercase" {...form.register('headOffice.code')} /></Field>
                <Field label={t('common:name')} required error={fieldError(form, 'headOffice.name')}><Input {...form.register('headOffice.name')} /></Field>
                <Field label={t('common:nameGu')} error={fieldError(form, 'headOffice.nameGu')}><Input lang="gu" {...form.register('headOffice.nameGu')} /></Field>
                <Field label={t('common:address')} error={fieldError(form, 'headOffice.address')}><Textarea {...form.register('headOffice.address')} /></Field>
                <Field label={t('settings:firstFyStart')} required error={fieldError(form, 'firstFinancialYearStart')}><Input type="date" {...form.register('firstFinancialYearStart')} /></Field>
              </div>
            </div>
            <Button type="submit" loading={form.formState.isSubmitting} disabled={!can('society.manage')}>{t('common:save')}</Button>
          </form>
        </Card>
      </div>
    </div>
  );
}
