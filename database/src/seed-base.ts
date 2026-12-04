/**
 * BASE seed — production safe. Structure only: permissions, roles, chart-of-accounts TEMPLATE,
 * accounting mappings, number series and workflow defaults. No members, balances or rates.
 * Idempotent: existing rows (possibly customised by the society) are never overwritten.
 */
import type { PrismaClient } from '@prisma/client';
import { DEFAULT_ROLE_GRANTS, PERMISSIONS, ROLE_CODES } from '@cssl/shared-types';
import { toDbDate } from './dates';

const ROLE_NAMES: Record<string, [string, string]> = {
  SUPER_ADMIN: ['Super Admin', 'સુપર એડમિન'],
  SOCIETY_ADMIN: ['Society Admin', 'મંડળી એડમિન'],
  BRANCH_MANAGER: ['Branch Manager', 'શાખા મેનેજર'],
  ACCOUNTANT: ['Accountant', 'એકાઉન્ટન્ટ'],
  LOAN_OFFICER: ['Loan Officer', 'લોન અધિકારી'],
  DEPOSIT_OFFICER: ['Deposit Officer', 'થાપણ અધિકારી'],
  COLLECTION_MANAGER: ['Collection Manager', 'વસૂલાત મેનેજર'],
  FIELD_AGENT: ['Field Agent', 'ફિલ્ડ એજન્ટ'],
  AUDITOR: ['Auditor', 'ઓડિટર'],
  CUSTOMER: ['Customer / Member', 'ગ્રાહક / સભ્ય'],
};

type Nature = 'ASSET' | 'LIABILITY' | 'EQUITY' | 'INCOME' | 'EXPENSE';

/** Chart-of-accounts TEMPLATE. Must be reviewed and adapted by the society's accountant. */
export const COA_GROUPS: { code: string; name: string; gu: string; nature: Nature; parent?: string; sort: number; cashFlow?: 'INVESTING' | 'FINANCING' }[] = [
  { code: 'EQ', name: 'Owned Funds', gu: 'સ્વભંડોળ', nature: 'EQUITY', sort: 10, cashFlow: 'FINANCING' },
  { code: 'EQ_SHARE', name: 'Share Capital', gu: 'શેર મૂડી', nature: 'EQUITY', parent: 'EQ', sort: 11, cashFlow: 'FINANCING' },
  { code: 'EQ_RESERVE', name: 'Reserves and Funds', gu: 'અનામત અને ફંડ', nature: 'EQUITY', parent: 'EQ', sort: 12, cashFlow: 'FINANCING' },
  { code: 'LI', name: 'Liabilities', gu: 'જવાબદારીઓ', nature: 'LIABILITY', sort: 20 },
  { code: 'LI_DEPOSITS', name: 'Deposits', gu: 'થાપણો', nature: 'LIABILITY', parent: 'LI', sort: 21 },
  { code: 'LI_CURRENT', name: 'Current Liabilities and Provisions', gu: 'ચાલુ જવાબદારીઓ અને જોગવાઈઓ', nature: 'LIABILITY', parent: 'LI', sort: 22 },
  { code: 'AS', name: 'Assets', gu: 'મિલકતો', nature: 'ASSET', sort: 30 },
  { code: 'AS_CASH', name: 'Cash in Hand', gu: 'હાથ પરની રોકડ', nature: 'ASSET', parent: 'AS', sort: 31 },
  { code: 'AS_BANK', name: 'Bank Balances', gu: 'બેંક બેલેન્સ', nature: 'ASSET', parent: 'AS', sort: 32 },
  { code: 'AS_LOANS', name: 'Loans and Advances', gu: 'લોન અને ધિરાણ', nature: 'ASSET', parent: 'AS', sort: 33 },
  { code: 'AS_INVEST', name: 'Investments', gu: 'રોકાણો', nature: 'ASSET', parent: 'AS', sort: 34, cashFlow: 'INVESTING' },
  { code: 'AS_CURRENT', name: 'Current Assets', gu: 'ચાલુ મિલકતો', nature: 'ASSET', parent: 'AS', sort: 35 },
  { code: 'AS_FIXED', name: 'Fixed Assets', gu: 'સ્થાયી મિલકતો', nature: 'ASSET', parent: 'AS', sort: 36, cashFlow: 'INVESTING' },
  { code: 'AS_STOCK', name: 'Stock-in-Trade', gu: 'માલ સ્ટોક', nature: 'ASSET', parent: 'AS', sort: 37 },
  { code: 'IN', name: 'Income', gu: 'આવક', nature: 'INCOME', sort: 40 },
  { code: 'IN_INTEREST', name: 'Interest Income', gu: 'વ્યાજ આવક', nature: 'INCOME', parent: 'IN', sort: 41 },
  { code: 'IN_FEES', name: 'Fees and Charges', gu: 'ફી અને ચાર્જિસ', nature: 'INCOME', parent: 'IN', sort: 42 },
  { code: 'IN_OTHER', name: 'Other Income', gu: 'અન્ય આવક', nature: 'INCOME', parent: 'IN', sort: 43 },
  { code: 'EX', name: 'Expenditure', gu: 'ખર્ચ', nature: 'EXPENSE', sort: 50 },
  { code: 'EX_INTEREST', name: 'Interest on Deposits', gu: 'થાપણો પર વ્યાજ', nature: 'EXPENSE', parent: 'EX', sort: 51 },
  { code: 'EX_STAFF', name: 'Staff Expenses', gu: 'કર્મચારી ખર્ચ', nature: 'EXPENSE', parent: 'EX', sort: 52 },
  { code: 'EX_COMMISSION', name: 'Commission', gu: 'કમિશન', nature: 'EXPENSE', parent: 'EX', sort: 53 },
  { code: 'EX_ADMIN', name: 'Administrative Expenses', gu: 'વહીવટી ખર્ચ', nature: 'EXPENSE', parent: 'EX', sort: 54 },
];

