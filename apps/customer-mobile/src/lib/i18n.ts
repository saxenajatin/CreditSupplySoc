import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { getLocales } from 'expo-localization';
import { NAMESPACES, resources } from '@cssl/i18n';
import { KEYS, secureGet, secureSet } from './secure';
import { api } from './api';

export type Lang = 'en' | 'gu';

void i18n.use(initReactI18next).init({
  resources,
  lng: getLocales()[0]?.languageCode === 'gu' ? 'gu' : 'en',
  ns: [...NAMESPACES],
  defaultNS: 'customer',
  // Rules §10: never show English inside the Gujarati UI; missing keys are caught by `npm run i18n:check`.
  fallbackLng: false,
  interpolation: { escapeValue: false },
  returnNull: false,
});

/** The saved choice wins over the phone's language. */
export async function restoreLanguage() {
  const saved = await secureGet(KEYS.language);
  if (saved === 'en' || saved === 'gu') await i18n.changeLanguage(saved);
}

/** Switch language; saved on the phone and, when signed in, on the user's profile (never signs out). */
export async function changeLanguage(lang: Lang, signedIn: boolean) {
  await secureSet(KEYS.language, lang);
  await i18n.changeLanguage(lang);
  if (signedIn) api.post('/auth/preferences', { preferredLanguage: lang }).catch(() => undefined);
}

export default i18n;
