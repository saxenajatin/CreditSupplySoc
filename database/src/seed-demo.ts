/**
 * DEMO seed — for demonstrations and manual testing ONLY. Every name is marked "DEMO".
 * Refuses to run when NODE_ENV=production. Never run against the live society database.
 * Members and transactions are not seeded: create them through the app so vouchers post correctly.
 */
import type { PrismaClient } from '@prisma/client';
import { toDbDate } from './dates';
import { setupSociety } from './society-setup';

export async function seedDemo(
  prisma: PrismaClient,
  opts: { passwordHash: string; today: string; log?: (m: string) => void },
) {
  const log = opts.log ?? (() => undefined);
  if (process.env.NODE_ENV === 'production') throw new Error('Refusing to load DEMO data in production');

  if ((await prisma.society.count()) === 0) {
    const year = Number(opts.today.slice(0, 4));
    const month = Number(opts.today.slice(5, 7));
    const fyStartYear = month >= 4 ? year : year - 1;
    await setupSociety(
      prisma,
      {
        society: {
          name: 'DEMO Co-operative Credit & Supply Society Ltd (DEMO DATA)',
          nameGu: 'ડેમો સહકારી ધિરાણ અને પુરવઠા મંડળી લિ. (ડેમો ડેટા)',
          shortName: 'DEMO CSSL',
          registrationNo: 'DEMO/REG/0001',
          registrationDate: '2001-04-01',
          societyType: 'Credit & Supply Co-operative Society',
          registeredAddress: 'DEMO address, Ahmedabad, Gujarat',
          registeredAddressGu: 'ડેમો સરનામું, અમદાવાદ, ગુજરાત',
          state: 'Gujarat',
          district: 'Ahmedabad',
          areaOfOperation: 'DEMO area of operation',
          authorizedActivities: ['Credit', 'Supply'],
          pan: null,
          tan: null,
          gstin: null,
          otherRegistrations: [],
          phone: null,
          email: null,
          website: null,
          fyStartMonth: 4,
          timezone: 'Asia/Kolkata',
          dateFormat: 'DD/MM/YYYY',
        },
        headOffice: { code: 'HO', name: 'DEMO Head Office', nameGu: 'ડેમો મુખ્ય કચેરી', address: null },
        firstFinancialYearStart: `${fyStartYear}-04-01`,
      },
      null,
    );
    const society = await prisma.society.findFirstOrThrow();
    await prisma.branch.create({
      data: { society_id: society.id, code: 'BR2', name: 'DEMO Branch 2', name_gu: 'ડેમો શાખા ૨' },
    });
    log('demo society, branches and financial year created');
  }

  const rules = await prisma.systemSetting.findFirst({ where: { key: 'membership.rules' } });
  if (!rules) {
    await prisma.systemSetting.create({
      data: {
        key: 'membership.rules',
        scope_key: '*',
        effective_from: toDbDate('2000-01-01'),
        remarks: 'DEMO values — replace with the society bylaw values',
        value: {
          minAgeYears: 18,
          maxAgeYears: null,
          shareFaceValue: '100.00',
          minSharesOnAdmission: 1,
          maxSharesPerMember: 1000,
          admissionFee: '10.00',
          membershipFee: '0.00',
          requireNominee: true,
          requirePan: false,
          requireKycVerifiedForAdmission: false,
          storeFullAadhaar: false,
          aadhaarConsentVersion: 'DEMO-v1',
          duplicateChecks: ['PAN', 'MOBILE', 'AADHAAR_LAST4_BIRTH_DATE', 'NAME_BIRTH_DATE'],
          duplicateCheckBlocks: true,
          documentExpiryAlertDays: 30,
        },
      },
    });
    log('demo membership rules created');
  }

  const roles = new Map((await prisma.role.findMany()).map((r) => [r.code, r.id]));
  const ho = await prisma.branch.findFirstOrThrow({ where: { is_head_office: true } });
  const demoUsers: [string, string, string, string | null][] = [
    ['demo.admin', 'DEMO Society Admin', 'SOCIETY_ADMIN', null],
    ['demo.manager', 'DEMO Branch Manager', 'BRANCH_MANAGER', ho.id],
    ['demo.accountant', 'DEMO Accountant', 'ACCOUNTANT', ho.id],
    ['demo.deposit', 'DEMO Deposit Officer', 'DEPOSIT_OFFICER', ho.id],
    ['demo.auditor', 'DEMO Auditor', 'AUDITOR', null],
  ];
  for (const [username, fullName, role, branchId] of demoUsers) {
    if (await prisma.user.findUnique({ where: { username } })) continue;
    await prisma.user.create({
      data: {
        username,
        full_name: fullName,
        user_type: 'STAFF',
        password_hash: opts.passwordHash,
        must_change_password: false,
        home_branch_id: ho.id,
        roles: { create: [{ role_id: roles.get(role)!, branch_id: branchId, scope_key: branchId ?? '*' }] },
      },
    });
  }
  log('demo users created');
}
