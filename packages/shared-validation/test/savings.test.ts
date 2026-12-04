import { compareAmounts, savingsStatusChangeSchema, savingsTermsSchema, savingsTxnSchema } from '../src';

const terms = {
  interestRate: '4', interestMethod: 'DAILY_PRODUCT', dayCountBasis: 'ACT_365F', minBalanceFromDay: 10, postingFrequency: 'QUARTERLY',
  minInterestPosting: '1', roundingMode: 'HALF_UP', roundingUnit: '1', minOpeningBalance: '500', minBalance: '100', maxBalance: '',
  maxDepositPerTxn: '', maxWithdrawalPerTxn: '', maxWithdrawalsPerMonth: '', withdrawalApprovalAbove: '', interestOnClosure: true,
};

describe('savings terms', () => {
  it('treats blank limits as "no limit" (null)', () => {
    const r = savingsTermsSchema.parse(terms);
    expect(r).toMatchObject({ maxBalance: null, maxDepositPerTxn: null, maxWithdrawalPerTxn: null, maxWithdrawalsPerMonth: null, withdrawalApprovalAbove: null });
  });
  it('rejects a maximum balance below the minimum opening deposit', () => {
    expect(savingsTermsSchema.safeParse({ ...terms, maxBalance: '499.99' }).success).toBe(false);
    expect(savingsTermsSchema.safeParse({ ...terms, maxBalance: '500' }).success).toBe(true);
  });
  it('accepts only configured methods, frequencies and rounding units', () => {
    expect(savingsTermsSchema.safeParse({ ...terms, interestMethod: 'SIMPLE' }).success).toBe(false);
    expect(savingsTermsSchema.safeParse({ ...terms, postingFrequency: 'WEEKLY' }).success).toBe(false);
    expect(savingsTermsSchema.safeParse({ ...terms, roundingUnit: '0.001' }).success).toBe(false);
  });
});

describe('savings requests', () => {
  it('needs a freeze type only when freezing', () => {
    expect(savingsStatusChangeSchema.safeParse({ action: 'FREEZE', reason: 'Court order' }).success).toBe(false);
    expect(savingsStatusChangeSchema.safeParse({ action: 'FREEZE', freezeType: 'DEBIT', reason: 'Court order' }).success).toBe(true);
    expect(savingsStatusChangeSchema.safeParse({ action: 'UNFREEZE', freezeType: '', reason: 'Lifted' }).success).toBe(true);
  });
  it('rejects zero, negative and number-typed amounts', () => {
    const base = { valueDate: '2026-11-30', payment: { paymentMode: 'CASH' } };
    expect(savingsTxnSchema.safeParse({ ...base, amount: '0' }).success).toBe(false);
    expect(savingsTxnSchema.safeParse({ ...base, amount: '-5' }).success).toBe(false);
    expect(savingsTxnSchema.safeParse({ ...base, amount: 100 }).success).toBe(false);
    expect(savingsTxnSchema.safeParse({ ...base, amount: '૧૦૦.૫૦' }).data?.amount).toBe('100.50');
  });
});

describe('compareAmounts', () => {
  it('compares exactly without floating point', () => {
    expect(compareAmounts('0.3', '0.30')).toBe(0);
    expect(compareAmounts('9999999999999999.99', '9999999999999999.98')).toBe(1);
    expect(compareAmounts('10', '10.01')).toBe(-1);
  });
});
