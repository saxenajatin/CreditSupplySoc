import { createTranslator, formatCurrency, formatDate, formatNumber, resources, roundDecimalString, terms, toAsciiDigits, toGujaratiDigits } from '../src';
import { checkResources, checkUsages } from '../src/check';

const res = resources as unknown as Record<string, Record<string, Record<string, unknown>>>;

describe('translation completeness', () => {
  it('every English key has a Gujarati translation and vice versa, with matching placeholders', () => {
    expect(checkResources(res)).toEqual([]);
  });

  it('detects a missing Gujarati key', () => {
    const broken = JSON.parse(JSON.stringify(res));
    delete broken.gu.common.save;
    expect(checkResources(broken)).toContainEqual(expect.objectContaining({ kind: 'missing', lang: 'gu', key: 'common:save' }));
  });

  it('detects mismatched placeholders and empty values', () => {
    const broken = JSON.parse(JSON.stringify(res));
    broken.gu.common.pageOf = 'પાનું {{page}}';
    broken.gu.common.cancel = ' ';
    const issues = checkResources(broken);
    expect(issues).toContainEqual(expect.objectContaining({ kind: 'placeholders', key: 'common:pageOf' }));
    expect(issues).toContainEqual(expect.objectContaining({ kind: 'empty', key: 'common:cancel' }));
  });

  it('detects unknown keys used in code', () => {
    expect(checkUsages("t('common:save'); t('common:doesNotExist')", 'x.tsx', res)).toEqual([
      expect.objectContaining({ kind: 'unknownKey', key: 'common:doesNotExist' }),
    ]);
  });

  it('uses the terminology dictionary consistently', () => {
    const t = createTranslator(resources);
    expect(t('gu', 'nav:members')).toBe(terms.gu.members);
    expect(t('gu', 'members:tabs.kyc')).toBe('કેવાયસી');
    expect(t('en', 'documents:memberStatement')).toBe('Member Ledger Statement');
    expect(terms.gu.loanOutstanding).toBe('બાકી લોન');
  });

  it('server translator throws on missing keys instead of falling back to English', () => {
    const t = createTranslator(resources);
    expect(() => t('gu', 'common:nope')).toThrow('Missing translation');
  });
});

describe('formatting (display only, no floating point)', () => {
  it('formats Indian currency grouping', () => {
    expect(formatCurrency('1234567.5', { lang: 'en' })).toBe('₹12,34,567.50');
    expect(formatCurrency('-500', { lang: 'en' })).toBe('-₹500.00');
    expect(formatNumber('999', { lang: 'en' })).toBe('999.00');
  });

  it('keeps precision for very large values', () => {
    expect(formatNumber('12345678901234567.89', { lang: 'en' })).toBe('12,34,56,78,90,12,34,567.89');
    expect(roundDecimalString('0.995', 2)).toBe('1.00');
    expect(roundDecimalString('-0.004', 2)).toBe('0.00');
  });

  it('renders Gujarati digits only when configured', () => {
    expect(formatCurrency('1000', { lang: 'gu', numerals: 'gujr' })).toBe('₹૧,૦૦૦.૦૦');
    expect(formatCurrency('1000', { lang: 'gu', numerals: 'latn' })).toBe('₹1,000.00');
    expect(formatCurrency('1000', { lang: 'en', numerals: 'gujr' })).toBe('₹1,000.00');
  });

  it('formats business dates without timezone shifts', () => {
    expect(formatDate('2026-03-31', { lang: 'en' })).toBe('31/03/2026');
    expect(formatDate('2026-03-31', { lang: 'gu', pattern: 'DD MMM YYYY' })).toBe('31 માર્ચ 2026');
    expect(formatDate('2026-03-31', { lang: 'gu', numerals: 'gujr' })).toBe('૩૧/૦૩/૨૦૨૬');
  });

  it('normalises Gujarati digits in input', () => {
    expect(toAsciiDigits('૧૨૩૪')).toBe('1234');
    expect(toGujaratiDigits('2026')).toBe('૨૦૨૬');
  });
});
