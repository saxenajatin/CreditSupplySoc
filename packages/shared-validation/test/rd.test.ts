import { rdClosureSchema, rdCollectionSchema, rdListQuerySchema, rdTermsSchema } from '../src';

const terms = {
  frequency: 'MONTHLY', collectionWeekdays: [], dueDayOfMonth: '', monthEndRule: 'CLAMP', holidayRule: 'NEXT',
  minInstallments: '6', maxInstallments: '60', minInstallmentAmount: '100', maxInstallmentAmount: '', installmentMultiple: '50',
  interestRate: '7.5', interestMethod: 'COMPOUND_RUNNING_BALANCE', compoundingFrequency: 'QUARTERLY', brokenPeriod: 'FRACTIONAL_COMPOUND',
  dayCountBasis: 'ACT_365F', roundingMode: 'HALF_UP', roundingUnit: '1', maturityRule: 'ONE_PERIOD_AFTER_LAST_DUE', maturityHolidayRule: 'NONE',
  allowAdvance: true, maxAdvanceInstallments: '', allowPartial: false, graceDays: '5', lateFeeType: 'NONE', lateFeeValue: '',
  lateFeeCountFrom: 'DUE_DATE', lateFeeMonthCounting: 'STARTED', lateFeeMax: '', missedThreshold: '3', defaultMode: 'TOTAL',
  countLatePaidAsMissed: false, prematureAllowed: true, lockInMonths: '3', prematureRateMode: 'CONTRACTED', prematureRateValue: '',
  noInterestBeforeMonths: '0', prematurePenaltyPercent: '', penaltyBase: 'DEPOSITS',
};
const fields = (r: { success: boolean; error?: { issues: { path: (string | number)[] }[] } }) => r.error?.issues.map((i) => i.path.join('.')) ?? [];

describe('RD terms', () => {
  it('normalises form input: blanks become null, digits become numbers', () => {
    const r = rdTermsSchema.parse(terms);
    expect(r).toMatchObject({ dueDayOfMonth: null, maxInstallmentAmount: null, maxAdvanceInstallments: null, lateFeeValue: null, minInstallments: 6, graceDays: 5 });
  });

  it('applies rules that depend on the frequency', () => {
    expect(fields(rdTermsSchema.safeParse({ ...terms, frequency: 'WEEKLY', holidayRule: 'SKIP' }))).toContain('collectionWeekdays');
    expect(rdTermsSchema.safeParse({ ...terms, frequency: 'WEEKLY', holidayRule: 'SKIP', collectionWeekdays: ['1', '4'] }).data?.collectionWeekdays).toEqual([1, 4]);
    expect(fields(rdTermsSchema.safeParse({ ...terms, holidayRule: 'SKIP' }))).toContain('holidayRule');
    expect(fields(rdTermsSchema.safeParse({ ...terms, frequency: 'DAILY', holidayRule: 'MODIFIED_FOLLOWING' }))).toContain('holidayRule');
    expect(rdTermsSchema.safeParse({ ...terms, frequency: 'DAILY', holidayRule: 'SKIP' }).success).toBe(true);
  });

  it('requires the values a chosen rule needs and keeps ranges ordered', () => {
    expect(fields(rdTermsSchema.safeParse({ ...terms, lateFeeType: 'PER_DAY' }))).toContain('lateFeeValue');
    expect(fields(rdTermsSchema.safeParse({ ...terms, prematureRateMode: 'REDUCTION' }))).toContain('prematureRateValue');
    expect(fields(rdTermsSchema.safeParse({ ...terms, maxInstallments: '5' }))).toContain('maxInstallments');
    expect(fields(rdTermsSchema.safeParse({ ...terms, maxInstallmentAmount: '99.99' }))).toContain('maxInstallmentAmount');
  });
});

describe('RD requests', () => {
  it('a collection needs a positive amount; a blank late fee is zero', () => {
    const base = { valueDate: '2026-11-30', payment: { paymentMode: 'CASH' } };
    expect(rdCollectionSchema.safeParse({ ...base, amount: '0' }).success).toBe(false);
    expect(rdCollectionSchema.parse({ ...base, amount: '500', lateFee: '' }).lateFee).toBe('0');
  });

  it('renewal is optional on closure', () => {
    const base = { closureDate: '2026-11-30', reason: 'Matured', payment: { paymentMode: 'CASH' } };
    expect(rdClosureSchema.parse(base)).toMatchObject({ waiveLateFee: false });
    expect(rdClosureSchema.safeParse({ ...base, renewal: { schemeId: 'x', installmentAmount: '100', installmentCount: 12 } }).success).toBe(false);
  });

  it('the defaulters filter reads query strings', () => {
    expect(rdListQuerySchema.parse({ defaulted: 'true' }).defaulted).toBe(true);
    expect(rdListQuerySchema.parse({ defaulted: '' }).defaulted).toBeUndefined();
  });
});
