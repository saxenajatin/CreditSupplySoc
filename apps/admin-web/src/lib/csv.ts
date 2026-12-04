/** Minimal RFC 4180 CSV reader: quoted fields, escaped quotes, CRLF/LF line ends. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(field);
      if (row.some((f) => f.trim() !== '')) rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f.trim() !== '')) rows.push(row);
  return rows;
}

export interface StatementRow {
  txnDate: string;
  description: string;
  reference: string | null;
  debit: string;
  credit: string;
  balance: string | null;
}

const HEADERS: Record<keyof StatementRow, string[]> = {
  txnDate: ['date', 'txn date', 'transaction date', 'value date', 'tran date'],
  description: ['description', 'narration', 'particulars', 'details', 'remarks'],
  reference: ['reference', 'ref', 'ref no', 'cheque no', 'chq no', 'chq/ref no', 'instrument no'],
  debit: ['debit', 'withdrawal', 'withdrawals', 'dr', 'withdrawal amt', 'debit amount'],
  credit: ['credit', 'deposit', 'deposits', 'cr', 'deposit amt', 'credit amount'],
  balance: ['balance', 'closing balance', 'running balance'],
};

/** DD/MM/YYYY, DD-MM-YYYY, DD.MM.YYYY or YYYY-MM-DD → YYYY-MM-DD; null when not a date. */
export function toIsoDate(v: string): string | null {
  const s = v.trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return null;
}

/** "1,23,456.50" → "123456.50"; blank → "0". Amounts stay strings (never floating point). */
export function cleanAmount(v: string | undefined): string {
  const s = (v ?? '').replace(/[,\s₹]/g, '').replace(/(Cr|Dr)$/i, '');
  return s === '' ? '0' : s;
}

/**
 * Read a bank statement CSV with a header row. Columns are recognised by common header names.
 * Returns the rows plus the 1-based line numbers that could not be read.
 */
export function readStatement(text: string): { rows: StatementRow[]; badLines: number[]; missingColumns: string[] } {
  const all = parseCsv(text);
  if (!all.length) return { rows: [], badLines: [], missingColumns: ['txnDate', 'description'] };
  const header = all[0].map((h) => h.trim().toLowerCase());
  const col = Object.fromEntries(
    (Object.keys(HEADERS) as (keyof StatementRow)[]).map((k) => [k, header.findIndex((h) => HEADERS[k].includes(h))]),
  ) as Record<keyof StatementRow, number>;
  const missingColumns = (['txnDate', 'description'] as const).filter((k) => col[k] < 0) as string[];
  if (col.debit < 0 && col.credit < 0) missingColumns.push('debit/credit');
  if (missingColumns.length) return { rows: [], badLines: [], missingColumns };
  const rows: StatementRow[] = [];
  const badLines: number[] = [];
  all.slice(1).forEach((r, i) => {
    const date = toIsoDate(r[col.txnDate] ?? '');
    const debit = col.debit >= 0 ? cleanAmount(r[col.debit]) : '0';
    const credit = col.credit >= 0 ? cleanAmount(r[col.credit]) : '0';
    const amountOk = (a: string) => /^\d{1,16}(\.\d{1,2})?$/.test(a);
    const description = (r[col.description] ?? '').trim();
    if (!date || !description || !amountOk(debit) || !amountOk(credit) || (/[1-9]/.test(debit) === /[1-9]/.test(credit))) {
      badLines.push(i + 2);
      return;
    }
    const balanceRaw = col.balance >= 0 ? (r[col.balance] ?? '').trim() : '';
    const balanceNeg = /Dr$/i.test(balanceRaw) || balanceRaw.startsWith('-');
    const balance = balanceRaw === '' ? null : `${balanceNeg ? '-' : ''}${cleanAmount(balanceRaw).replace(/^-/, '')}`;
    rows.push({
      txnDate: date, description: description.slice(0, 300), reference: col.reference >= 0 ? (r[col.reference] ?? '').trim() || null : null,
      debit, credit, balance,
    });
  });
  return { rows, badLines, missingColumns };
}
