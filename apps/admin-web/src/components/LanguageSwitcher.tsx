import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { useChangeLanguage, useSetupStatus } from '../lib/hooks';
import type { Lang } from '../lib/i18n';

/** Switch language instantly: no reload, no logout, unsaved form data stays in place. */
export function LanguageSwitcher({ compact }: { compact?: boolean }) {
  const { t, i18n } = useTranslation();
  const change = useChangeLanguage();
  const { data } = useSetupStatus();
  const enabled: Lang[] = data?.society?.enabledLanguages ?? ['en', 'gu'];
  if (enabled.length < 2) return null;
  const options: { lang: Lang; label: string }[] = [
    { lang: 'en', label: compact ? 'EN' : 'English' },
    { lang: 'gu', label: compact ? 'ગુ' : 'ગુજરાતી' },
  ];
  return (
    <div className="inline-flex rounded-md border border-slate-300 bg-white p-0.5" role="group" aria-label={t('common:language')}>
      {options.filter((o) => enabled.includes(o.lang)).map((o) => (
        <button key={o.lang} type="button" lang={o.lang} aria-pressed={i18n.language === o.lang} onClick={() => void change(o.lang)}
          className={clsx('rounded px-2.5 py-1 text-xs font-semibold', i18n.language === o.lang ? 'bg-brand-600 text-white' : 'text-slate-700 hover:bg-slate-100')}>
          {o.label}
        </button>
      ))}
    </div>
  );
}
