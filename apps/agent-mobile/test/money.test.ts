import type { QueueItem } from '@cssl/agent-sync';
import { forInput, groupByMember, suggestedAmount } from '../src/lib/accounts';
import type { Allocation } from '../src/lib/data';
import { AMOUNT_RE, unsentTotals } from '../src/lib/money';

const acct = (memberId: string, over: Partial<Allocation> = {}): Allocation => ({
  id: `${memberId}-${over.accountType ?? 'RD'}`,
  accountType: 'RD',
  accountId: `${memberId}-acc`,
  fromDate: '2026-01-01',
  account: {
    accountNo: 'RD1', status: 'ACTIVE', memberId, memberNo: 'M1', memberName: 'Asha', memberNameGu: null, product: 'RD', productGu: null, installmentAmount: '500.00',
  },
  due: null,
  ...over,
});

const item = (status: QueueItem['status'], amount: string, lateFee: string, mode: 'CASH' | 'UPI'): QueueItem => ({
  id: `${status}-${amount}-${mode}`,
  payload: { clientTxnId: 'x', accountType: 'RD', accountId: 'a', amount, lateFee, paymentMode: mode } as QueueItem['payload'],
  display: { memberName: 'Asha' },
  status, attempts: 0, nextAttemptAt: 0, createdAt: 0, updatedAt: 0, lastError: null, result: null,
});

describe('amounts', () => {
  it('accepts at most two decimals and no signs or exponents', () => {
    for (const ok of ['1', '500', '0.5', '120.50', '999999999999.99']) expect(AMOUNT_RE.test(ok)).toBe(true);
    for (const bad of ['', '-1', '1.234', '1e3', '1,000', '.5', '1.']) expect(AMOUNT_RE.test(bad)).toBe(false);
  });

  it('shows server amounts the way the agent types them', () => {
    expect(forInput('500.00')).toBe('500');
    expect(forInput('120.5')).toBe('120.50');
    expect(forInput('')).toBe('');
  });

  it('totals the unsent queue exactly (no floating point), cash separately', () => {
    const t = unsentTotals([
      item('PENDING', '0.10', '0.00', 'CASH'),
      item('SYNCING', '0.20', '0.05', 'CASH'),
      item('FAILED', '100.00', '0', 'UPI'),
      item('SYNCED', '999.00', '0', 'CASH'),
    ]);
    expect(t).toEqual({ count: 3, amount: '100.35', cash: '0.35' });
  });
});

describe('accounts', () => {
  it('suggests the due amount, else the installment (RD) or next installment (loan); savings is typed', () => {
    expect(suggestedAmount(acct('m', { due: { dueAmount: '1000.00', dueCount: 2, nextDueDate: null, nextDueAmount: null } }))).toBe('1000.00');
    expect(suggestedAmount(acct('m'))).toBe('500.00');
    expect(suggestedAmount(acct('m', { accountType: 'LOAN', due: { dueAmount: '0', dueCount: 0, nextDueDate: '2026-12-10', nextDueAmount: '2150.00' } }))).toBe('2150.00');
    expect(suggestedAmount(acct('m', { accountType: 'SAVINGS' }))).toBe('');
  });

  it('groups accounts by member and adds up what is due', () => {
    const groups = groupByMember([
      acct('m1', { due: { dueAmount: '0.10', dueCount: 1, nextDueDate: null, nextDueAmount: null } }),
      acct('m1', { accountType: 'LOAN', accountId: 'm1-loan', due: { dueAmount: '0.20', dueCount: 1, nextDueDate: null, nextDueAmount: null } }),
      acct('m2'),
      { ...acct('m3'), account: null },
    ]);
    expect(groups.map((g) => [g.memberId, g.accounts.length, g.due])).toEqual([['m1', 2, '0.30'], ['m2', 1, '0.00']]);
  });
});
