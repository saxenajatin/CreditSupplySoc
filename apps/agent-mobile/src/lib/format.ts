import { useTranslation } from 'react-i18next';
import { formatCurrency, formatDate, formatNumber, type DatePattern } from '@cssl/i18n';
import { useSetup } from './data';

/** Locale-aware display formatting (same rules as the admin web). Amounts stay strings — never floating point. */
export function useFmt() {
  const { i18n } = useTranslation();
  const setup = useSetup();
  const society = setup.data?.data.society;
  const lang: 'en' | 'gu' = i18n.language === 'gu' ? 'gu' : 'en';
  const numerals = society?.gujaratiNumerals ? ('gujr' as const) : ('latn' as const);
  const pattern = (society?.dateFormat ?? 'DD/MM/YYYY') as DatePattern;
  return {
    lang,
    society,
    money: (v: string | null | undefined) => (v === null || v === undefined || v === '' ? '—' : formatCurrency(v, { lang, numerals })),
    /** Counts are whole numbers by default; pass a scale for a decimal quantity. */
    num: (v: string | number | null | undefined, scale = 0) => (v === null || v === undefined ? '—' : formatNumber(String(v), { lang, numerals, scale })),
    date: (v: string | null | undefined) => (v ? formatDate(v, { lang, numerals, pattern }) : '—'),
    dateTime: (v: string | number | null | undefined) =>
      v === null || v === undefined ? '—' : formatDate(typeof v === 'number' ? new Date(v).toISOString() : v, { lang, numerals, pattern, withTime: true }),
    local: (en: string | null | undefined, gu: string | null | undefined) => (lang === 'gu' && gu ? gu : en ?? ''),
  };
}

/** Today in the device's local time zone as YYYY-MM-DD (the collection's value date). */
export function localToday(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
