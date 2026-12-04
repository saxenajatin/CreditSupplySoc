/**
 * Permission catalogue: `<module>.<action>`. Seeded into cssl_permissions and referenced by
 * @RequirePermission() on the API and by the admin UI to show/hide actions.
 * `write: false` permissions are the only ones a read-only role (Auditor) may hold.
 * `amountScoped: true` permissions accept a per-role max amount.
 */
export interface PermissionDef {
  code: string;
  module: string;
  action: string;
  write: boolean;
  amountScoped?: boolean;
}

const p = (code: string, write: boolean, amountScoped = false): PermissionDef => {
  const idx = code.lastIndexOf('.');
  return { code, module: code.slice(0, idx), action: code.slice(idx + 1), write, amountScoped };
};

export const PERMISSIONS = [
  p('dashboard.view', false),
  p('society.view', false),
  p('society.manage', true),
  p('branches.view', false),
  p('branches.manage', true),
  p('financialYears.view', false),
  p('financialYears.manage', true),
  p('settings.view', false),
  p('settings.manage', true),
  p('numberSeries.manage', true),
  p('holidays.manage', true),
  p('users.view', false),
  p('users.manage', true),
  p('roles.view', false),
  p('roles.manage', true),
  p('audit.view', false),
  p('approvals.view', false),
  p('approvals.decide', true, true),
  p('accounting.coa.view', false),
  p('accounting.coa.manage', true),
  p('accounting.mappings.manage', true),
  p('accounting.vouchers.view', false),
  p('accounting.vouchers.reverse', true, true),
  p('bankAccounts.manage', true),
  /** Books, manual vouchers, bank reconciliation, branch day-close and year-end closing (Phase 11). */
  p('accounting.vouchers.create', true, true),
  p('accounting.vouchers.approve', true, true),
  p('accounting.openingBalances.manage', true),
  p('accounting.books.view', false),
  p('accounting.bankReconciliation.manage', true),
  p('accounting.dayClose.manage', true),
  p('financialYears.close', true),
  p('members.view', false),
  p('members.create', true),
  p('members.update', true),
  p('members.approve', true),
  p('members.kyc.verify', true),
  p('members.documents.manage', true),
  p('members.status.change', true),
  p('members.shares.manage', true, true),
  p('members.sensitive.view', false),
  p('savings.view', false),
  p('savings.schemes.manage', true),
  p('savings.open', true),
  p('savings.approve', true),
  p('savings.deposit', true, true),
  p('savings.withdraw', true, true),
  p('savings.freeze', true),
  p('savings.close', true),
  p('savings.interest.run', true),
  p('rd.view', false),
  p('rd.schemes.manage', true),
  p('rd.open', true),
  p('rd.approve', true),
  p('rd.collect', true, true),
  p('rd.close', true),
  p('rd.agents.assign', true),
  p('rd.status.run', true),
  p('fd.view', false),
  p('fd.schemes.manage', true),
  p('fd.open', true),
  p('fd.approve', true),
  p('fd.interest.pay', true, true),
  p('fd.close', true),
  p('fd.run', true),
  p('fd.tds.manage', true),
  p('loans.view', false),
  p('loans.products.manage', true),
  p('loans.apply', true),
  p('loans.documents.verify', true),
  p('loans.assess', true),
  p('loans.sanction', true, true),
  p('loans.disburse', true, true),
  p('loans.repay', true, true),
  p('loans.foreclose', true),
  p('loans.charges.manage', true),
  p('loans.run', true),
  p('agents.view', false),
  p('agents.manage', true),
  p('agents.attendance.manage', true),
  /** Record collections. A user linked to an agent record collects as that agent only. */
  p('agents.collect', true, true),
  p('agents.collections.verify', true),
  p('agents.settle', true, true),
  p('agents.commission.manage', true, true),
  p('reports.view', false),
  /** Configurable report templates (Phase 17): layouts that add up ledger balances. */
  p('reports.templates.manage', true),
  /** Requests raised by members in the customer app (Phase 15): support, complaints, account closure, statement copies. */
  p('serviceRequests.view', false),
  p('serviceRequests.manage', true),
] as const satisfies readonly PermissionDef[];

