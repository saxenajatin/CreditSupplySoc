/**
 * Phase 6 exit criteria: savings accounts.
 *  - concurrent withdrawals cannot overdraw (row lock + DB check)
 *  - interest posting balances, matches hand-computed values and is idempotent per period
 * plus maker-checker for opening / large withdrawals / freeze / closure, limits, value dates, PDFs,
 * branch scope and ledger reconciliation.
 */
import { randomUUID } from 'node:crypto';
import { createFinancialYear, toDbDate } from '@cssl/database';
import { api, bootstrap, login, memberInput, setRules, staff, TestCtx } from './helpers';

let ctx: TestCtx;
let officer: ReturnType<typeof api>;
let checker: ReturnType<typeof api>;
let manager: ReturnType<typeof api>;
let admin: ReturnType<typeof api>;
let accountant: ReturnType<typeof api>;
let memberId: string;
let schemeId: string;
let prevFyStart: string;
let Y: number;

const TERMS = {
  interestRate: '4', interestMethod: 'DAILY_PRODUCT', dayCountBasis: 'ACT_365F', minBalanceFromDay: 10, postingFrequency: 'MONTHLY',
  minInterestPosting: '0', roundingMode: 'HALF_UP', roundingUnit: '0.01', minOpeningBalance: '500', minBalance: '100', maxBalance: null,
  maxDepositPerTxn: '200000', maxWithdrawalPerTxn: null, maxWithdrawalsPerMonth: null, withdrawalApprovalAbove: '5000', interestOnClosure: true,
};

async function approve(approvalId: string) {
  const res = await checker.post(`/approvals/${approvalId}/decision`, { decision: 'APPROVE' });
  expect(res.status).toBe(200);
  return res;
}

async function createScheme(code: string, overrides: Record<string, unknown> = {}) {
  const res = await admin.post('/savings/schemes', { code, name: `Scheme ${code}`, nameGu: 'બચત યોજના', terms: { ...TERMS, ...overrides } }, false);
  expect(res.status).toBe(201);
  return res.body.id as string;
}

async function openAccount(opts: { scheme?: string; deposit?: string; date?: string } = {}) {
  const res = await officer.post('/savings/accounts', {
    memberId, schemeId: opts.scheme ?? schemeId, openingDate: opts.date ?? ctx.today, openingDeposit: opts.deposit ?? '1000', payment: { paymentMode: 'CASH' },
  });
  expect(res.status).toBe(201);
  expect(res.body.approval.status).toBe('PENDING');
  await approve(res.body.approval.approvalId);
  return res.body.id as string;
}

const account = (id: string) => ctx.prisma.savingsAccount.findUniqueOrThrow({ where: { id } });

async function voucherLines(where: { source_type: string; source_id: string; source_purpose?: string }) {
  const rows = await ctx.prisma.$queryRaw<{ code: string; dr: string; cr: string }[]>`
    SELECT a.code, SUM(le.debit)::text AS dr, SUM(le.credit)::text AS cr
      FROM cssl_ledger_entries le JOIN cssl_accounting_vouchers v ON v.id = le.voucher_id
      JOIN cssl_chart_of_accounts a ON a.id = le.account_id
     WHERE v.source_type = ${where.source_type} AND v.source_id = ${where.source_id}
       AND (${where.source_purpose ?? null}::text IS NULL OR v.source_purpose = ${where.source_purpose ?? null})
     GROUP BY a.code ORDER BY a.code`;
  return Object.fromEntries(rows.map((r) => [r.code, { dr: r.dr, cr: r.cr }]));
}

