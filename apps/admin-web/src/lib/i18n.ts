import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { NAMESPACES, resources } from '@cssl/i18n';

export type Lang = 'en' | 'gu';
const STORAGE_KEY = 'cssl.lang';

export function storedLanguage(): Lang | null {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return v === 'en' || v === 'gu' ? v : null;
  } catch {
    return null;
  }
}

export function persistLanguage(lang: Lang) {
  try {
    localStorage.setItem(STORAGE_KEY, lang);
  } catch {
    /* storage unavailable: preference still applies for this session */
  }
}

void i18n.use(initReactI18next).init({
  resources,
  lng: storedLanguage() ?? 'en',
  ns: [...NAMESPACES],
  defaultNS: 'common',
  // Rules §10: never silently show English inside the Gujarati UI. Missing keys are caught by
  // `npm run i18n:check` at build time and reported loudly in development.
  fallbackLng: false,
  interpolation: { escapeValue: false },
  returnNull: false,
  saveMissing: import.meta.env.DEV,
  missingKeyHandler: (lngs, ns, key) => {
    console.error(`[i18n] Missing translation ${lngs.join(',')}:${ns}:${key}`);
  },
});

i18n.on('languageChanged', (lng) => {
  document.documentElement.lang = lng;
});
document.documentElement.lang = i18n.language;

export default i18n;
