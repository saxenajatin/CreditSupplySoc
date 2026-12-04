import Decimal from 'decimal.js';
import type { Allocation } from './data';
import { dec, str, sum } from './money';

export interface MemberGroup {
  memberId: string;
  memberName: string;
  memberNameGu: string | null;
  memberNo: string | null;
  accounts: Allocation[];
  /** What the member owes today across the accounts (decimal string). */
  due: string;
}

/** The agent's allocated accounts grouped by member (one visit collects all of a member's accounts). */
export function groupByMember(rows: Allocation[]): MemberGroup[] {
  const map = new Map<string, MemberGroup>();
  for (const a of rows) {
    if (!a.account) continue;
    const g = map.get(a.account.memberId) ?? {
      memberId: a.account.memberId, memberName: a.account.memberName, memberNameGu: a.account.memberNameGu, memberNo: a.account.memberNo, accounts: [], due: '0',
    };
    g.accounts.push(a);
    map.set(a.account.memberId, g);
  }
  return [...map.values()].map((g) => ({ ...g, due: str(sum(g.accounts.map((a) => a.due?.dueAmount))) }));
}

export const hasDue = (a: Allocation) => !!a.due && dec(a.due.dueAmount).gt(0);

/** Suggested amount: what is due today, else the regular installment (RD) or next installment (loan); savings is typed. */
export function suggestedAmount(a: Allocation): string {
  if (a.due && hasDue(a)) return a.due.dueAmount;
  if (a.accountType === 'RD' && a.account?.installmentAmount) return a.account.installmentAmount;
  if (a.accountType === 'LOAN' && a.due?.nextDueAmount) return a.due.nextDueAmount;
  return '';
}

/** A server amount as the agent types it: "500" rather than "500.00", "120.5" kept as "120.50". */
export const forInput = (v: string) => (v ? new Decimal(v).toFixed(2).replace(/\.00$/, '') : '');
