import { z } from 'zod';

/**
 * Shared Zod primitives. Messages are i18n keys in the `validation` namespace so that every
 * client shows the same translated message. Gujarati/Devanagari digits are normalised to ASCII.
 */

export function toAsciiDigits(input: string): string {
  return input
    .replace(/[૦-૯]/g, (d) => String(d.charCodeAt(0) - 0x0ae6))
    .replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x0966));
}

const normalized = (s: unknown) => (typeof s === 'string' ? toAsciiDigits(s.trim()) : s);
/** String matching `re` after trimming and normalising Gujarati/Devanagari digits. */
const normMatch = (re: RegExp, message: string) =>
  z.preprocess(normalized, z.string({ required_error: 'validation:required' }).regex(re, message));
const emptyToUndefined = (s: unknown) => (typeof s === 'string' && s.trim() === '' ? undefined : s);

export const zText = (max = 200) =>
  z.preprocess(
    (v) => (typeof v === 'string' ? v.trim() : v),
    z.string({ required_error: 'validation:required' }).min(1, 'validation:required').max(max, 'validation:tooLong'),
  );

export const zOptionalText = (max = 200) =>
  z.preprocess(emptyToUndefined, z.string().trim().max(max, 'validation:tooLong').optional().nullable());

/** Money as a string with up to 2 decimals. Never a JS number. */
export const zAmount = normMatch(/^\d{1,16}(\.\d{1,2})?$/, 'validation:amount');
export const zPositiveAmount = zAmount.refine((v) => /[1-9]/.test(v), 'validation:amountPositive');
export const zRate = normMatch(/^\d{1,3}(\.\d{1,4})?$/, 'validation:rate');

export const zIsoDate = normMatch(/^\d{4}-\d{2}-\d{2}$/, 'validation:date').refine((v) => {
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}, 'validation:date');

export const zMobile = normMatch(/^[6-9]\d{9}$/, 'validation:mobile');
export const zOptionalMobile = z.preprocess(emptyToUndefined, zMobile.optional().nullable());
export const zEmail = z.preprocess(
  emptyToUndefined,
  z.string().trim().toLowerCase().email('validation:email').max(150).optional().nullable(),
);
export const zPan = z.preprocess(
  (v) => (typeof v === 'string' ? v.trim().toUpperCase() : v),
  z.string().regex(/^[A-Z]{5}[0-9]{4}[A-Z]$/, 'validation:pan'),
);
export const zOptionalPan = z.preprocess(emptyToUndefined, zPan.optional().nullable());
export const zPincode = normMatch(/^[1-9]\d{5}$/, 'validation:pincode');
export const zIfsc = z.preprocess(
  (v) => (typeof v === 'string' ? v.trim().toUpperCase() : v),
  z.string().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'validation:ifsc'),
);
export const zUuid = z.string().uuid('validation:uuid');
export const zOptionalUuid = z.preprocess(emptyToUndefined, zUuid.optional().nullable());
export const zInt = (min: number, max: number) =>
  z.preprocess(
    (v) => (typeof v === 'string' && v.trim() !== '' ? Number(toAsciiDigits(v)) : v),
    z.number({ invalid_type_error: 'validation:integer' }).int('validation:integer').min(min, 'validation:min').max(max, 'validation:max'),
  );

/** Optional integer: '', null, undefined and NaN (an empty number input) all mean "not set" → null. */
export const zOptionalInt = (min: number, max: number) =>
  z.preprocess(
    (v) => (v === '' || v === null || v === undefined || (typeof v === 'number' && Number.isNaN(v)) ? null : v),
    zInt(min, max).nullable(),
  );

