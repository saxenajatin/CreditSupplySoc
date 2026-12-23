import { z } from 'zod';
import { formErrorMap, numberSeriesUpdateSchema } from '../src';

const messages = (schema: z.ZodTypeAny, value: unknown) => {
  const r = schema.safeParse(value, { errorMap: formErrorMap });
  return r.success ? [] : r.error.issues.map((i) => i.message);
};

describe('formErrorMap: forms never show raw Zod English', () => {
  it('maps an empty enum (e.g. gender not chosen) to required, and a wrong value to invalidOption', () => {
    const gender = z.enum(['MALE', 'FEMALE', 'OTHER']);
    expect(messages(gender, '')).toEqual(['validation:required']);
    expect(messages(gender, 'X')).toEqual(['validation:invalidOption']);
  });

  it('maps an empty number-series template to required, keeping the schema own message for a bad format', () => {
    const base = { resetYearly: false, perBranch: false };
    expect(messages(numberSeriesUpdateSchema, { ...base, template: '' })).toContain('validation:required');
    expect(messages(numberSeriesUpdateSchema, { ...base, template: 'ABC' })).toContain('validation:seriesTemplate');
  });

  it('maps type, size and format issues to validation keys', () => {
    expect(messages(z.number(), undefined)).toEqual(['validation:required']);
    expect(messages(z.number(), 'x')).toEqual(['validation:invalid']);
    expect(messages(z.string().min(3), 'ab')).toEqual(['validation:tooShort']);
    expect(messages(z.string().max(2), 'abc')).toEqual(['validation:tooLong']);
    expect(messages(z.number().min(5), 1)).toEqual(['validation:tooSmall']);
    expect(messages(z.number().max(5), 9)).toEqual(['validation:tooLarge']);
    expect(messages(z.array(z.string()).min(1), [])).toEqual(['validation:required']);
    expect(messages(z.array(z.string()).max(1), ['a', 'b'])).toEqual(['validation:tooMany']);
    expect(messages(z.string().email(), 'nope')).toEqual(['validation:email']);
  });

  it('every message is a validation:* key', () => {
    const schema = z.object({ a: z.string().min(1), b: z.enum(['X']), c: z.number().int(), d: z.string().url() });
    for (const m of messages(schema, { a: '', b: '', c: 1.5, d: 'no' })) expect(m).toMatch(/^validation:[a-zA-Z]+$/);
  });
});