export const COA_ACCOUNTS: {
  code: string; name: string; gu: string; group: string; isCash?: boolean; manual?: boolean;
}[] = [
  { code: '1001', name: 'Cash in Hand', gu: 'હાથ પરની રોકડ', group: 'AS_CASH', isCash: true, manual: true },
  { code: '3001', name: 'Share Capital', gu: 'શેર મૂડી', group: 'EQ_SHARE', manual: false },
  { code: '3101', name: 'Reserve Fund', gu: 'અનામત ફંડ', group: 'EQ_RESERVE', manual: true },
  { code: '3201', name: 'Surplus / Deficit (Profit and Loss Account)', gu: 'નફો / નુકસાન (નફા-નુકસાન ખાતું)', group: 'EQ_RESERVE', manual: true },
  { code: '2901', name: 'Suspense Account', gu: 'સસ્પેન્સ ખાતું', group: 'LI_CURRENT', manual: true },
  { code: '4101', name: 'Admission Fee Income', gu: 'પ્રવેશ ફી આવક', group: 'IN_FEES', manual: false },
  { code: '4102', name: 'Membership Fee Income', gu: 'સભ્યપદ ફી આવક', group: 'IN_FEES', manual: false },
  { code: '2101', name: 'Savings Deposits', gu: 'બચત થાપણો', group: 'LI_DEPOSITS', manual: false },
  { code: '5101', name: 'Interest on Savings Deposits', gu: 'બચત થાપણો પર વ્યાજ', group: 'EX_INTEREST', manual: false },
  { code: '2102', name: 'Recurring Deposits', gu: 'રિકરિંગ થાપણો', group: 'LI_DEPOSITS', manual: false },
  { code: '5102', name: 'Interest on Recurring Deposits', gu: 'રિકરિંગ થાપણો પર વ્યાજ', group: 'EX_INTEREST', manual: false },
  { code: '4103', name: 'RD Late Fee Income', gu: 'આરડી વિલંબ ફી આવક', group: 'IN_FEES', manual: false },
  { code: '4104', name: 'RD Premature Closure Penalty', gu: 'આરડી સમય પહેલાં બંધ કરવાનો દંડ', group: 'IN_FEES', manual: false },
  { code: '2103', name: 'Fixed Deposits', gu: 'ફિક્સ્ડ થાપણો', group: 'LI_DEPOSITS', manual: false },
  { code: '2104', name: 'FD Interest Payable', gu: 'ફિક્સ્ડ થાપણ પર ચૂકવવાપાત્ર વ્યાજ', group: 'LI_CURRENT', manual: false },
  { code: '2201', name: 'TDS Payable', gu: 'ટીડીએસ ચૂકવવાપાત્ર', group: 'LI_CURRENT', manual: true },
  { code: '5103', name: 'Interest on Fixed Deposits', gu: 'ફિક્સ્ડ થાપણો પર વ્યાજ', group: 'EX_INTEREST', manual: false },
  { code: '1201', name: 'Loans to Members', gu: 'સભ્યોને લોન', group: 'AS_LOANS', manual: false },
  { code: '2105', name: 'Loan Repayment Advance', gu: 'લોન હપ્તાની અગાઉથી રકમ', group: 'LI_CURRENT', manual: false },
  { code: '2202', name: 'GST Payable', gu: 'જીએસટી ચૂકવવાપાત્ર', group: 'LI_CURRENT', manual: true },
  { code: '4201', name: 'Interest on Loans', gu: 'લોન પર વ્યાજ', group: 'IN_INTEREST', manual: false },
  { code: '4202', name: 'Penal Interest on Loans', gu: 'લોન પર દંડનીય વ્યાજ', group: 'IN_INTEREST', manual: false },
  { code: '4105', name: 'Loan Processing Fees', gu: 'લોન પ્રોસેસિંગ ફી', group: 'IN_FEES', manual: false },
  { code: '4106', name: 'Loan Charges Recovered', gu: 'લોન ચાર્જ વસૂલાત', group: 'IN_FEES', manual: false },
  { code: '4107', name: 'Loan Foreclosure Charges', gu: 'લોન વહેલી બંધ કરવાનો ચાર્જ', group: 'IN_FEES', manual: false },
  { code: '5901', name: 'Rounding Off', gu: 'રાઉન્ડ ઓફ', group: 'EX_ADMIN', manual: true },
  { code: '1301', name: 'Agent Collection Clearing', gu: 'એજન્ટ વસૂલાત ક્લિયરિંગ', group: 'AS_CURRENT', manual: false },
  { code: '1302', name: 'Agent Cash Shortage Recoverable', gu: 'એજન્ટ રોકડ ઘટ વસૂલવાપાત્ર', group: 'AS_CURRENT', manual: false },
  { code: '2301', name: 'Agent Cash Excess Payable', gu: 'એજન્ટ રોકડ વધારો ચૂકવવાપાત્ર', group: 'LI_CURRENT', manual: true },
  { code: '2302', name: 'Agent Commission Payable', gu: 'એજન્ટ કમિશન ચૂકવવાપાત્ર', group: 'LI_CURRENT', manual: false },
  { code: '5201', name: 'Agent Commission', gu: 'એજન્ટ કમિશન', group: 'EX_COMMISSION', manual: false },
];

