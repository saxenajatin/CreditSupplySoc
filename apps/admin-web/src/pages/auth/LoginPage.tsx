import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { loginSchema } from '@cssl/shared-validation';
import { api, setAccessToken } from '../../lib/api';
import { useErrorText, useFmt, useSetupStatus } from '../../lib/hooks';
import { fieldError, useZodForm } from '../../lib/form';
import { useAuth } from '../../stores/auth';
import { Alert, Button, Field, Input } from '../../components/ui';
import { LanguageSwitcher } from '../../components/LanguageSwitcher';

export function LoginPage() {
  const { t } = useTranslation();
  // Development convenience only: values come from the git-ignored apps/admin-web/.env.development.local.
  // `import.meta.env.DEV` is false in production builds, so nothing is prefilled (or bundled) there.
  const devUser = import.meta.env.DEV ? (import.meta.env.VITE_DEV_LOGIN_USER ?? '') : '';
  const devPassword = import.meta.env.DEV ? (import.meta.env.VITE_DEV_LOGIN_PASSWORD ?? '') : '';
  const form = useZodForm(loginSchema, { username: devUser, password: devPassword, clientApp: 'admin-web' });
  const loadMe = useAuth((s) => s.loadMe);
  const errorText = useErrorText();
  const [error, setError] = useState<string | null>(null);
  const { data } = useSetupStatus();
  const fmt = useFmt();

  const onSubmit = form.handleSubmit(async (values) => {
    setError(null);
    try {
      const res = await api.post<{ accessToken: string }>('/auth/login', { ...values, clientApp: 'admin-web' });
      setAccessToken(res.accessToken);
      await loadMe();
    } catch (e) {
      setError(errorText(e));
    }
  });

  return (
    <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-brand-900 to-brand-600 p-4">
      <div className="w-full max-w-sm rounded-xl bg-white p-6 shadow-2xl">
        <div className="mb-4 flex justify-end"><LanguageSwitcher /></div>
        <h1 className="text-lg font-bold text-slate-900">{data?.society ? fmt.local(data.society.name, data.society.nameGu) : t('common:appName')}</h1>
        <p className="mb-5 text-sm text-slate-600">{t('auth:loginSubtitle')}</p>
        <form onSubmit={onSubmit} className="space-y-4" noValidate>
          {error && <Alert tone="error">{error}</Alert>}
          <Field label={t('auth:username')} error={fieldError(form, 'username')}>
            <Input autoComplete="username" autoFocus {...form.register('username')} />
          </Field>
          <Field label={t('auth:password')} error={fieldError(form, 'password')}>
            <Input type="password" autoComplete="current-password" {...form.register('password')} />
          </Field>
          <Button type="submit" className="w-full" loading={form.formState.isSubmitting}>
            {form.formState.isSubmitting ? t('auth:signingIn') : t('auth:signIn')}
          </Button>
        </form>
      </div>
    </div>
  );
}
