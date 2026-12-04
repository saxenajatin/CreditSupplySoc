import type { Prisma, PrismaClient } from '@prisma/client';
import type { SocietySetupInput } from '@cssl/shared-validation';
import { toDbDate } from './dates';
import { createFinancialYear } from './financial-year';

type Tx = PrismaClient | Prisma.TransactionClient;

/** First-run society setup: society profile + head office branch + first financial year. */
export async function setupSociety(tx: Tx, input: SocietySetupInput, createdBy: string | null) {
  if ((await tx.society.count()) > 0) {
    throw Object.assign(new Error('Society already configured'), { code: 'SOCIETY_ALREADY_CONFIGURED' });
  }
  const s = input.society;
  const society = await tx.society.create({
    data: {
      name: s.name,
      name_gu: s.nameGu ?? null,
      short_name: s.shortName ?? null,
      registration_no: s.registrationNo,
      registration_date: toDbDate(s.registrationDate),
      society_type: s.societyType,
      registered_address: s.registeredAddress,
      registered_address_gu: s.registeredAddressGu ?? null,
      state: s.state,
      district: s.district,
      area_of_operation: s.areaOfOperation ?? null,
      authorized_activities: s.authorizedActivities,
      pan: s.pan ?? null,
      tan: s.tan ?? null,
      gstin: s.gstin ?? null,
      other_registrations: s.otherRegistrations,
      phone: s.phone ?? null,
      email: s.email ?? null,
      website: s.website ?? null,
      fy_start_month: s.fyStartMonth,
      timezone: s.timezone,
      date_format: s.dateFormat,
      created_by: createdBy,
    },
  });
  const branch = await tx.branch.create({
    data: {
      society_id: society.id,
      code: input.headOffice.code.toUpperCase(),
      name: input.headOffice.name,
      name_gu: input.headOffice.nameGu ?? null,
      address: input.headOffice.address ?? null,
      is_head_office: true,
      created_by: createdBy,
    },
  });
  const fy = await createFinancialYear(tx, {
    societyId: society.id,
    startDate: input.firstFinancialYearStart,
    fyStartMonth: s.fyStartMonth,
    createdBy,
  });
  return { society, branch, financialYear: fy };
}
