import Decimal from 'decimal.js';

/**
 * The one definition of a loan's "next due" used everywhere (staff loan detail, overdue report, member app, agent
 * app and counter): the first upcoming installment the advance does not cover in full, and the part of it still to
 * pay. EMIs paid ahead sit in the advance balance and are applied on their due dates, so an installment the advance
 * covers is not "due" to the member.
 *
 * `upcoming` must be the unpaid installments due after the as-of date, in due-date order.
 */
export function nextUncoveredInstallment(
  upcoming: readonly { dueDate: string; unpaid: Decimal.Value }[],
  advanceBalance: Decimal.Value,
): { dueDate: string; amount: Decimal } | null {
  let advance = new Decimal(advanceBalance);
  for (const u of upcoming) {
    const unpaid = new Decimal(u.unpaid);
    if (unpaid.lte(0)) continue;
    if (advance.gte(unpaid)) {
      advance = advance.minus(unpaid);
      continue;
    }
    return { dueDate: u.dueDate, amount: unpaid.minus(advance) };
  }
  return null;
}