export const DEFAULT_MAPPINGS: { event: string; component: string; account: string }[] = [
  { event: 'SETTLEMENT', component: 'CASH', account: '1001' },
  { event: 'MEMBER_ADMISSION', component: 'SHARE_CAPITAL', account: '3001' },
  { event: 'MEMBER_ADMISSION', component: 'ADMISSION_FEE', account: '4101' },
  { event: 'MEMBER_ADMISSION', component: 'MEMBERSHIP_FEE', account: '4102' },
  { event: 'SHARE_ADDITIONAL', component: 'SHARE_CAPITAL', account: '3001' },
  { event: 'SHARE_REFUND', component: 'SHARE_CAPITAL', account: '3001' },
  { event: 'SAVINGS_DEPOSIT', component: 'SAVINGS_DEPOSIT', account: '2101' },
  { event: 'SAVINGS_WITHDRAWAL', component: 'SAVINGS_DEPOSIT', account: '2101' },
  { event: 'SAVINGS_INTEREST', component: 'SAVINGS_DEPOSIT', account: '2101' },
  { event: 'SAVINGS_INTEREST', component: 'INTEREST_EXPENSE', account: '5101' },
  { event: 'SAVINGS_CLOSURE', component: 'SAVINGS_DEPOSIT', account: '2101' },
  { event: 'RD_COLLECTION', component: 'RD_DEPOSIT', account: '2102' },
  { event: 'RD_COLLECTION', component: 'RD_LATE_FEE', account: '4103' },
  { event: 'RD_INTEREST', component: 'RD_DEPOSIT', account: '2102' },
  { event: 'RD_INTEREST', component: 'INTEREST_EXPENSE', account: '5102' },
  { event: 'RD_CLOSURE', component: 'RD_DEPOSIT', account: '2102' },
  { event: 'RD_CLOSURE', component: 'RD_LATE_FEE', account: '4103' },
  { event: 'RD_CLOSURE', component: 'RD_PENALTY', account: '4104' },
  { event: 'FD_DEPOSIT', component: 'FD_DEPOSIT', account: '2103' },
  { event: 'FD_INTEREST', component: 'FD_DEPOSIT', account: '2103' },
  { event: 'FD_INTEREST', component: 'FD_INTEREST_PAYABLE', account: '2104' },
  { event: 'FD_INTEREST', component: 'INTEREST_EXPENSE', account: '5103' },
  { event: 'FD_INTEREST', component: 'TDS_PAYABLE', account: '2201' },
  { event: 'FD_INTEREST_PAYMENT', component: 'FD_INTEREST_PAYABLE', account: '2104' },
  { event: 'FD_CLOSURE', component: 'FD_DEPOSIT', account: '2103' },
  { event: 'FD_CLOSURE', component: 'FD_INTEREST_PAYABLE', account: '2104' },
  // Excess interest recovered on premature closure reduces the interest expense.
  { event: 'FD_CLOSURE', component: 'INTEREST_RECOVERY', account: '5103' },
  { event: 'LOAN_DISBURSEMENT', component: 'LOAN_PRINCIPAL', account: '1201' },
  { event: 'LOAN_DISBURSEMENT', component: 'PROCESSING_FEE', account: '4105' },
  { event: 'LOAN_DISBURSEMENT', component: 'FEE_TAX', account: '2202' },
  { event: 'LOAN_REPAYMENT', component: 'LOAN_PRINCIPAL', account: '1201' },
  { event: 'LOAN_REPAYMENT', component: 'LOAN_INTEREST', account: '4201' },
  { event: 'LOAN_REPAYMENT', component: 'LOAN_PENAL', account: '4202' },
  { event: 'LOAN_REPAYMENT', component: 'LOAN_CHARGES', account: '4106' },
  { event: 'LOAN_REPAYMENT', component: 'LOAN_ADVANCE', account: '2105' },
  { event: 'LOAN_ADVANCE_ADJUSTMENT', component: 'LOAN_ADVANCE', account: '2105' },
  { event: 'LOAN_ADVANCE_ADJUSTMENT', component: 'LOAN_PRINCIPAL', account: '1201' },
  { event: 'LOAN_ADVANCE_ADJUSTMENT', component: 'LOAN_INTEREST', account: '4201' },
  { event: 'LOAN_FORECLOSURE', component: 'LOAN_PRINCIPAL', account: '1201' },
  { event: 'LOAN_FORECLOSURE', component: 'LOAN_INTEREST', account: '4201' },
  { event: 'LOAN_FORECLOSURE', component: 'LOAN_PENAL', account: '4202' },
  { event: 'LOAN_FORECLOSURE', component: 'LOAN_CHARGES', account: '4106' },
  { event: 'LOAN_FORECLOSURE', component: 'LOAN_ADVANCE', account: '2105' },
  { event: 'LOAN_FORECLOSURE', component: 'FORECLOSURE_CHARGE', account: '4107' },
  { event: 'LOAN_FORECLOSURE', component: 'FEE_TAX', account: '2202' },
  { event: 'AGENT_COLLECTION', component: 'AGENT_CLEARING', account: '1301' },
  { event: 'AGENT_SETTLEMENT', component: 'AGENT_CLEARING', account: '1301' },
  { event: 'AGENT_SETTLEMENT', component: 'AGENT_SHORTAGE', account: '1302' },
  { event: 'AGENT_SETTLEMENT', component: 'AGENT_EXCESS', account: '2301' },
  { event: 'AGENT_COMMISSION', component: 'COMMISSION_EXPENSE', account: '5201' },
  { event: 'AGENT_COMMISSION', component: 'COMMISSION_PAYABLE', account: '2302' },
  { event: 'AGENT_COMMISSION_PAYMENT', component: 'COMMISSION_PAYABLE', account: '2302' },
  { event: 'AGENT_COMMISSION_PAYMENT', component: 'AGENT_SHORTAGE', account: '1302' },
  { event: 'FY_CLOSING', component: 'SURPLUS', account: '3201' },
];

