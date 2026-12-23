import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { formatCurrency, formatDate, formatNumber, type DatePattern } from '@cssl/i18n';
import { api, ApiError } from './api';
import { persistLanguage, type Lang } from './i18n';
import { useAuth } from '../stores/auth';
import { useToasts } from '../stores/ui';

export interface SetupStatus {
  configured: boolean;
  society: {
    id: string;
    name: string;
    nameGu: string | null;
    shortName: string | null;
    defaultLanguage: Lang;
    enabledLanguages: Lang[];
    gujaratiNumerals: boolean;
    dateFormat: DatePattern;
    logoFileId: string | null;
  } | null;
}

export function useSetupStatus() {
  return useQuery({ queryKey: ['setup-status'], queryFn: () => api.get<SetupStatus>('/setup/status'), staleTime: 5 * 60_000 });
}

/** Locale-aware display formatting. Values stay strings end to end — never floating point. */
export function useFmt() {
  const { i18n } = useTranslation();
  const { data } = useSetupStatus();
  const lang = (i18n.language === 'gu' ? 'gu' : 'en') as Lang;
  const numerals = data?.society?.gujaratiNumerals ? ('gujr' as const) : ('latn' as const);
  const pattern = data?.society?.dateFormat ?? 'DD/MM/YYYY';
  return {
    lang,
    money: (v: string | null | undefined) => (v === null || v === undefined || v === '' ? '—' : formatCurrency(v, { lang, numerals })),
    num: (v: string | number | null | undefined, scale = 0) => (v === null || v === undefined ? '—' : formatNumber(String(v), { lang, numerals, scale })),
    date: (v: string | null | undefined) => (v ? formatDate(v, { lang, numerals, pattern }) : '—'),
    dateTime: (v: string | null | undefined) => (v ? formatDate(v, { lang, numerals, pattern, withTime: true }) : '—'),
    /** Prefer the Gujarati variant of a bilingual field in the Gujarati UI. */
    local: (en: string | null | undefined, gu: string | null | undefined) => (lang === 'gu' && gu ? gu : en ?? ''),
  };
}

/** Error params that carry money amounts (others, e.g. a nominee percentage total, are shown as sent). */
const MONEY_PARAMS = new Set(['available', 'minBalance', 'min', 'max', 'limit', 'book', 'physical']);

/** Translate an API error (code + params) into the current language. */
export function useErrorText() {
  const { t } = useTranslation();
  const fmt = useFmt();
  return (err: unknown) => {
    if (err instanceof ApiError) {
      const key = `errors:${err.code}`;
      // Money params arrive as strings with two decimals; show them in the user's money format.
      const params = Object.fromEntries(
        Object.entries(err.params ?? {}).map(([k, v]) => [k, MONEY_PARAMS.has(k) && typeof v === 'string' && /^-?\d+\.\d{2}$/.test(v) ? fmt.money(v) : v]),
      ) as Record<string, string>;
      const text = t(key, { ...params, defaultValue: t('errors:INTERNAL') });
      return err.status >= 500 && err.traceId ? `${text} (${t('common:traceId', { traceId: err.traceId })})` : text;
    }
    return t('errors:INTERNAL');
  };
}

export function useNotifyError() {
  const errorText = useErrorText();
  const push = useToasts((s) => s.push);
  return (err: unknown) => push('error', errorText(err));
}

export function useChangeLanguage() {
  const { i18n } = useTranslation();
  const authed = useAuth((s) => s.status === 'authenticated');
  return async (lang: Lang) => {
    persistLanguage(lang);
    await i18n.changeLanguage(lang);
    // Synchronise with the user's profile; switching never logs out or reloads the page.
    if (authed) {
      api.post('/auth/preferences', { preferredLanguage: lang })
        // Keep the signed-in profile in step, so screens that show the saved language (My profile) are not stale.
        .then(() => useAuth.setState((s) => (s.me ? { me: { ...s.me, user: { ...s.me.user, preferredLanguage: lang } } } : {})))
        .catch(() => undefined);
    }
  };
}

export interface Paged<T> {
  data: T[];
  page: number;
  pageSize: number;
  total: number;
}
