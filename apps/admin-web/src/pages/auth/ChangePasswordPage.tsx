import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import { changePasswordSchema } from '@cssl/shared-validation';
import { api } from '../../lib/api';
import { useErrorText } from '../../lib/hooks';
import { fieldError, useZodForm } from '../../lib/form';
import { useAuth } from '../../stores/auth';
import { Alert, Button, Card, Field, Input, useSuccess } from '../../components/ui';
import { LanguageSwitcher } from '../../components/LanguageSwitcher';

const schema = changePasswordSchema.extend({ confirmPassword: z.string() }).refine((v) => v.newPassword === v.confirmPassword, {
  message: 'auth:passwordsDoNotMatch',
  path: ['confirmPassword'],
});

export function ChangePasswordForm({ onDone }: { onDone?: () => void }) {
  const { t } = useTranslation();
  const form = useZodForm(schema, { currentPassword: '', newPassword: '', confirmPassword: '' });
  const errorText = useErrorText();
  const success = useSuccess();
  const [error, setError] = useState<string | null>(null);
  const onSubmit = form.handleSubmit(async (v) => {
    setError(null);
    try {
      await api.post('/auth/change-password', { currentPassword: v.currentPassword, newPassword: v.newPassword });
      success(t('auth:passwordChanged'));
      form.reset();
      onDone?.();
    } catch (e) {
      setError(errorText(e));
    }
  });
  return (
    <form onSubmit={onSubmit} className="space-y-4" noValidate>
      {error && <Alert tone="error">{error}</Alert>}
      <Field label={t('auth:currentPassword')} error={fieldError(form, 'currentPassword')}>
        <Input type="password" autoComplete="current-password" {...form.register('currentPassword')} />
      </Field>
      <Field label={t('auth:newPassword')} error={fieldError(form, 'newPassword')} hint={t('auth:passwordRules', { min: 10 })}>
        <Input type="password" autoComplete="new-password" {...form.register('newPassword')} />
      </Field>
      <Field label={t('auth:confirmPassword')} error={fieldError(form, 'confirmPassword')}>
        <Input type="password" autoComplete="new-password" {...form.register('confirmPassword')} />
      </Field>
      <Button type="submit" loading={form.formState.isSubmitting}>{t('auth:changePassword')}</Button>
    </form>
  );
}

export function ChangePasswordPage({ forced }: { forced?: boolean }) {
  const { t } = useTranslation();
  const { loadMe, logout } = useAuth();
  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-100 p-4">
      <div className="w-full max-w-md space-y-3">
        <div className="flex justify-between">
          <LanguageSwitcher />
          <Button variant="ghost" onClick={() => void logout()}>{t('auth:signOut')}</Button>
        </div>
        <Card title={t('auth:changePassword')}>
          {forced && <div className="mb-4"><Alert tone="warning">{t('auth:mustChangePassword')}</Alert></div>}
          <ChangePasswordForm onDone={() => void loadMe()} />
        </Card>
      </div>
    </div>
  );
}
