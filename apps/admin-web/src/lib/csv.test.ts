import { describe, expect, it } from 'vitest';
import { cleanAmount, parseCsv, readStatement, toIsoDate } from './csv';

describe('bank statement CSV', () => {
  it('parses quoted fields and line endings', () => {
    expect(parseCsv('a,"b, c","d ""e"""\r\n1,2,3\n')).toEqual([['a', 'b, c', 'd "e"'], ['1', '2', '3']]);
  });

  it('normalises dates and amounts without floating point', () => {
    expect(toIsoDate('05/06/2025')).toBe('2025-06-05');
    expect(toIsoDate('2025-06-05')).toBe('2025-06-05');
    expect(toIsoDate('June 5')).toBeNull();
    expect(cleanAmount('1,23,456.50')).toBe('123456.50');
    expect(cleanAmount('')).toBe('0');
  });

  it('reads rows by header names and reports unreadable lines', () => {
    const csv = [
      'Txn Date,Narration,Chq No,Withdrawal,Deposit,Balance',
      '01/04/2025,Opening,,,"1,00,000.00","1,00,000.00"',
      '07/06/2025,Cheque 0001,0001,12000,,88000',
      '30/06/2025,Both sides,,10,10,1',
    ].join('\n');
    const r = readStatement(csv);
    expect(r.missingColumns).toEqual([]);
    expect(r.rows).toEqual([
      { txnDate: '2025-04-01', description: 'Opening', reference: null, debit: '0', credit: '100000.00', balance: '100000.00' },
      { txnDate: '2025-06-07', description: 'Cheque 0001', reference: '0001', debit: '12000', credit: '0', balance: '88000' },
    ]);
    expect(r.badLines).toEqual([4]);
    expect(readStatement('foo,bar\n1,2').missingColumns).toContain('txnDate');
  });
});