export const DEFAULT_NUMBER_SERIES = [
  { code: 'VOUCHER', template: '{BRANCH}/{FY}/V{SEQ:6}', reset_yearly: true, per_branch: true, description: 'Accounting voucher number' },
  { code: 'RECEIPT', template: '{BRANCH}/{FY}/R{SEQ:7}', reset_yearly: true, per_branch: true, description: 'Receipt number' },
  { code: 'MEMBER_APPLICATION', template: 'APP/{FY}/{SEQ:6}', reset_yearly: true, per_branch: false, description: 'Membership application number' },
  { code: 'MEMBER_NO', template: 'M{SEQ:6}', reset_yearly: false, per_branch: false, description: 'Member number' },
  { code: 'SHARE_CERTIFICATE', template: 'SC{SEQ:6}', reset_yearly: false, per_branch: false, description: 'Share certificate number' },
  { code: 'SAVINGS_ACCOUNT', template: '{BRANCH}/SB/{SEQ:6}', reset_yearly: false, per_branch: true, description: 'Savings account number' },
  { code: 'RD_ACCOUNT', template: '{BRANCH}/RD/{SEQ:6}', reset_yearly: false, per_branch: true, description: 'Recurring deposit account number' },
  { code: 'FD_ACCOUNT', template: '{BRANCH}/FD/{SEQ:6}', reset_yearly: false, per_branch: true, description: 'Fixed deposit account (receipt) number' },
  { code: 'LOAN_APPLICATION', template: 'LA/{FY}/{SEQ:6}', reset_yearly: true, per_branch: false, description: 'Loan application number' },
  { code: 'LOAN_ACCOUNT', template: '{BRANCH}/LN/{SEQ:6}', reset_yearly: false, per_branch: true, description: 'Loan account number' },
  { code: 'AGENT_CODE', template: '{BRANCH}/AG/{SEQ:4}', reset_yearly: false, per_branch: true, description: 'Agent code' },
  { code: 'AGENT_RECEIPT', template: '{BRANCH}/{FY}/AR{SEQ:7}', reset_yearly: true, per_branch: true, description: 'Agent collection receipt number' },
  { code: 'AGENT_SETTLEMENT', template: '{BRANCH}/{FY}/ST{SEQ:6}', reset_yearly: true, per_branch: true, description: 'Agent settlement number' },
  { code: 'MANUAL_VOUCHER', template: '{BRANCH}/{FY}/MV{SEQ:6}', reset_yearly: true, per_branch: true, description: 'Manual voucher request number' },
  { code: 'SERVICE_REQUEST', template: '{BRANCH}/{FY}/SR{SEQ:6}', reset_yearly: true, per_branch: true, description: 'Customer service request number' },
];

