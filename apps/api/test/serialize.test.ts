import { Prisma } from '@prisma/client';
import { serialize } from '../src/common/serialize';

describe('response serializer', () => {
  it('camel-cases snake_case keys but keeps a leading underscore (Prisma _count)', () => {
    const out = serialize({ name_gu: 'x', _count: { users: 2 }, rows: [{ voucher_no: 'V1' }] });
    expect(out).toEqual({ nameGu: 'x', _count: { users: 2 }, rows: [{ voucherNo: 'V1' }] });
  });

  it('renders money as a string and business dates as YYYY-MM-DD', () => {
    const out = serialize({ amount: new Prisma.Decimal('1234.50'), value_date: new Date('2026-12-04T00:00:00Z') });
    expect(out).toEqual({ amount: '1234.5', valueDate: '2026-12-04' });
  });
});