// ── Aadhaar: 12 digits, not starting with 0/1, valid Verhoeff checksum ──
const VERHOEFF_D = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 2, 3, 4, 0, 6, 7, 8, 9, 5], [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
  [3, 4, 0, 1, 2, 8, 9, 5, 6, 7], [4, 0, 1, 2, 3, 9, 5, 6, 7, 8], [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
  [6, 5, 9, 8, 7, 1, 0, 4, 3, 2], [7, 6, 5, 9, 8, 2, 1, 0, 4, 3], [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
  [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
];
const VERHOEFF_P = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 5, 7, 6, 2, 8, 3, 0, 9, 4], [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
  [8, 9, 1, 6, 0, 4, 3, 5, 2, 7], [9, 4, 5, 3, 1, 2, 6, 8, 7, 0], [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
  [2, 7, 9, 3, 8, 0, 6, 4, 1, 5], [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
];
export function verhoeffValid(num: string): boolean {
  let c = 0;
  const digits = num.split('').reverse().map(Number);
  for (let i = 0; i < digits.length; i++) c = VERHOEFF_D[c][VERHOEFF_P[i % 8][digits[i]]];
  return c === 0;
}
export const zAadhaar = z.preprocess(
  (v) => (typeof v === 'string' ? toAsciiDigits(v).replace(/[\s-]/g, '') : v),
  z.string().regex(/^[2-9]\d{11}$/, 'validation:aadhaar').refine(verhoeffValid, 'validation:aadhaar'),
);

export const zLanguage = z.enum(['en', 'gu']);
export const zDocLanguage = z.enum(['en', 'gu', 'en+gu']);

/** Convert a Zod issue into a translatable key + params (used by API error bodies and forms). */
export function issueToKey(issue: z.ZodIssue): { code: string; params?: Record<string, unknown> } {
  if (issue.message.includes(':')) {
    const params: Record<string, unknown> = {};
    if ('minimum' in issue) params.min = issue.minimum;
    if ('maximum' in issue) params.max = issue.maximum;
    return { code: issue.message, params };
  }
  switch (issue.code) {
    case 'invalid_type':
      return { code: issue.received === 'undefined' || issue.received === 'null' ? 'validation:required' : 'validation:invalid' };
    case 'too_small':
      return { code: 'validation:min', params: { min: issue.minimum } };
    case 'too_big':
      return { code: 'validation:max', params: { max: issue.maximum } };
    case 'invalid_enum_value':
      return { code: 'validation:invalidOption' };
    default:
      return { code: 'validation:invalid' };
  }
}

/**
 * Zod error map for client-side forms: every issue a schema gives no message for becomes a `validation:*` key, so
 * Zod's built-in English text ("Invalid enum value…", "String must contain…") never reaches the screen. A message set
 * on the schema still wins. Forms show these keys without params, so none of them takes any.
 * Use: `zodResolver(schema, { errorMap: formErrorMap })` or `schema.safeParse(value, { errorMap: formErrorMap })`.
 */
export const formErrorMap: z.ZodErrorMap = (issue, ctx) => {
  const empty = ctx.data === undefined || ctx.data === null || ctx.data === '';
  const key = (k: string) => ({ message: `validation:${k}` });
  switch (issue.code) {
    case 'invalid_type':
      return key(empty ? 'required' : 'invalid');
    case 'invalid_enum_value':
    case 'invalid_union_discriminator':
      return key(empty ? 'required' : 'invalidOption');
    case 'too_small':
      if ((issue.type === 'string' || issue.type === 'array') && Number(issue.minimum) <= 1) return key('required');
      return key(issue.type === 'string' ? 'tooShort' : issue.type === 'array' ? 'required' : 'tooSmall');
    case 'too_big':
      return key(issue.type === 'string' ? 'tooLong' : issue.type === 'array' ? 'tooMany' : 'tooLarge');
    case 'invalid_string':
      return key(issue.validation === 'email' ? 'email' : issue.validation === 'uuid' ? 'uuid' : 'invalid');
    case 'invalid_date':
      return key('date');
    default:
      return key('invalid');
  }
};

/** Exact comparison of two zAmount strings (up to 2 decimals) using integer paise — never floating point. */
export function compareAmounts(a: string, b: string): number {
  const paise = (v: string) => {
    const [i, f = ''] = v.split('.');
    return BigInt(i) * 100n + BigInt(f.padEnd(2, '0').slice(0, 2) || '0');
  };
  const d = paise(a) - paise(b);
  return d === 0n ? 0 : d > 0n ? 1 : -1;
}