/** Workflow defaults (not financial rates). Editable in Admin → Settings. */
export const DEFAULT_SETTINGS: { key: string; value: unknown }[] = [
  {
    key: 'approval.policies',
    value: {
      MEMBER_ADMISSION: { enabled: true, tiers: [{ minAmount: '0', levels: 1 }] },
      MEMBER_STATUS_CHANGE: { enabled: true, tiers: [{ minAmount: '0', levels: 1 }] },
      SHARE_ADDITIONAL: { enabled: true, tiers: [{ minAmount: '0', levels: 1 }] },
      SHARE_REFUND: { enabled: true, tiers: [{ minAmount: '0', levels: 1 }] },
      VOUCHER_REVERSAL: { enabled: true, tiers: [{ minAmount: '0', levels: 1 }] },
      SAVINGS_ACCOUNT_OPENING: { enabled: true, tiers: [{ minAmount: '0', levels: 1 }] },
      SAVINGS_WITHDRAWAL: { enabled: true, tiers: [{ minAmount: '0', levels: 1 }] },
      SAVINGS_STATUS_CHANGE: { enabled: true, tiers: [{ minAmount: '0', levels: 1 }] },
      SAVINGS_CLOSURE: { enabled: true, tiers: [{ minAmount: '0', levels: 1 }] },
      RD_ACCOUNT_OPENING: { enabled: true, tiers: [{ minAmount: '0', levels: 1 }] },
      RD_CLOSURE: { enabled: true, tiers: [{ minAmount: '0', levels: 1 }] },
      FD_ACCOUNT_OPENING: { enabled: true, tiers: [{ minAmount: '0', levels: 1 }] },
      FD_CLOSURE: { enabled: true, tiers: [{ minAmount: '0', levels: 1 }] },
      LOAN_SANCTION: { enabled: true, tiers: [{ minAmount: '0', levels: 1 }] },
      LOAN_DISBURSEMENT: { enabled: true, tiers: [{ minAmount: '0', levels: 1 }] },
      LOAN_FORECLOSURE: { enabled: true, tiers: [{ minAmount: '0', levels: 1 }] },
      AGENT_SETTLEMENT: { enabled: true, tiers: [{ minAmount: '0', levels: 1 }] },
      AGENT_COMMISSION: { enabled: true, tiers: [{ minAmount: '0', levels: 1 }] },
      MANUAL_VOUCHER: { enabled: true, tiers: [{ minAmount: '0', levels: 1 }] },
      FY_CLOSING: { enabled: true, tiers: [{ minAmount: '0', levels: 1 }] },
    },
  },
  // Products needing specific legal authorization stay off until the society enables them (rules §14).
  { key: 'loan.features', value: { goldLoansEnabled: false, collateralLoansEnabled: false } },
  { key: 'agent.features', value: { digitalCollectionsEnabled: false } },
  // Customer app: a phone stays signed in for 30 idle days (90 at most); members may change nominees and photo themselves.
  { key: 'customer.app', value: { sessionIdleDays: 30, sessionMaxDays: 90, nomineeSelfService: true, photoSelfService: true } },
  {
    // Configurable template, subject to review by the society's auditor.
    key: 'loan.classification',
    value: {
      buckets: [
        { code: 'STANDARD', label: 'Standard', labelGu: 'સ્ટાન્ડર્ડ', minDpd: 0, npa: false },
        { code: 'OVERDUE', label: 'Overdue', labelGu: 'મુદત વીતી', minDpd: 1, npa: false },
        { code: 'NPA', label: 'Non-performing', labelGu: 'બિન-કાર્યક્ષમ', minDpd: 91, npa: true },
      ],
    },
  },
  {
    key: 'security.policy',
    value: {
      passwordMinLength: 10,
      passwordRequireMixed: true,
      passwordHistory: 3,
      passwordExpiryDays: 90,
      maxFailedLogins: 5,
      lockMinutes: 30,
      sessionIdleMinutes: 30,
    },
  },
];

