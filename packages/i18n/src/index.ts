import terminology from '../terminology.json';
import enAccounting from '../locales/en/accounting.json';
import enApprovals from '../locales/en/approvals.json';
import enAuth from '../locales/en/auth.json';
import enCommon from '../locales/en/common.json';
import enDashboard from '../locales/en/dashboard.json';
import enDocuments from '../locales/en/documents.json';
import enErrors from '../locales/en/errors.json';
import enMembers from '../locales/en/members.json';
import enNav from '../locales/en/nav.json';
import enSettings from '../locales/en/settings.json';
import enUsers from '../locales/en/users.json';
import enValidation from '../locales/en/validation.json';
import guAccounting from '../locales/gu/accounting.json';
import guApprovals from '../locales/gu/approvals.json';
import guAuth from '../locales/gu/auth.json';
import guCommon from '../locales/gu/common.json';
import guDashboard from '../locales/gu/dashboard.json';
import guDocuments from '../locales/gu/documents.json';
import guErrors from '../locales/gu/errors.json';
import guMembers from '../locales/gu/members.json';
import guNav from '../locales/gu/nav.json';
import guSettings from '../locales/gu/settings.json';
import guUsers from '../locales/gu/users.json';
import guValidation from '../locales/gu/validation.json';

export * from './digits';
export * from './format';
export * from './translate';

export const SUPPORTED_LANGUAGES = ['en', 'gu'] as const;
export const DEFAULT_LANGUAGE = 'en';

export const NAMESPACES = [
  'common', 'auth', 'nav', 'dashboard', 'settings', 'users', 'approvals', 'accounting', 'members', 'errors', 'validation',
  'documents', 'terms',
] as const;
export type Namespace = (typeof NAMESPACES)[number];

type Terms = Record<string, { en: string; gu: string }>;
const termEntries = Object.entries(terminology as Terms);
/** The financial terminology dictionary exposed as the `terms` namespace (single source of truth). */
export const terms = {
  en: Object.fromEntries(termEntries.map(([k, v]) => [k, v.en])),
  gu: Object.fromEntries(termEntries.map(([k, v]) => [k, v.gu])),
};

export const resources = {
  en: {
    common: enCommon, auth: enAuth, nav: enNav, dashboard: enDashboard, settings: enSettings, users: enUsers,
    approvals: enApprovals, accounting: enAccounting, members: enMembers, errors: enErrors, validation: enValidation,
    documents: enDocuments, terms: terms.en,
  },
  gu: {
    common: guCommon, auth: guAuth, nav: guNav, dashboard: guDashboard, settings: guSettings, users: guUsers,
    approvals: guApprovals, accounting: guAccounting, members: guMembers, errors: guErrors, validation: guValidation,
    documents: guDocuments, terms: terms.gu,
  },
};
