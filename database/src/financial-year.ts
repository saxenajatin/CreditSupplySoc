import type { Prisma, PrismaClient } from '@prisma/client';
import { addDaysIso, addMonthsIso, toDbDate } from './dates';

type Tx = PrismaClient | Prisma.TransactionClient;

/** FY code like 2026-27 for a year starting 2026-04-01; 2026 for a calendar year. */
export function financialYearCode(startIso: string): string {
  const [y, m] = startIso.split('-').map(Number);
  if (m === 1) return String(y);
  return `${y}-${String((y + 1) % 100).padStart(2, '0')}`;
}

/**
 * Create a financial year with 12 monthly accounting periods. Start must be the 1st of the
 * society's FY start month. The year must not overlap an existing one.
 */
export async function createFinancialYear(
  tx: Tx,
  params: { societyId: string; startDate: string; fyStartMonth: number; createdBy?: string | null },
) {
  const [, m, d] = params.startDate.split('-').map(Number);
  if (d !== 1 || m !== params.fyStartMonth) {
    throw Object.assign(new Error('FY start must be the first day of the configured start month'), {
      code: 'VALIDATION_FAILED',
      params: { field: 'startDate' },
    });
  }
  const endDate = addDaysIso(addMonthsIso(params.startDate, 12), -1);
  const overlap = await tx.financialYear.findFirst({
    where: { start_date: { lte: toDbDate(endDate) }, end_date: { gte: toDbDate(params.startDate) } },
  });
  if (overlap) {
    throw Object.assign(new Error('Financial year overlaps an existing year'), { code: 'FINANCIAL_YEAR_OVERLAP' });
  }
  return tx.financialYear.create({
    data: {
      society_id: params.societyId,
      code: financialYearCode(params.startDate),
      start_date: toDbDate(params.startDate),
      end_date: toDbDate(endDate),
      created_by: params.createdBy ?? null,
      periods: {
        create: Array.from({ length: 12 }, (_, i) => {
          const s = addMonthsIso(params.startDate, i);
          return {
            period_no: i + 1,
            start_date: toDbDate(s),
            end_date: toDbDate(addDaysIso(addMonthsIso(s, 1), -1)),
          };
        }),
      },
    },
    include: { periods: true },
  });
}