export async function seedBase(prisma: PrismaClient, log: (m: string) => void = () => undefined) {
  // Permissions (catalogue is code-defined; upsert keeps metadata current).
  const existingCodes = new Set((await prisma.permission.findMany({ select: { code: true } })).map((p) => p.code));
  for (const p of PERMISSIONS) {
    await prisma.permission.upsert({
      where: { code: p.code },
      create: { code: p.code, module: p.module, action: p.action, is_write: p.write, amount_scoped: !!p.amountScoped },
      update: { module: p.module, action: p.action, is_write: p.write, amount_scoped: !!p.amountScoped },
    });
  }
  const perms = new Map((await prisma.permission.findMany()).map((p) => [p.code, p.id]));
  const addedCodes = new Set(existingCodes.size === 0 ? [] : PERMISSIONS.map((p) => p.code).filter((c) => !existingCodes.has(c)));
  log(`permissions: ${perms.size} (${addedCodes.size} new)`);

  // Roles: created once with default grants; afterwards owned by the society. Permissions introduced by a
  // later release are granted to the system roles that have them by default (existing grants are untouched).
  for (const code of ROLE_CODES) {
    const def = DEFAULT_ROLE_GRANTS[code];
    const exists = await prisma.role.findUnique({ where: { code } });
    if (exists) {
      const newGrants = def.grants.filter((g) => addedCodes.has(g.code));
      if (exists.is_system && newGrants.length) {
        await prisma.rolePermission.createMany({
          data: newGrants.map((g) => ({ role_id: exists.id, permission_id: perms.get(g.code)!, approval_level: g.approvalLevel ?? null })),
          skipDuplicates: true,
        });
        log(`role ${code}: granted ${newGrants.length} new permission(s)`);
      }
      continue;
    }
    await prisma.role.create({
      data: {
        code,
        name: ROLE_NAMES[code][0],
        name_gu: ROLE_NAMES[code][1],
        is_system: true,
        is_read_only: def.readOnly,
        permissions: {
          create: def.grants.map((g) => ({ permission_id: perms.get(g.code)!, approval_level: g.approvalLevel ?? null })),
        },
      },
    });
    log(`role created: ${code}`);
  }

  // Chart of accounts template. A new chart gets every template account; an existing chart only gets the
  // accounts needed by default mappings that a newer release introduced and that are not mapped yet.
  const emptyChart = (await prisma.accountGroup.count()) === 0;
  const groupId = async (code: string): Promise<string> => {
    const found = await prisma.accountGroup.findUnique({ where: { code } });
    if (found) return found.id;
    const g = COA_GROUPS.find((x) => x.code === code)!;
    const parentId = g.parent ? await groupId(g.parent) : null;
    const row = await prisma.accountGroup.create({
      data: {
        code: g.code, name: g.name, name_gu: g.gu, nature: g.nature, sort_order: g.sort, is_system: true, parent_id: parentId,
        cash_flow_category: g.cashFlow ?? 'OPERATING',
      },
    });
    return row.id;
  };
  const accountId = async (code: string): Promise<string> => {
    const found = await prisma.ledgerAccount.findUnique({ where: { code } });
    if (found) return found.id;
    const a = COA_ACCOUNTS.find((x) => x.code === code)!;
    const nature = COA_GROUPS.find((g) => g.code === a.group)!.nature;
    const row = await prisma.ledgerAccount.create({
      data: {
        code: a.code, name: a.name, name_gu: a.gu, group_id: await groupId(a.group), nature,
        is_system: true, is_cash: !!a.isCash, allow_manual_posting: a.manual ?? true,
      },
    });
    log(`account created: ${a.code} ${a.name}`);
    return row.id;
  };
  if (emptyChart) {
    for (const g of COA_GROUPS) await groupId(g.code);
    for (const a of COA_ACCOUNTS) await accountId(a.code);
  }
  for (const m of DEFAULT_MAPPINGS) {
    const mapped = await prisma.accountingMapping.findFirst({ where: { event_code: m.event, component: m.component, scheme_key: '*' } });
    if (mapped) continue;
    await prisma.accountingMapping.create({
      data: { event_code: m.event, component: m.component, account_id: await accountId(m.account), effective_from: toDbDate('2000-01-01') },
    });
    log(`mapping created: ${m.event}/${m.component} -> ${m.account}`);
  }

  for (const s of DEFAULT_NUMBER_SERIES) {
    const exists = await prisma.numberSeries.findUnique({ where: { code_scope_key: { code: s.code, scope_key: '*' } } });
    if (!exists) await prisma.numberSeries.create({ data: { ...s, scope_key: '*' } });
  }

  for (const s of DEFAULT_SETTINGS) {
    const exists = await prisma.systemSetting.findFirst({ where: { key: s.key, scope_key: '*' } });
    if (!exists) {
      await prisma.systemSetting.create({
        data: { key: s.key, scope_key: '*', value: s.value as object, effective_from: toDbDate('2000-01-01'), remarks: 'Base seed default' },
      });
    }
  }
  log('base seed complete');
}
