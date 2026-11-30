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
  p('members.view', false),
  p('members.create', true),
  p('members.update', true),
  p('members.approve', true),
  p('members.kyc.verify', true),
  p('members.documents.manage', true),
  p('members.status.change', true),
  p('members.shares.manage', true, true),
  p('members.sensitive.view', false),
  p('reports.view', false),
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
        'accounting.coa.manage', 'accounting.mappings.manage', 'bankAccounts.manage', 'accounting.vouchers.reverse']),
      { code: 'approvals.decide', approvalLevel: 3 },
    ],
  },
  BRANCH_MANAGER: {
    readOnly: false,
    grants: [
      ...g(['dashboard.view', 'society.view', 'branches.view', 'financialYears.view', 'settings.view', 'users.view',
        'approvals.view', 'members.view', 'members.create', 'members.update', 'members.approve', 'members.kyc.verify',
        'members.documents.manage', 'members.status.change', 'members.shares.manage', 'members.sensitive.view',
        'accounting.vouchers.view', 'reports.view', 'audit.view']),
      { code: 'approvals.decide', approvalLevel: 2 },
    ],
  },
  ACCOUNTANT: {
    readOnly: false,
    grants: [
      ...g(['dashboard.view', 'society.view', 'branches.view', 'financialYears.view', 'settings.view', 'approvals.view',
        'members.view', 'accounting.coa.view', 'accounting.coa.manage', 'accounting.mappings.manage',
        'accounting.vouchers.view', 'accounting.vouchers.reverse', 'bankAccounts.manage', 'reports.view',
        'members.shares.manage']),
      { code: 'approvals.decide', approvalLevel: 1 },
    ],
  },
  LOAN_OFFICER: {
    readOnly: false,
    grants: g(['dashboard.view', 'branches.view', 'members.view', 'members.create', 'members.update',
      'members.documents.manage', 'approvals.view', 'reports.view']),
  },
  DEPOSIT_OFFICER: {
    readOnly: false,
    grants: g(['dashboard.view', 'branches.view', 'members.view', 'members.create', 'members.update',
      'members.documents.manage', 'members.shares.manage', 'approvals.view', 'reports.view']),
  },
  COLLECTION_MANAGER: {
    readOnly: false,
    grants: g(['dashboard.view', 'branches.view', 'members.view', 'approvals.view', 'reports.view']),
  },
  FIELD_AGENT: {
    readOnly: false,
    grants: g(['members.view']),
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
