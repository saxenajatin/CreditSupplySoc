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
export const COA_GROUPS: { code: string; name: string; gu: string; nature: Nature; parent?: string; sort: number }[] = [
  { code: 'EQ', name: 'Owned Funds', gu: 'સ્વભંડોળ', nature: 'EQUITY', sort: 10 },
  { code: 'EQ_SHARE', name: 'Share Capital', gu: 'શેર મૂડી', nature: 'EQUITY', parent: 'EQ', sort: 11 },
  { code: 'EQ_RESERVE', name: 'Reserves and Funds', gu: 'અનામત અને ફંડ', nature: 'EQUITY', parent: 'EQ', sort: 12 },
  { code: 'LI', name: 'Liabilities', gu: 'જવાબદારીઓ', nature: 'LIABILITY', sort: 20 },
  { code: 'LI_DEPOSITS', name: 'Deposits', gu: 'થાપણો', nature: 'LIABILITY', parent: 'LI', sort: 21 },
  { code: 'LI_CURRENT', name: 'Current Liabilities and Provisions', gu: 'ચાલુ જવાબદારીઓ અને જોગવાઈઓ', nature: 'LIABILITY', parent: 'LI', sort: 22 },
  { code: 'AS', name: 'Assets', gu: 'મિલકતો', nature: 'ASSET', sort: 30 },
  { code: 'AS_CASH', name: 'Cash in Hand', gu: 'હાથ પરની રોકડ', nature: 'ASSET', parent: 'AS', sort: 31 },
  { code: 'AS_BANK', name: 'Bank Balances', gu: 'બેંક બેલેન્સ', nature: 'ASSET', parent: 'AS', sort: 32 },
  { code: 'AS_LOANS', name: 'Loans and Advances', gu: 'લોન અને ધિરાણ', nature: 'ASSET', parent: 'AS', sort: 33 },
  { code: 'AS_INVEST', name: 'Investments', gu: 'રોકાણો', nature: 'ASSET', parent: 'AS', sort: 34 },
  { code: 'AS_CURRENT', name: 'Current Assets', gu: 'ચાલુ મિલકતો', nature: 'ASSET', parent: 'AS', sort: 35 },
  { code: 'AS_FIXED', name: 'Fixed Assets', gu: 'સ્થાયી મિલકતો', nature: 'ASSET', parent: 'AS', sort: 36 },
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
  { code: '2901', name: 'Suspense Account', gu: 'સસ્પેન્સ ખાતું', group: 'LI_CURRENT', manual: true },
  { code: '4101', name: 'Admission Fee Income', gu: 'પ્રવેશ ફી આવક', group: 'IN_FEES', manual: false },
  { code: '4102', name: 'Membership Fee Income', gu: 'સભ્યપદ ફી આવક', group: 'IN_FEES', manual: false },
  { code: '5901', name: 'Rounding Off', gu: 'રાઉન્ડ ઓફ', group: 'EX_ADMIN', manual: true },
];

export const DEFAULT_MAPPINGS: { event: string; component: string; account: string }[] = [
  { event: 'SETTLEMENT', component: 'CASH', account: '1001' },
  { event: 'MEMBER_ADMISSION', component: 'SHARE_CAPITAL', account: '3001' },
  { event: 'MEMBER_ADMISSION', component: 'ADMISSION_FEE', account: '4101' },
  { event: 'MEMBER_ADMISSION', component: 'MEMBERSHIP_FEE', account: '4102' },
  { event: 'SHARE_ADDITIONAL', component: 'SHARE_CAPITAL', account: '3001' },
  { event: 'SHARE_REFUND', component: 'SHARE_CAPITAL', account: '3001' },
];

export const DEFAULT_NUMBER_SERIES = [
  { code: 'VOUCHER', template: '{BRANCH}/{FY}/V{SEQ:6}', reset_yearly: true, per_branch: true, description: 'Accounting voucher number' },
  { code: 'RECEIPT', template: '{BRANCH}/{FY}/R{SEQ:7}', reset_yearly: true, per_branch: true, description: 'Receipt number' },
  { code: 'MEMBER_APPLICATION', template: 'APP/{FY}/{SEQ:6}', reset_yearly: true, per_branch: false, description: 'Membership application number' },
  { code: 'MEMBER_NO', template: 'M{SEQ:6}', reset_yearly: false, per_branch: false, description: 'Member number' },
  { code: 'SHARE_CERTIFICATE', template: 'SC{SEQ:6}', reset_yearly: false, per_branch: false, description: 'Share certificate number' },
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
  for (const p of PERMISSIONS) {
    await prisma.permission.upsert({
      where: { code: p.code },
      create: { code: p.code, module: p.module, action: p.action, is_write: p.write, amount_scoped: !!p.amountScoped },
      update: { module: p.module, action: p.action, is_write: p.write, amount_scoped: !!p.amountScoped },
    });
  }
  const perms = new Map((await prisma.permission.findMany()).map((p) => [p.code, p.id]));
  log(`permissions: ${perms.size}`);

  // Roles: created once with default grants; afterwards owned by the society.
  for (const code of ROLE_CODES) {
    const exists = await prisma.role.findUnique({ where: { code } });
    if (exists) continue;
    const def = DEFAULT_ROLE_GRANTS[code];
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

  // Chart of accounts template (only on an empty chart).
  if ((await prisma.accountGroup.count()) === 0) {
    const groupIds = new Map<string, string>();
    for (const g of COA_GROUPS) {
      const row = await prisma.accountGroup.create({
        data: {
          code: g.code, name: g.name, name_gu: g.gu, nature: g.nature, sort_order: g.sort, is_system: true,
          parent_id: g.parent ? groupIds.get(g.parent)! : null,
        },
      });
      groupIds.set(g.code, row.id);
    }
    const accountIds = new Map<string, string>();
    for (const a of COA_ACCOUNTS) {
      const nature = COA_GROUPS.find((g) => g.code === a.group)!.nature;
      const row = await prisma.ledgerAccount.create({
        data: {
          code: a.code, name: a.name, name_gu: a.gu, group_id: groupIds.get(a.group)!, nature,
          is_system: true, is_cash: !!a.isCash, allow_manual_posting: a.manual ?? true,
        },
      });
      accountIds.set(a.code, row.id);
    }
    for (const m of DEFAULT_MAPPINGS) {
      await prisma.accountingMapping.create({
        data: {
          event_code: m.event, component: m.component, account_id: accountIds.get(m.account)!,
          effective_from: toDbDate('2000-01-01'),
        },
      });
    }
    log('chart of accounts template + mappings created');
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
