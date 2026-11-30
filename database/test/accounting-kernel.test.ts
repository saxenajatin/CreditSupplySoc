/**
 * Phase 2 exit criteria — database-level guarantees of the accounting kernel.
 * Runs against a throw-away embedded PostgreSQL with all migrations applied.
 */
import { PrismaClient } from '@prisma/client';
import { Client } from 'pg';
import { startTestDatabase, TestDatabase } from '../test-utils';
import { seedBase } from '../src/seed-base';
import { setupSociety } from '../src/society-setup';

let db: TestDatabase;
let prisma: PrismaClient;
let pg: Client;
let branchId: string;
let userId: string;
let fyStart: string;
const acc: Record<string, string> = {};

async function sqlError(fn: () => Promise<unknown>): Promise<string> {
  try {
    await fn();
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error('Expected the database to reject the operation');
}

function voucher(opts: Partial<Record<string, unknown>> & { lines?: unknown[] } = {}) {
  return {
    voucherType: 'RECEIPT',
    branchId,
    valueDate: fyStart,
    narration: 'test',
    eventCode: 'TEST',
    sourceType: 'TEST',
    sourceId: String(Math.random()),
    sourcePurpose: 'MAIN',
    createdBy: userId,
    lines: [
      { accountId: acc['1001'], drCr: 'DR', amount: '1000.00' },
      { accountId: acc['3001'], drCr: 'CR', amount: '1000.00' },
    ],
    ...opts,
  };
}

const post = async (payload: unknown, client: Client = pg) =>
  (await client.query('SELECT cssl_sp_post_voucher($1::jsonb) AS id', [JSON.stringify(payload)])).rows[0].id as string;

beforeAll(async () => {
  db = await startTestDatabase();
  prisma = new PrismaClient({ datasources: { db: { url: db.url } } });
  pg = new Client({ connectionString: db.url });
  await pg.connect();
  await seedBase(prisma);
  const now = new Date();
  const fyYear = now.getUTCMonth() + 1 >= 4 ? now.getUTCFullYear() : now.getUTCFullYear() - 1;
  fyStart = `${fyYear}-04-01`;
  const setup = await setupSociety(
    prisma,
    {
      society: {
        name: 'Test Society', registrationNo: 'T/1', registrationDate: '2000-01-01', societyType: 'Credit',
        registeredAddress: 'Addr', state: 'Gujarat', district: 'Ahmedabad', authorizedActivities: [],
        otherRegistrations: [], fyStartMonth: 4, timezone: 'Asia/Kolkata', dateFormat: 'DD/MM/YYYY',
      },
      headOffice: { code: 'HO', name: 'Head Office' },
      firstFinancialYearStart: fyStart,
    },
    null,
  );
  branchId = setup.branch.id;
  const user = await prisma.user.create({ data: { username: 'tester', full_name: 'Tester', user_type: 'STAFF' } });
  userId = user.id;
  for (const a of await prisma.ledgerAccount.findMany()) acc[a.code] = a.id;
});

afterAll(async () => {
  await pg?.end();
  await prisma?.$disconnect();
  await db?.stop();
});

describe('cssl_sp_post_voucher', () => {
  it('posts a balanced voucher with matching ledger entries and a formatted number', async () => {
    const id = await post(voucher());
    const v = await prisma.voucher.findUniqueOrThrow({ where: { id }, include: { lines: true } });
    expect(v.voucher_no).toMatch(/^HO\/\d{4}-\d{2}\/V\d{6}$/);
    expect(v.total_amount.toString()).toBe('1000');
    const entries = await prisma.ledgerEntry.findMany({ where: { voucher_id: id } });
    expect(entries).toHaveLength(2);
    const dr = entries.reduce((s, e) => s + Number(e.debit), 0);
    const cr = entries.reduce((s, e) => s + Number(e.credit), 0);
    expect(dr).toBe(cr);
  });

  it('rejects an unbalanced voucher', async () => {
    const msg = await sqlError(() =>
      post(voucher({ lines: [
        { accountId: acc['1001'], drCr: 'DR', amount: '1000.00' },
        { accountId: acc['3001'], drCr: 'CR', amount: '999.99' },
      ] })),
    );
    expect(msg).toBe('CSSL_UNBALANCED_VOUCHER');
  });

  it('rejects fewer than two lines, zero/negative and sub-paise amounts', async () => {
    expect(await sqlError(() => post(voucher({ lines: [{ accountId: acc['1001'], drCr: 'DR', amount: '1' }] }))))
      .toBe('CSSL_VOUCHER_MIN_TWO_LINES');
    expect(await sqlError(() => post(voucher({ lines: [
      { accountId: acc['1001'], drCr: 'DR', amount: '0' },
      { accountId: acc['3001'], drCr: 'CR', amount: '0' },
    ] })))).toBe('CSSL_VOUCHER_INVALID_AMOUNT');
    expect(await sqlError(() => post(voucher({ lines: [
      { accountId: acc['1001'], drCr: 'DR', amount: '1.005' },
      { accountId: acc['3001'], drCr: 'CR', amount: '1.005' },
    ] })))).toBe('CSSL_VOUCHER_INVALID_AMOUNT');
  });

  it('never posts the same source twice', async () => {
    const payload = voucher({ sourceId: 'dup-1' });
    await post(payload);
    expect(await sqlError(() => post(payload))).toBe('CSSL_DUPLICATE_POSTING');
  });

  it('prevents duplicate posting under concurrency (unique constraint backs the check)', async () => {
    const clients = await Promise.all(
      Array.from({ length: 5 }, async () => {
        const c = new Client({ connectionString: db.url });
        await c.connect();
        return c;
      }),
    );
    const payload = voucher({ sourceId: 'race-1' });
    const results = await Promise.allSettled(clients.map((c) => post(payload, c)));
    await Promise.all(clients.map((c) => c.end()));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const count = await prisma.voucher.count({ where: { source_id: 'race-1' } });
    expect(count).toBe(1);
  });

  it('rejects unknown and non-postable accounts', async () => {
    const group = await prisma.accountGroup.findFirstOrThrow({ where: { code: 'AS_CASH' } });
    const header = await prisma.ledgerAccount.create({
      data: { code: '1000', name: 'Header', group_id: group.id, nature: 'ASSET', is_postable: false },
    });
    expect(await sqlError(() => post(voucher({ lines: [
      { accountId: header.id, drCr: 'DR', amount: '5' },
      { accountId: acc['3001'], drCr: 'CR', amount: '5' },
    ] })))).toBe('CSSL_ACCOUNT_NOT_POSTABLE');
    expect(await sqlError(() => post(voucher({ lines: [
      { accountId: '00000000-0000-0000-0000-000000000000', drCr: 'DR', amount: '5' },
      { accountId: acc['3001'], drCr: 'CR', amount: '5' },
    ] })))).toBe('CSSL_ACCOUNT_NOT_FOUND');
  });

  it('blocks manual postings to system-only accounts', async () => {
    expect(await sqlError(() => post(voucher({ manual: true })))).toBe('CSSL_ACCOUNT_MANUAL_POSTING_BLOCKED');
  });

  it('rejects dates outside any financial year', async () => {
    expect(await sqlError(() => post(voucher({ valueDate: '1990-01-01' })))).toBe('CSSL_FINANCIAL_YEAR_NOT_FOUND');
  });
});

describe('period locking', () => {
  it('rejects postings into a closed period and accepts them after reopening', async () => {
    const period = await prisma.accountingPeriod.findFirstOrThrow({ where: { period_no: 2 } });
    const date = period.start_date.toISOString().slice(0, 10);
    await prisma.accountingPeriod.update({ where: { id: period.id }, data: { status: 'CLOSED' } });
    expect(await sqlError(() => post(voucher({ valueDate: date })))).toBe('CSSL_PERIOD_CLOSED');
    await prisma.accountingPeriod.update({ where: { id: period.id }, data: { status: 'OPEN' } });
    await expect(post(voucher({ valueDate: date }))).resolves.toBeDefined();
  });

  it('rejects postings into a closed financial year', async () => {
    const fy = await prisma.financialYear.findFirstOrThrow();
    await prisma.financialYear.update({ where: { id: fy.id }, data: { status: 'CLOSED' } });
    expect(await sqlError(() => post(voucher()))).toBe('CSSL_FINANCIAL_YEAR_CLOSED');
    await prisma.financialYear.update({ where: { id: fy.id }, data: { status: 'OPEN' } });
  });
});

describe('immutability', () => {
  it('blocks UPDATE, DELETE and TRUNCATE on posted rows', async () => {
    const id = await post(voucher());
    expect(await sqlError(() => pg.query(`UPDATE cssl_accounting_vouchers SET narration='x' WHERE id=$1`, [id])))
      .toBe('CSSL_IMMUTABLE_RECORD');
    expect(await sqlError(() => pg.query(`DELETE FROM cssl_accounting_voucher_lines WHERE voucher_id=$1`, [id])))
      .toBe('CSSL_IMMUTABLE_RECORD');
    expect(await sqlError(() => pg.query(`UPDATE cssl_ledger_entries SET debit=debit+1 WHERE voucher_id=$1`, [id])))
      .toBe('CSSL_IMMUTABLE_RECORD');
    expect(await sqlError(() => pg.query('TRUNCATE cssl_ledger_entries CASCADE'))).toBe('CSSL_IMMUTABLE_RECORD');
  });

  it('blocks adding lines to a voucher posted in an earlier transaction', async () => {
    const id = await post(voucher());
    const msg = await sqlError(() =>
      pg.query(
        `INSERT INTO cssl_accounting_voucher_lines (voucher_id, line_no, account_id, branch_id, dr_cr, amount)
         VALUES ($1, 99, $2, $3, 'DR', 1)`,
        [id, acc['1001'], branchId],
      ),
    );
    expect(msg).toBe('CSSL_IMMUTABLE_RECORD');
  });

  it('rejects at commit a voucher inserted directly without balanced lines', async () => {
    const fy = await prisma.financialYear.findFirstOrThrow({ include: { periods: { where: { period_no: 1 } } } });
    const msg = await sqlError(async () => {
      await pg.query('BEGIN');
      try {
        await pg.query(
          `INSERT INTO cssl_accounting_vouchers (voucher_no, voucher_type, branch_id, financial_year_id, period_id,
             value_date, narration, event_code, source_type, source_id, source_purpose, total_amount, created_by)
           VALUES ('X-1','JOURNAL',$1,$2,$3,$4,'n','E','S','direct-1','P',10,$5)`,
          [branchId, fy.id, fy.periods[0].id, fyStart, userId],
        );
        await pg.query('COMMIT');
      } catch (e) {
        await pg.query('ROLLBACK');
        throw e;
      }
    });
    expect(msg).toBe('CSSL_UNBALANCED_VOUCHER');
  });

  it('keeps the audit log append-only', async () => {
    const log = await prisma.auditLog.create({ data: { action: 'test' } });
    expect(await sqlError(() => pg.query('DELETE FROM cssl_audit_logs WHERE id=$1', [log.id]))).toBe('CSSL_IMMUTABLE_RECORD');
  });
});

describe('cssl_sp_reverse_voucher', () => {
  it('creates a linked mirror voucher, preserves the original, and nets to zero', async () => {
    const id = await post(voucher({ sourceId: 'rev-1' }));
    const before = await prisma.voucher.findUniqueOrThrow({ where: { id }, include: { lines: true } });
    const { rows } = await pg.query('SELECT cssl_sp_reverse_voucher($1, NULL, $2, $3) AS id', [id, 'Wrong amount', userId]);
    const rev = await prisma.voucher.findUniqueOrThrow({ where: { id: rows[0].id }, include: { lines: true } });
    expect(rev.voucher_type).toBe('REVERSAL');
    expect(rev.reverses_voucher_id).toBe(id);
    expect(rev.lines.map((l) => l.dr_cr)).toEqual(before.lines.map((l) => (l.dr_cr === 'DR' ? 'CR' : 'DR')));
    const after = await prisma.voucher.findUniqueOrThrow({ where: { id }, include: { lines: true } });
    expect(after).toEqual(before);
    const net = await pg.query(
      `SELECT SUM(debit - credit) AS net FROM cssl_ledger_entries WHERE voucher_id IN ($1, $2) AND account_id = $3`,
      [id, rev.id, acc['1001']],
    );
    expect(Number(net.rows[0].net)).toBe(0);
  });

  it('refuses to reverse twice, to reverse a reversal, or without a reason', async () => {
    const id = await post(voucher());
    expect(await sqlError(() => pg.query('SELECT cssl_sp_reverse_voucher($1, NULL, $2, $3)', [id, ' ', userId])))
      .toBe('CSSL_REVERSAL_REASON_REQUIRED');
    const { rows } = await pg.query('SELECT cssl_sp_reverse_voucher($1, NULL, $2, $3) AS id', [id, 'r', userId]);
    expect(await sqlError(() => pg.query('SELECT cssl_sp_reverse_voucher($1, NULL, $2, $3)', [id, 'r', userId])))
      .toBe('CSSL_ALREADY_REVERSED');
    expect(await sqlError(() => pg.query('SELECT cssl_sp_reverse_voucher($1, NULL, $2, $3)', [rows[0].id, 'r', userId])))
      .toBe('CSSL_CANNOT_REVERSE_REVERSAL');
  });
});

describe('accounting mappings', () => {
  it('resolves scheme-specific mappings before the default, and fails when missing', async () => {
    const r = await pg.query(`SELECT cssl_fn_resolve_mapping('MEMBER_ADMISSION', NULL, 'SHARE_CAPITAL', $1) AS id`, [fyStart]);
    expect(r.rows[0].id).toBe(acc['3001']);
    await prisma.accountingMapping.create({
      data: { event_code: 'MEMBER_ADMISSION', scheme_key: 'scheme-x', component: 'SHARE_CAPITAL', account_id: acc['3101'], effective_from: new Date('2000-01-01') },
    });
    const s = await pg.query(`SELECT cssl_fn_resolve_mapping('MEMBER_ADMISSION', 'scheme-x', 'SHARE_CAPITAL', $1) AS id`, [fyStart]);
    expect(s.rows[0].id).toBe(acc['3101']);
    expect(await sqlError(() => pg.query(`SELECT cssl_fn_resolve_mapping('NOPE', NULL, 'X', $1)`, [fyStart])))
      .toBe('CSSL_ACCOUNTING_MAPPING_MISSING');
  });
});

describe('number series', () => {
  it('issues unique sequential numbers under concurrency', async () => {
    const clients = await Promise.all(
      Array.from({ length: 10 }, async () => {
        const c = new Client({ connectionString: db.url });
        await c.connect();
        return c;
      }),
    );
    const results = await Promise.all(
      clients.map((c) => c.query(`SELECT cssl_fn_next_number('MEMBER_NO', NULL, $1) AS n`, [fyStart])),
    );
    await Promise.all(clients.map((c) => c.end()));
    const numbers = results.map((r) => r.rows[0].n as string);
    expect(new Set(numbers).size).toBe(10);
    numbers.forEach((n) => expect(n).toMatch(/^M\d{6}$/));
  });

  it('requires a branch for per-branch series', async () => {
    expect(await sqlError(() => pg.query(`SELECT cssl_fn_next_number('VOUCHER', NULL, $1)`, [fyStart])))
      .toBe('CSSL_NUMBER_SERIES_BRANCH_REQUIRED');
  });
});

describe('maker-checker', () => {
  it('prevents a maker from approving their own request', async () => {
    const req = await prisma.approvalRequest.create({
      data: { action_code: 'TEST', entity_type: 'TEST', payload: {}, maker_id: userId },
    });
    expect(await sqlError(() =>
      pg.query(`INSERT INTO cssl_approval_actions (approval_id, level, checker_id, decision) VALUES ($1, 1, $2, 'APPROVE')`, [req.id, userId]),
    )).toBe('CSSL_MAKER_CANNOT_CHECK');
  });
});

describe('global invariants', () => {
  it('has no unbalanced vouchers', async () => {
    const { rows } = await pg.query('SELECT * FROM cssl_vw_unbalanced_vouchers');
    expect(rows).toHaveLength(0);
  });

  it('total debits equal total credits across the whole ledger', async () => {
    const { rows } = await pg.query('SELECT SUM(debit) AS d, SUM(credit) AS c FROM cssl_ledger_entries');
    expect(rows[0].d).toBe(rows[0].c);
  });

  it('has row level security enabled on every cssl_ table', async () => {
    const { rows } = await pg.query(
      `SELECT relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='public' AND c.relkind='r' AND relname LIKE 'cssl\\_%' AND NOT relrowsecurity`,
    );
    expect(rows).toEqual([]);
  });

  it('uses the cssl_ prefix for every table, view and routine', async () => {
    const { rows } = await pg.query(
      `SELECT relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='public' AND c.relkind IN ('r','v','m','S') AND relname NOT LIKE 'cssl\\_%' AND relname <> '_prisma_migrations'
       UNION ALL
       SELECT proname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND proname NOT LIKE 'cssl\\_%'`,
    );
    expect(rows).toEqual([]);
  });
});
