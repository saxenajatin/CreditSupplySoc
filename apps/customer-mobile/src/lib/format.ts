import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { formatCurrency, formatDate, formatNumber, type DatePattern } from '@cssl/i18n';
import { api } from './api';

export interface SetupStatus {
  society: { name: string; nameGu: string | null; dateFormat: string; gujaratiNumerals: boolean; enabledLanguages: ('en' | 'gu')[] } | null;
}

/** Society name and display preferences (public, so the sign-in screens can show them too). */
export const useSetup = () => useQuery({ queryKey: ['setup'], queryFn: () => api.get<SetupStatus>('/setup/status'), staleTime: 3_600_000 });

/** Locale-aware display formatting (same rules as the admin web). Amounts stay strings — never floating point. */
export function useFmt() {
  const { i18n } = useTranslation();
  const setup = useSetup();
  const society = setup.data?.society;
  const lang: 'en' | 'gu' = i18n.language === 'gu' ? 'gu' : 'en';
  const numerals = society?.gujaratiNumerals ? ('gujr' as const) : ('latn' as const);
  const pattern = (society?.dateFormat ?? 'DD/MM/YYYY') as DatePattern;
  return {
    lang,
    society,
    money: (v: string | null | undefined) => (v === null || v === undefined || v === '' ? '—' : formatCurrency(v, { lang, numerals })),
    /** Counts by default (no decimals); pass a scale for rates and percentages. */
    num: (v: string | number | null | undefined, scale = 0) => (v === null || v === undefined ? '—' : formatNumber(String(v), { lang, numerals, scale })),
    pct: (v: string | null | undefined) => (v === null || v === undefined || v === '' ? '—' : `${formatNumber(v, { lang, numerals, scale: 2 })}%`),
    date: (v: string | null | undefined) => (v ? formatDate(v, { lang, numerals, pattern }) : '—'),
    dateTime: (v: string | null | undefined) => (v ? formatDate(v, { lang, numerals, pattern, withTime: true }) : '—'),
    local: (en: string | null | undefined, gu: string | null | undefined) => (lang === 'gu' && gu ? gu : en ?? ''),
  };
}