export type PermissionCode = (typeof PERMISSIONS)[number]['code'];

export const ROLE_CODES = [
  'SUPER_ADMIN',
  'SOCIETY_ADMIN',
  'BRANCH_MANAGER',
  'ACCOUNTANT',
  'LOAN_OFFICER',
  'DEPOSIT_OFFICER',
  'COLLECTION_MANAGER',
  'FIELD_AGENT',
  'AUDITOR',
  'CUSTOMER',
] as const;
export type RoleCode = (typeof ROLE_CODES)[number];

export interface RoleGrant {
  code: PermissionCode;
  approvalLevel?: number;
}

const readAll: PermissionCode[] = PERMISSIONS.filter((x) => !x.write).map((x) => x.code);
const g = (codes: PermissionCode[], approvalLevel?: number): RoleGrant[] =>
  codes.map((code) => ({ code, approvalLevel }));

/**
 * Default grants applied by the base seed. They are a starting point only: every grant, amount
 * ceiling and approval level is editable from Admin → Roles & Permissions.
 */
export const DEFAULT_ROLE_GRANTS: Record<RoleCode, { readOnly: boolean; grants: RoleGrant[] }> = {
  SUPER_ADMIN: {
    readOnly: false,
    grants: PERMISSIONS.map((x) => ({ code: x.code, approvalLevel: x.code === 'approvals.decide' ? 9 : undefined })),
  },
  SOCIETY_ADMIN: {
    readOnly: false,
    grants: [
      ...g(readAll),
      ...g(['society.manage', 'branches.manage', 'financialYears.manage', 'settings.manage', 'numberSeries.manage',
        'holidays.manage', 'users.manage', 'roles.manage', 'members.create', 'members.update', 'members.approve',
        'members.kyc.verify', 'members.documents.manage', 'members.status.change', 'members.shares.manage',
        'accounting.coa.manage', 'accounting.mappings.manage', 'bankAccounts.manage', 'accounting.vouchers.reverse',
        'accounting.vouchers.create', 'accounting.vouchers.approve', 'accounting.openingBalances.manage',
        'accounting.bankReconciliation.manage', 'accounting.dayClose.manage', 'financialYears.close',
        'savings.schemes.manage', 'savings.open', 'savings.approve', 'savings.deposit', 'savings.withdraw', 'savings.freeze',
        'savings.close', 'savings.interest.run', 'rd.schemes.manage', 'rd.open', 'rd.approve', 'rd.collect', 'rd.close',
        'rd.agents.assign', 'rd.status.run', 'fd.schemes.manage', 'fd.open', 'fd.approve', 'fd.interest.pay', 'fd.close', 'fd.run',
        'fd.tds.manage', 'reports.templates.manage', 'loans.products.manage', 'loans.apply', 'loans.documents.verify', 'loans.assess', 'loans.sanction',
        'loans.disburse', 'loans.repay', 'loans.foreclose', 'loans.charges.manage', 'loans.run', 'agents.manage',
        'agents.attendance.manage', 'agents.collect', 'agents.collections.verify', 'agents.settle', 'agents.commission.manage',
        'serviceRequests.manage']),
      { code: 'approvals.decide', approvalLevel: 3 },
    ],
  },
  BRANCH_MANAGER: {
    readOnly: false,
    grants: [
      ...g(['dashboard.view', 'society.view', 'branches.view', 'financialYears.view', 'settings.view', 'users.view',
        'approvals.view', 'members.view', 'members.create', 'members.update', 'members.approve', 'members.kyc.verify',
        'members.documents.manage', 'members.status.change', 'members.shares.manage', 'members.sensitive.view',
        'accounting.vouchers.view', 'accounting.books.view', 'accounting.vouchers.create', 'accounting.vouchers.approve',
        'accounting.dayClose.manage', 'reports.view', 'audit.view', 'savings.view', 'savings.open', 'savings.approve',
        'savings.deposit', 'savings.withdraw', 'savings.freeze', 'savings.close', 'rd.view', 'rd.open', 'rd.approve', 'rd.collect',
        'rd.close', 'rd.agents.assign', 'rd.status.run', 'fd.view', 'fd.open', 'fd.approve', 'fd.interest.pay', 'fd.close', 'fd.run',
        'fd.tds.manage', 'loans.view', 'loans.apply', 'loans.documents.verify', 'loans.assess', 'loans.sanction', 'loans.disburse',
        'loans.repay', 'loans.foreclose', 'loans.charges.manage', 'loans.run', 'agents.view', 'agents.manage', 'agents.attendance.manage',
        'agents.collect', 'agents.collections.verify', 'agents.settle', 'agents.commission.manage', 'serviceRequests.view',
        'serviceRequests.manage']),
      { code: 'approvals.decide', approvalLevel: 2 },
    ],
  },
  ACCOUNTANT: {
    readOnly: false,
    grants: [
      ...g(['dashboard.view', 'society.view', 'branches.view', 'financialYears.view', 'settings.view', 'approvals.view',
        'members.view', 'accounting.coa.view', 'accounting.coa.manage', 'accounting.mappings.manage',
        'accounting.vouchers.view', 'accounting.vouchers.reverse', 'bankAccounts.manage', 'reports.view',
        'accounting.books.view', 'accounting.vouchers.create', 'accounting.vouchers.approve', 'accounting.openingBalances.manage',
        'accounting.bankReconciliation.manage', 'accounting.dayClose.manage',
        'members.shares.manage', 'savings.view', 'savings.schemes.manage', 'savings.interest.run', 'rd.view', 'rd.schemes.manage',
        'rd.status.run', 'fd.view', 'fd.schemes.manage', 'fd.run', 'fd.tds.manage', 'loans.view', 'loans.products.manage', 'loans.run',
        'agents.view', 'agents.collections.verify', 'agents.settle', 'agents.commission.manage', 'reports.templates.manage']),
      { code: 'approvals.decide', approvalLevel: 1 },
    ],
  },
  LOAN_OFFICER: {
    readOnly: false,
    grants: g(['dashboard.view', 'branches.view', 'members.view', 'members.create', 'members.update',
      'members.documents.manage', 'approvals.view', 'reports.view', 'loans.view', 'loans.apply', 'loans.documents.verify',
      'loans.assess', 'loans.repay', 'loans.charges.manage']),
  },
  DEPOSIT_OFFICER: {
    readOnly: false,
    grants: g(['dashboard.view', 'branches.view', 'members.view', 'members.create', 'members.update',
      'members.documents.manage', 'members.shares.manage', 'approvals.view', 'reports.view', 'savings.view', 'savings.open',
      'savings.deposit', 'savings.withdraw', 'rd.view', 'rd.open', 'rd.collect', 'fd.view', 'fd.open', 'fd.interest.pay',
      'fd.tds.manage']),
  },
  COLLECTION_MANAGER: {
    readOnly: false,
    grants: g(['dashboard.view', 'branches.view', 'members.view', 'approvals.view', 'reports.view', 'savings.view', 'rd.view',
      'rd.agents.assign', 'fd.view', 'loans.view', 'loans.repay', 'agents.view', 'agents.manage', 'agents.attendance.manage', 'agents.collect',
      'agents.collections.verify', 'agents.settle']),
  },
  FIELD_AGENT: {
    readOnly: false,
    grants: g(['members.view', 'agents.collect']),
  },
  AUDITOR: {
    readOnly: true,
    grants: g(readAll),
  },
  CUSTOMER: {
    readOnly: false,
    grants: [],
  },
};
