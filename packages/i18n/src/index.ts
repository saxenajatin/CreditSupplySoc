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
import enSavings from '../locales/en/savings.json';
import enRd from '../locales/en/rd.json';
import enFd from '../locales/en/fd.json';
import enLoans from '../locales/en/loans.json';
import enAgents from '../locales/en/agents.json';
import enMobile from '../locales/en/mobile.json';
import enSettings from '../locales/en/settings.json';
import enUsers from '../locales/en/users.json';
import enValidation from '../locales/en/validation.json';
import enServiceRequests from '../locales/en/serviceRequests.json';
import enCustomer from '../locales/en/customer.json';
import enReports from '../locales/en/reports.json';
import enCounter from '../locales/en/counter.json';
import guAccounting from '../locales/gu/accounting.json';
import guApprovals from '../locales/gu/approvals.json';
import guAuth from '../locales/gu/auth.json';
import guCommon from '../locales/gu/common.json';
import guDashboard from '../locales/gu/dashboard.json';
import guDocuments from '../locales/gu/documents.json';
import guErrors from '../locales/gu/errors.json';
import guMembers from '../locales/gu/members.json';
import guNav from '../locales/gu/nav.json';
import guSavings from '../locales/gu/savings.json';
import guRd from '../locales/gu/rd.json';
import guFd from '../locales/gu/fd.json';
import guLoans from '../locales/gu/loans.json';
import guAgents from '../locales/gu/agents.json';
import guMobile from '../locales/gu/mobile.json';
import guSettings from '../locales/gu/settings.json';
import guUsers from '../locales/gu/users.json';
import guValidation from '../locales/gu/validation.json';
import guServiceRequests from '../locales/gu/serviceRequests.json';
import guCustomer from '../locales/gu/customer.json';
import guReports from '../locales/gu/reports.json';
import guCounter from '../locales/gu/counter.json';

export * from './digits';
export * from './format';
export * from './translate';

export const SUPPORTED_LANGUAGES = ['en', 'gu'] as const;
export const DEFAULT_LANGUAGE = 'en';

export const NAMESPACES = [
  'common', 'auth', 'nav', 'dashboard', 'settings', 'users', 'approvals', 'accounting', 'members', 'errors', 'validation',
  'documents', 'terms', 'savings', 'rd', 'fd', 'loans', 'agents', 'mobile', 'serviceRequests', 'customer', 'reports', 'counter',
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
    documents: enDocuments, terms: terms.en, savings: enSavings, rd: enRd, fd: enFd, loans: enLoans, agents: enAgents, mobile: enMobile,
    serviceRequests: enServiceRequests, customer: enCustomer, reports: enReports, counter: enCounter,
  },
  gu: {
    common: guCommon, auth: guAuth, nav: guNav, dashboard: guDashboard, settings: guSettings, users: guUsers,
    approvals: guApprovals, accounting: guAccounting, members: guMembers, errors: guErrors, validation: guValidation,
    documents: guDocuments, terms: terms.gu, savings: guSavings, rd: guRd, fd: guFd, loans: guLoans, agents: guAgents, mobile: guMobile,
    serviceRequests: guServiceRequests, customer: guCustomer, reports: guReports, counter: guCounter,
  },
};
