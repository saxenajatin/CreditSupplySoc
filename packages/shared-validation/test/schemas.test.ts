import { membershipRulesSchema, memberCreateSchema, verhoeffValid, zAadhaar, zAmount, zMobile, toAsciiDigits } from '../src';

const rules = {
  minAgeYears: 18, shareFaceValue: '100', minSharesOnAdmission: 1, maxSharesPerMember: 500, admissionFee: '25', membershipFee: '0',
  requireNominee: true, requirePan: false, requireKycVerifiedForAdmission: false, storeFullAadhaar: false, aadhaarConsentVersion: 'v1',
  duplicateChecks: [], duplicateCheckBlocks: true, documentExpiryAlertDays: 30,
};

describe('membership rules', () => {
  it.each([null, undefined, '', Number.NaN])('treats an empty maximum age (%p) as "no limit"', (v) => {
    const r = membershipRulesSchema.safeParse({ ...rules, maxAgeYears: v });
    expect(r.success).toBe(true);
  });
  it('rejects a maximum age below the minimum', () => {
    const r = membershipRulesSchema.safeParse({ ...rules, maxAgeYears: 10 });
    expect(r.success).toBe(false);
  });
});

describe('primitives', () => {
  it('normalises Gujarati digits', () => {
    expect(toAsciiDigits('૯૮૭૬૫')).toBe('98765');
    expect(zMobile.parse('૯૮૭૬૫૪૩૨૧૦')).toBe('9876543210');
  });
  it('accepts money only as strings with at most 2 decimals', () => {
    expect(zAmount.safeParse('10.25').success).toBe(true);
    expect(zAmount.safeParse('10.255').success).toBe(false);
    expect(zAmount.safeParse('-1').success).toBe(false);
  });
  it('validates Aadhaar with the Verhoeff checksum', () => {
    expect(verhoeffValid('999941057058')).toBe(true);
    expect(zAadhaar.safeParse('9999 4105 7058').success).toBe(true);
    expect(zAadhaar.safeParse('999941057059').success).toBe(false);
  });
  it('requires consent when an Aadhaar number is entered', () => {
    const base = {
      branchId: '00000000-0000-4000-8000-000000000000', firstName: 'A', lastName: 'B', gender: 'MALE', birthDate: '1990-01-01',
      mobile: '9876543210', applicationDate: '2026-01-01', sharesApplied: 1, payment: { paymentMode: 'CASH' },
      permanentAddress: { line1: 'x', villageCity: 'y', district: 'z', state: 'Gujarat', pincode: '388001' },
    };
    expect(memberCreateSchema.safeParse({ ...base, aadhaar: '999941057058' }).success).toBe(false);
    expect(memberCreateSchema.safeParse({ ...base, aadhaar: '999941057058', aadhaarConsent: true }).success).toBe(true);
  });
});