async function runInterest(body: Record<string, unknown>) {
  const res = await accountant.post('/savings/interest-runs', body);
  expect(res.status).toBe(201);
  // The job runs in-process (no REDIS_URL in tests); wait for it to finish.
  for (let i = 0; i < 100; i++) {
    const run = await accountant.get(`/savings/interest-runs/${res.body.id}`);
    if (run.body.status === 'COMPLETED' || run.body.status === 'FAILED') return run.body;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('interest run did not finish');
}

beforeAll(async () => {
  ctx = await bootstrap();
  await setRules(ctx);
  await staff(ctx, 'officer', 'DEPOSIT_OFFICER', ctx.hoId);
  await staff(ctx, 'checker', 'BRANCH_MANAGER', ctx.hoId);
  await staff(ctx, 'manager', 'BRANCH_MANAGER', ctx.hoId);
  await staff(ctx, 'admin', 'SOCIETY_ADMIN');
  await staff(ctx, 'accountant', 'ACCOUNTANT');
  officer = api(ctx, (await login(ctx, 'officer')).accessToken);
  checker = api(ctx, (await login(ctx, 'checker')).accessToken);
  manager = api(ctx, (await login(ctx, 'manager')).accessToken);
  admin = api(ctx, (await login(ctx, 'admin')).accessToken);
  accountant = api(ctx, (await login(ctx, 'accountant')).accessToken);

  const created = await officer.post('/members', memberInput(ctx.hoId, ctx.today));
  await approve(created.body.approval.approvalId);
  memberId = created.body.id;

  // History for the interest tests lives in the previous financial year; the member was admitted before it.
  const society = await ctx.prisma.society.findFirstOrThrow();
  const fy = await ctx.prisma.financialYear.findFirstOrThrow({ orderBy: { start_date: 'asc' } });
  Y = fy.start_date.getUTCFullYear() - 1;
  prevFyStart = `${Y}-04-01`;
  await createFinancialYear(ctx.prisma, { societyId: society.id, startDate: prevFyStart, fyStartMonth: 4 });
  await ctx.prisma.member.update({ where: { id: memberId }, data: { admission_date: toDbDate('2020-01-01') } });
});
afterAll(async () => ctx?.close());

describe('schemes', () => {
  it('validates scheme terms with the shared schema', async () => {
    const bad = await admin.post('/savings/schemes', { code: 'BAD', name: 'Bad', terms: { ...TERMS, interestRate: 'abc' } }, false);
    expect(bad.status).toBe(422);
    expect(bad.body.code).toBe('VALIDATION_FAILED');
  });

  it('creates a scheme and rejects a duplicate code', async () => {
    schemeId = await createScheme('SB');
    const dup = await admin.post('/savings/schemes', { code: 'sb', name: 'Again', terms: TERMS }, false);
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe('SAVINGS_SCHEME_CODE_EXISTS');
    const list = await officer.get('/savings/schemes');
    expect(list.body.find((s: { code: string }) => s.code === 'SB').accountCount).toBe(0);
  });

  it('every savings event has an accounting mapping', async () => {
    const res = await admin.get('/accounting/mappings');
    expect(res.body.missing).toEqual([]);
  });
});

describe('opening', () => {
  it('requires approval; nothing posts until a checker approves', async () => {
    const res = await officer.post('/savings/accounts', { memberId, schemeId, openingDate: ctx.today, openingDeposit: '1000', payment: { paymentMode: 'CASH' } });
    expect(res.status).toBe(201);
    const pending = await account(res.body.id);
    expect(pending.status).toBe('PENDING_APPROVAL');
    expect(pending.account_no).toBeNull();
    expect(await ctx.prisma.savingsTransaction.count({ where: { account_id: res.body.id } })).toBe(0);

    const self = await officer.post(`/approvals/${res.body.approval.approvalId}/decision`, { decision: 'APPROVE' });
    expect(self.status).toBe(403);
    await approve(res.body.approval.approvalId);
    const a = await account(res.body.id);
    expect(a.status).toBe('ACTIVE');
    expect(a.account_no).toMatch(/^HO\/SB\/\d{6}$/);
    expect(a.balance.toFixed(2)).toBe('1000.00');
    const txn = await ctx.prisma.savingsTransaction.findFirstOrThrow({ where: { account_id: a.id } });
    expect(await voucherLines({ source_type: 'SAVINGS_TXN', source_id: txn.id })).toEqual({ '1001': { dr: '1000.00', cr: '0.00' }, '2101': { dr: '0.00', cr: '1000.00' } });
  });

  it('enforces the minimum opening deposit and the admission date', async () => {
    const low = await officer.post('/savings/accounts', { memberId, schemeId, openingDate: ctx.today, openingDeposit: '100', payment: { paymentMode: 'CASH' } });
    expect(low.body.code).toBe('SAVINGS_BELOW_MIN_OPENING');
    const early = await officer.post('/savings/accounts', { memberId, schemeId, openingDate: '2019-01-01', openingDeposit: '1000', payment: { paymentMode: 'CASH' } });
    expect(early.body.code).toBe('SAVINGS_VALUE_DATE_INVALID');
  });

  it('a rejected opening marks the account rejected', async () => {
    const res = await officer.post('/savings/accounts', { memberId, schemeId, openingDate: ctx.today, openingDeposit: '1000', payment: { paymentMode: 'CASH' } });
    await checker.post(`/approvals/${res.body.approval.approvalId}/decision`, { decision: 'REJECT', remarks: 'Wrong scheme' });
    expect((await account(res.body.id)).status).toBe('REJECTED');
  });
});

describe('deposits and withdrawals', () => {
  let id: string;
  beforeAll(async () => {
    id = await openAccount();
  });

  it('a deposit posts immediately and a replayed request never posts twice', async () => {
    const key = randomUUID();
    const body = { amount: '2000', valueDate: ctx.today, payment: { paymentMode: 'CASH' } };
    const a = await officer.post(`/savings/accounts/${id}/deposits`, body, key);
    const b = await officer.post(`/savings/accounts/${id}/deposits`, body, key);
    expect(a.status).toBe(201);
    expect(b.headers['idempotent-replay']).toBe('true');
    expect(b.body.id).toBe(a.body.id);
    expect((await account(id)).balance.toFixed(2)).toBe('3000.00');
  });

  it('rejects future value dates and amounts above the scheme limit', async () => {
    const future = await officer.post(`/savings/accounts/${id}/deposits`, { amount: '10', valueDate: '2999-01-01', payment: { paymentMode: 'CASH' } });
    expect(future.body.code).toBe('SAVINGS_VALUE_DATE_INVALID');
    const big = await officer.post(`/savings/accounts/${id}/deposits`, { amount: '200001', valueDate: ctx.today, payment: { paymentMode: 'CASH' } });
    expect(big.body.code).toBe('SAVINGS_LIMIT_EXCEEDED');
  });

  it('keeps the minimum balance', async () => {
    const res = await officer.post(`/savings/accounts/${id}/withdrawals`, { amount: '2950', valueDate: ctx.today, payment: { paymentMode: 'CASH' } });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('SAVINGS_MIN_BALANCE');
    expect(res.body.params.available).toBe('2900.00');
  });

  it('a withdrawal within the threshold posts at once (Dr savings, Cr cash)', async () => {
    const res = await officer.post(`/savings/accounts/${id}/withdrawals`, { amount: '500', valueDate: ctx.today, payment: { paymentMode: 'CASH' } });
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('EXECUTED');
    expect(await voucherLines({ source_type: 'SAVINGS_TXN', source_id: res.body.result.id })).toEqual({ '1001': { dr: '0.00', cr: '500.00' }, '2101': { dr: '500.00', cr: '0.00' } });
  });

  it('a withdrawal above the threshold needs a checker', async () => {
    await officer.post(`/savings/accounts/${id}/deposits`, { amount: '10000', valueDate: ctx.today, payment: { paymentMode: 'CASH' } });
    const res = await officer.post(`/savings/accounts/${id}/withdrawals`, { amount: '6000', valueDate: ctx.today, payment: { paymentMode: 'CASH' } });
    expect(res.body.status).toBe('PENDING');
    expect((await account(id)).balance.toFixed(2)).toBe('12500.00');
    await approve(res.body.approvalId);
    expect((await account(id)).balance.toFixed(2)).toBe('6500.00');
  });

  it('withdrawal amount ceilings on the role are enforced', async () => {
    const role = await ctx.prisma.role.findUniqueOrThrow({ where: { code: 'DEPOSIT_OFFICER' } });
    const perm = await ctx.prisma.permission.findUniqueOrThrow({ where: { code: 'savings.withdraw' } });
    await ctx.prisma.rolePermission.updateMany({ where: { role_id: role.id, permission_id: perm.id }, data: { max_amount: '100' } });
    const res = await officer.post(`/savings/accounts/${id}/withdrawals`, { amount: '200', valueDate: ctx.today, payment: { paymentMode: 'CASH' } });
    expect(res.body.code).toBe('FORBIDDEN_AMOUNT');
    await ctx.prisma.rolePermission.updateMany({ where: { role_id: role.id, permission_id: perm.id }, data: { max_amount: null } });
  });
});

describe('concurrency (exit criterion)', () => {
  it('concurrent withdrawals cannot overdraw the account', async () => {
    const id = await openAccount({ deposit: '1000' });
    // Minimum balance 100: only two withdrawals of 400 fit (1000 → 600 → 200; a third would leave -200).
    const results = await Promise.all(
      Array.from({ length: 6 }, () => officer.post(`/savings/accounts/${id}/withdrawals`, { amount: '400', valueDate: ctx.today, payment: { paymentMode: 'CASH' } })),
    );
    const ok = results.filter((r) => r.status === 201);
    const refused = results.filter((r) => r.status !== 201);
    expect(ok).toHaveLength(2);
    expect(refused.map((r) => r.body.code)).toEqual(Array(4).fill('SAVINGS_MIN_BALANCE'));
    const a = await account(id);
    expect(a.balance.toFixed(2)).toBe('200.00');
    const [ledger] = await ctx.prisma.$queryRaw<{ b: string }[]>`
      SELECT SUM(credit - debit)::text AS b FROM cssl_ledger_entries WHERE sub_ledger_type = 'SAVINGS' AND sub_ledger_id = ${id}::uuid`;
    expect(ledger.b).toBe('200.00');
  });

  it('the database itself refuses a negative balance', async () => {
    const id = await openAccount();
    await expect(ctx.prisma.$executeRaw`UPDATE cssl_savings_accounts SET balance = -1 WHERE id = ${id}::uuid`).rejects.toThrow(/cssl_ck_savings_accounts_balance/);
  });
});

describe('freeze and unfreeze', () => {
  it('a debit freeze blocks withdrawals but not deposits; unfreezing restores them', async () => {
    const id = await openAccount();
    const denied = await officer.post(`/savings/accounts/${id}/status-change`, { action: 'FREEZE', freezeType: 'DEBIT', reason: 'Court order' });
    expect(denied.body.code).toBe('FORBIDDEN');
    const req = await manager.post(`/savings/accounts/${id}/status-change`, { action: 'FREEZE', freezeType: 'DEBIT', reason: 'Court order' });
    await approve(req.body.approvalId);
    expect((await account(id)).status).toBe('FROZEN');
    const w = await officer.post(`/savings/accounts/${id}/withdrawals`, { amount: '10', valueDate: ctx.today, payment: { paymentMode: 'CASH' } });
    expect(w.body.code).toBe('SAVINGS_ACCOUNT_FROZEN');
    const d = await officer.post(`/savings/accounts/${id}/deposits`, { amount: '10', valueDate: ctx.today, payment: { paymentMode: 'CASH' } });
    expect(d.status).toBe(201);
    const un = await manager.post(`/savings/accounts/${id}/status-change`, { action: 'UNFREEZE', reason: 'Order lifted' });
    await approve(un.body.approvalId);
    const a = await account(id);
    expect(a.status).toBe('ACTIVE');
    expect(a.freeze_type).toBeNull();
  });
});

describe('interest posting (exit criterion)', () => {
  let id: string;
  let quarterlyId: string;
  beforeAll(async () => {
    const monthly = await createScheme('SBINT');
    const quarterly = await createScheme('SBQ', { postingFrequency: 'QUARTERLY' });
    id = await openAccount({ scheme: monthly, deposit: '10000', date: prevFyStart });
    quarterlyId = await openAccount({ scheme: quarterly, deposit: '10000', date: prevFyStart });
    await officer.post(`/savings/accounts/${id}/deposits`, { amount: '5000', valueDate: `${Y}-04-11`, payment: { paymentMode: 'CASH' } });
  });

  it('only month ends that are not in the future can be credited', async () => {
    const res = await accountant.post('/savings/interest-runs', { periodEnd: `${Y}-04-15` });
    expect(res.body.code).toBe('SAVINGS_INTEREST_PERIOD_INVALID');
  });

  it('credits the hand-computed daily-product interest with a balanced voucher', async () => {
    const run = await runInterest({ periodEnd: `${Y}-04-30` });
    // Daily product: 10 days × 10,000 + 20 days × 15,000 = 4,00,000. 4,00,000 × 4% / 365 = 43.835… → 43.84.
    // The quarterly account is not due in April and is skipped.
    expect(run).toMatchObject({ status: 'COMPLETED', accountsChecked: 2, accountsCredited: 1, accountsSkipped: 1, accountsFailed: 0, totalInterest: '43.84' });
    const lines = await voucherLines({ source_type: 'SAVINGS_INTEREST', source_id: id, source_purpose: `PERIOD:${Y}-04-30` });
    expect(lines).toEqual({ '2101': { dr: '0.00', cr: '43.84' }, '5101': { dr: '43.84', cr: '0.00' } });
    const a = await account(id);
    expect(a.balance.toFixed(2)).toBe('15043.84');
    expect(a.interest_credited_to_date?.toISOString().slice(0, 10)).toBe(`${Y}-04-30`);
  });

  it('is idempotent: running the same period again credits nothing', async () => {
    const run = await runInterest({ periodEnd: `${Y}-04-30` });
    expect(run).toMatchObject({ status: 'COMPLETED', accountsCredited: 0, totalInterest: '0' });
    expect(await ctx.prisma.savingsTransaction.count({ where: { account_id: id, txn_type: 'INTEREST' } })).toBe(1);
  });

  it('the next period starts from the credited balance', async () => {
    const run = await runInterest({ periodEnd: `${Y}-05-31`, schemeId: (await account(id)).scheme_id });
    // 15,043.84 × 4% × 31 / 365 = 51.107… → 51.11
    expect(run.totalInterest).toBe('51.11');
  });

  it('quarterly accounts are credited at the quarter end for the whole quarter', async () => {
    const run = await runInterest({ periodEnd: `${Y}-06-30` });
    // 10,000 × 4% × 91 / 365 = 99.726… → 99.73 (quarterly account). The monthly account gets June: 15,094.95 × 4% × 30 / 365 = 49.627… → 49.63.
    const q = await ctx.prisma.savingsTransaction.findFirstOrThrow({ where: { account_id: quarterlyId, txn_type: 'INTEREST' } });
    expect(q.amount.toFixed(2)).toBe('99.73');
    expect(q.interest_from_date?.toISOString().slice(0, 10)).toBe(prevFyStart);
    expect(run.totalInterest).toBe('149.36');
  });

  it('transactions inside a credited period are refused', async () => {
    const res = await officer.post(`/savings/accounts/${id}/deposits`, { amount: '100', valueDate: `${Y}-05-15`, payment: { paymentMode: 'CASH' } });
    expect(res.body.code).toBe('SAVINGS_VALUE_DATE_INVALID');
    expect(res.body.params.reason).toBe('INTEREST_CREDITED');
  });

  it('shows interest earned but not yet credited', async () => {
    const res = await officer.get(`/savings/interest/accrued?asOf=${Y}-07-10`);
    const row = res.body.rows.find((r: { accountId: string }) => r.accountId === id);
    expect(row.fromDate).toBe(`${Y}-07-01`);
    expect(row.interest).toMatch(/^\d+\.\d{2}$/);
  });

  it('a second credit for the same period is rejected by the database', async () => {
    await expect(
      ctx.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT cssl_sp_post_voucher(${JSON.stringify({
          voucherType: 'JOURNAL', branchId: ctx.hoId, valueDate: `${Y}-04-30`, narration: 'dup', eventCode: 'SAVINGS_INTEREST',
          sourceType: 'SAVINGS_INTEREST', sourceId: id, sourcePurpose: `PERIOD:${Y}-04-30`, createdBy: (await ctx.prisma.user.findFirstOrThrow()).id,
          approvedBy: null, approvalId: null, manual: false,
          lines: [
            { accountId: (await ctx.prisma.ledgerAccount.findUniqueOrThrow({ where: { code: '5101' } })).id, drCr: 'DR', amount: '1.00' },
            { accountId: (await ctx.prisma.ledgerAccount.findUniqueOrThrow({ where: { code: '2101' } })).id, drCr: 'CR', amount: '1.00' },
          ],
        })}::jsonb)`;
      }),
    ).rejects.toThrow(/CSSL_DUPLICATE_POSTING/);
  });
});

describe('closure', () => {
  it('credits interest to the closure date, pays out the balance and blocks further use', async () => {
    const id = await openAccount({ deposit: '1000' });
    const denied = await officer.post(`/savings/accounts/${id}/closure`, { closureDate: ctx.today, reason: 'x', payment: { paymentMode: 'CASH' } });
    expect(denied.body.code).toBe('FORBIDDEN');
    const req = await manager.post(`/savings/accounts/${id}/closure`, { closureDate: ctx.today, reason: 'Member request', payment: { paymentMode: 'CASH' } });
    expect(req.body.status).toBe('PENDING');
    await approve(req.body.approvalId);
    const a = await account(id);
    expect(a.status).toBe('CLOSED');
    expect(a.balance.toFixed(2)).toBe('0.00');
    // One day of interest: 1,000 × 4% / 365 = 0.109… → 0.11, paid even though it is tiny.
    const interest = await ctx.prisma.savingsTransaction.findFirstOrThrow({ where: { account_id: id, txn_type: 'INTEREST' } });
    expect(interest.amount.toFixed(2)).toBe('0.11');
    const payout = await ctx.prisma.savingsTransaction.findFirstOrThrow({ where: { account_id: id, txn_type: 'CLOSURE' } });
    expect(payout.amount.toFixed(2)).toBe('1000.11');
    const again = await officer.post(`/savings/accounts/${id}/deposits`, { amount: '10', valueDate: ctx.today, payment: { paymentMode: 'CASH' } });
    expect(again.body.code).toBe('SAVINGS_ACCOUNT_NOT_ACTIVE');
  });

  it('a member with open savings accounts cannot be closed', async () => {
    const res = await manager.post(`/members/${memberId}/status-change`, { action: 'CLOSE', effectiveDate: ctx.today, reason: 'Leaving', refund: { paymentMode: 'CASH' } });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('MEMBER_HAS_BALANCES');
  });
});

describe('statements and passbooks', () => {
  let id: string;
  beforeAll(async () => {
    id = await openAccount({ deposit: '2500' });
  });

  it.each([['statement', 'en+gu'], ['passbook', 'gu'], ['passbook', 'en']])('renders the %s PDF in %s', async (doc, lang) => {
    const res = await officer.get(`/savings/accounts/${id}/pdf/${doc}?lang=${encodeURIComponent(lang)}`).buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    const body = res.body as Buffer;
    expect(body.subarray(0, 5).toString()).toBe('%PDF-');
    if (lang !== 'en') expect(body.toString('latin1')).toMatch(/NotoSansGujarati|Noto Sans Gujarati/);
  });

  it('returns transactions with amounts as strings and dates as YYYY-MM-DD', async () => {
    const res = await officer.get(`/savings/accounts/${id}/transactions`);
    expect(res.body[0]).toMatchObject({ txnType: 'DEPOSIT', valueDate: ctx.today });
    expect(res.body[0].amount).toMatch(/^2500(\.00)?$/);
    expect(res.body[0].balanceAfter).toMatch(/^2500(\.00)?$/);
  });
});

describe('branch scope', () => {
  it('a user of another branch cannot see or operate the account', async () => {
    const s = await ctx.prisma.society.findFirstOrThrow();
    const br2 = await ctx.prisma.branch.create({ data: { society_id: s.id, code: 'BR2', name: 'Branch 2' } });
    await staff(ctx, 'br2officer', 'DEPOSIT_OFFICER', br2.id);
    const other = api(ctx, (await login(ctx, 'br2officer')).accessToken);
    const a = await ctx.prisma.savingsAccount.findFirstOrThrow({ where: { status: 'ACTIVE' } });
    expect((await other.get('/savings/accounts')).body.total).toBe(0);
    expect((await other.get(`/savings/accounts/${a.id}`)).body.code).toBe('FORBIDDEN_BRANCH');
    const dep = await other.post(`/savings/accounts/${a.id}/deposits`, { amount: '10', valueDate: ctx.today, payment: { paymentMode: 'CASH' } });
    expect(dep.body.code).toBe('FORBIDDEN_BRANCH');
  });

  it('the auditor can read but never write', async () => {
    await staff(ctx, 'auditor', 'AUDITOR');
    const auditor = api(ctx, (await login(ctx, 'auditor')).accessToken);
    const a = await ctx.prisma.savingsAccount.findFirstOrThrow({ where: { status: 'ACTIVE' } });
    expect((await auditor.get(`/savings/accounts/${a.id}`)).status).toBe(200);
    const dep = await auditor.post(`/savings/accounts/${a.id}/deposits`, { amount: '10', valueDate: ctx.today, payment: { paymentMode: 'CASH' } });
    expect(dep.status).toBe(403);
  });
});

describe('ledger integrity', () => {
  it('savings transactions are append-only', async () => {
    const t = await ctx.prisma.savingsTransaction.findFirstOrThrow();
    await expect(ctx.prisma.savingsTransaction.update({ where: { id: t.id }, data: { remarks: 'edited' } })).rejects.toThrow(/IMMUTABLE_RECORD/);
  });

  it('every account balance equals its ledger balance and every voucher balances', async () => {
    expect(await ctx.prisma.$queryRaw<unknown[]>`SELECT * FROM cssl_vw_savings_balance_mismatches`).toEqual([]);
    expect(await ctx.prisma.$queryRaw<unknown[]>`SELECT * FROM cssl_vw_unbalanced_vouchers`).toEqual([]);
    const [tot] = await ctx.prisma.$queryRaw<{ d: string; c: string }[]>`SELECT SUM(debit)::text d, SUM(credit)::text c FROM cssl_ledger_entries`;
    expect(tot.d).toBe(tot.c);
  });

  it('the dashboard shows savings deposits from the ledger', async () => {
    const res = await admin.get('/dashboard/summary');
    const [row] = await ctx.prisma.$queryRaw<{ b: string }[]>`
      SELECT SUM(le.credit - le.debit)::text b FROM cssl_ledger_entries le JOIN cssl_chart_of_accounts a ON a.id = le.account_id WHERE a.code = '2101'`;
    expect(res.body.savingsDeposits).toBe(row.b);
  });
});
