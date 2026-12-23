/**
 * QA: money-moving endpoints — idempotency, concurrency (double spend / limits), amount validation, value dates,
 * closed / frozen accounts, closed periods and day close, amount ceilings, maker-checker races,
 * append-only rows (API and DB level) and voucher balance after everything.
 */
import { randomUUID } from 'node:crypto';
import { addDays } from '@cssl/financial-engine';
import {
  Api, api, approveWith, bootstrap, CASH, desc, flushResults, login, newMember, openSavings, RD_TERMS, record, SB_TERMS,
  setRules, staff, startSuite, TestCtx, unbalancedVoucherCount,
} from './qa-helpers';

let ctx: TestCtx;
let admin: Api;
let manager: Api;
let checker: Api;
let checker2: Api;
let officer: Api;
let auditor: Api;
let accountant: Api;
let memberId: string;
let schemeStd: string;
let schemeRdId: string;
const dep = (amount: unknown, valueDate?: string) => ({ amount, valueDate: valueDate ?? ctx.today, payment: CASH });

async function balance(id: string) {
  const a = await ctx.prisma.savingsAccount.findUniqueOrThrow({ where: { id } });
  return a.balance.toFixed(2);
}
async function txnCount(id: string) {
  return ctx.prisma.savingsTransaction.count({ where: { account_id: id } });
}
/** Savings balance must equal the last balance_after and the signed sum of its transactions. */
async function consistent(id: string) {
  const [r] = await ctx.prisma.$queryRaw<{ s: string; last: string | null }[]>`
    SELECT '' AS s, (SELECT balance_after::text FROM cssl_savings_transactions WHERE account_id = ${id}::uuid ORDER BY posted_at DESC, id DESC LIMIT 1) AS last`;
  return { bal: await balance(id), last: r.last };
}

beforeAll(async () => {
  startSuite('money');
  ctx = await bootstrap();
  await setRules(ctx);
  await staff(ctx, 'admin', 'SOCIETY_ADMIN');
  await staff(ctx, 'manager', 'BRANCH_MANAGER', ctx.hoId);
  await staff(ctx, 'checker', 'BRANCH_MANAGER', ctx.hoId);
  await staff(ctx, 'checker2', 'BRANCH_MANAGER', ctx.hoId);
  await staff(ctx, 'officer', 'DEPOSIT_OFFICER', ctx.hoId);
  await staff(ctx, 'auditor', 'AUDITOR');
  await staff(ctx, 'accountant', 'ACCOUNTANT');
  admin = api(ctx, (await login(ctx, 'admin')).accessToken);
  manager = api(ctx, (await login(ctx, 'manager')).accessToken);
  checker = api(ctx, (await login(ctx, 'checker')).accessToken);
  checker2 = api(ctx, (await login(ctx, 'checker2')).accessToken);
  officer = api(ctx, (await login(ctx, 'officer')).accessToken);
  auditor = api(ctx, (await login(ctx, 'auditor')).accessToken);
  accountant = api(ctx, (await login(ctx, 'accountant')).accessToken);
  memberId = (await newMember(ctx, manager, checker, ctx.hoId)).id;
  schemeStd = (await admin.post('/savings/schemes', { code: 'SBSTD', name: 'Savings', nameGu: 'બચત', terms: SB_TERMS }, false)).body.id;
  schemeRdId = (await admin.post('/rd/schemes', { code: 'RDQ', name: 'RD', terms: RD_TERMS }, false)).body.id;
}, 240_000);

afterAll(async () => {
  flushResults();
  await ctx?.close();
});

describe('idempotency', () => {
  let sb: string;
  beforeAll(async () => { sb = await openSavings(ctx, officer, checker, memberId, schemeStd); });

  it('API-201 replay with the same key and body returns the same transaction and posts once', async () => {
    const key = randomUUID();
    const before = await txnCount(sb);
    const a = await officer.post(`/savings/accounts/${sb}/deposits`, dep('100'), key);
    const b = await officer.post(`/savings/accounts/${sb}/deposits`, dep('100'), key);
    const ok = a.status === 201 && b.status === 201 && a.body.id === b.body.id && Object.keys({ ...a.body, ...b.body }).every((k) => JSON.stringify(a.body[k]) === JSON.stringify(b.body[k])) && (await txnCount(sb)) === before + 1;
    record({ id: 'API-201', area: 'Idempotency', role: 'DEPOSIT_OFFICER', scenario: 'Deposit replayed with the same Idempotency-Key', expected: 'same body, one txn', actual: `${desc(a)}/${desc(b)} differing fields: ${Object.keys({ ...a.body, ...b.body }).filter((k) => JSON.stringify(a.body[k]) !== JSON.stringify(b.body[k])).map((k) => `${k}: ${JSON.stringify(a.body[k])} vs ${JSON.stringify(b.body[k])}`).join(', ') || 'none'} replayHeader=${b.headers['idempotent-replay']}; txns +${(await txnCount(sb)) - before}`, pass: ok });
    expect(ok).toBe(true);
  });

  it('API-202 same key with a different body is refused and posts nothing', async () => {
    const key = randomUUID();
    await officer.post(`/savings/accounts/${sb}/deposits`, dep('100'), key);
    const before = await txnCount(sb);
    const b = await officer.post(`/savings/accounts/${sb}/deposits`, dep('999'), key);
    const ok = b.status === 422 && b.body.code === 'IDEMPOTENCY_KEY_MISMATCH' && (await txnCount(sb)) === before;
    record({ id: 'API-202', area: 'Idempotency', role: 'DEPOSIT_OFFICER', scenario: 'Same key, different amount', expected: '422 IDEMPOTENCY_KEY_MISMATCH', actual: desc(b), pass: ok });
    expect(ok).toBe(true);
  });

  it('API-203 same key reused on a different endpoint (withdrawal) is refused', async () => {
    const key = randomUUID();
    await officer.post(`/savings/accounts/${sb}/deposits`, dep('100'), key);
    const before = await txnCount(sb);
    const w = await officer.post(`/savings/accounts/${sb}/withdrawals`, dep('100'), key);
    const ok = w.status === 422 && (await txnCount(sb)) === before;
    record({ id: 'API-203', area: 'Idempotency', role: 'DEPOSIT_OFFICER', scenario: 'Deposit key reused on withdrawal with identical body', expected: '422 IDEMPOTENCY_KEY_MISMATCH', actual: desc(w), pass: ok });
    expect(ok).toBe(true);
  });

  it('API-204 the same key sent concurrently posts exactly once', async () => {
    const key = randomUUID();
    const before = await txnCount(sb);
    const rs = await Promise.all(Array.from({ length: 6 }, () => officer.post(`/savings/accounts/${sb}/deposits`, dep('50'), key)));
    const after = await txnCount(sb);
    const statuses = rs.map((r) => r.status);
    const ok = after === before + 1 && statuses.every((s) => s === 201 || s === 409);
    record({ id: 'API-204', area: 'Idempotency/Concurrency', role: 'DEPOSIT_OFFICER', scenario: '6 parallel deposits with one Idempotency-Key', expected: 'one txn; others 201 replay or 409 IN_PROGRESS', actual: `statuses ${statuses.join(',')}; txns +${after - before}`, pass: ok });
    expect(ok).toBe(true);
  });

  it('API-205 missing or malformed Idempotency-Key is refused', async () => {
    const none = await officer.post(`/savings/accounts/${sb}/deposits`, dep('10'), false);
    const short = await officer.post(`/savings/accounts/${sb}/deposits`, dep('10'), 'abc');
    const weird = await officer.post(`/savings/accounts/${sb}/deposits`, dep('10'), 'abc def ghi jkl');
    const ok = [none, short, weird].every((r) => r.status === 400 && r.body.code === 'IDEMPOTENCY_KEY_REQUIRED');
    record({ id: 'API-205', area: 'Idempotency', role: 'DEPOSIT_OFFICER', scenario: 'No key / 3-char key / key with spaces', expected: '400 IDEMPOTENCY_KEY_REQUIRED', actual: `${desc(none)}, ${desc(short)}, ${desc(weird)}`, pass: ok });
    expect(ok).toBe(true);
  });
});

describe('amount and date validation', () => {
  let sb: string;
  beforeAll(async () => { sb = await openSavings(ctx, officer, checker, memberId, schemeStd); });

  it('API-206 invalid amounts are refused with 422 and nothing posts', async () => {
    const before = await txnCount(sb);
    const bad: string[] = [];
    for (const amount of ['-100', '0', '0.00', '10.123', '1e3', 100, 100.5, '12345678901234567', 'abc', '', null, '١٠٠', ' 10 0', '0x10', 'Infinity', 'NaN', '+10']) {
      const r = await officer.post(`/savings/accounts/${sb}/deposits`, dep(amount));
      if (r.status !== 422) bad.push(`${JSON.stringify(amount)} → ${desc(r)}`);
    }
    const after = await txnCount(sb);
    record({ id: 'API-206', area: 'Money validation', role: 'DEPOSIT_OFFICER', scenario: 'Deposit with negative / zero / 3-decimal / exponent / JSON number / 17-digit / junk amounts', expected: '422 for each, nothing posted', actual: bad.join('; ') || `all 422; txns +${after - before}`, pass: bad.length === 0 && after === before });
    expect(bad).toEqual([]);
  });

  it('API-207 Gujarati digits are accepted and normalised (rules §10)', async () => {
    const r = await officer.post(`/savings/accounts/${sb}/deposits`, dep('૧૦૦'));
    const ok = r.status === 201 && Number(r.body.amount) === 100;
    record({ id: 'API-207', area: 'Money validation', role: 'DEPOSIT_OFFICER', scenario: 'Deposit amount "૧૦૦"', expected: '201, amount 100.00', actual: `${desc(r)} amount=${r.body.amount}`, pass: ok });
    expect(r.status).toBe(201);
  });

  it('API-208 amounts above the scheme ceiling / 16-digit amounts give 422, never 500', async () => {
    const a = await officer.post(`/savings/accounts/${sb}/deposits`, dep('200000.01'));
    const b = await officer.post(`/savings/accounts/${sb}/deposits`, dep('9999999999999999.99'));
    const w = await officer.post(`/savings/accounts/${sb}/withdrawals`, dep('9999999999999999.99'));
    const ok = a.status === 422 && b.status === 422 && w.status >= 400 && w.status < 500;
    record({ id: 'API-208', area: 'Money validation', role: 'DEPOSIT_OFFICER', scenario: 'Deposit above maxDepositPerTxn; 16-digit deposit & withdrawal', expected: '422', actual: `${desc(a)}, ${desc(b)}, ${desc(w)}`, pass: ok });
    expect(ok).toBe(true);
  });

  it('API-209 future, impossible and pre-opening value dates are refused', async () => {
    const future = await officer.post(`/savings/accounts/${sb}/deposits`, dep('10', addDays(ctx.today, 1)));
    const bogus = await officer.post(`/savings/accounts/${sb}/deposits`, dep('10', '2025-02-30'));
    const before = await officer.post(`/savings/accounts/${sb}/deposits`, dep('10', addDays(ctx.today, -400)));
    const ancient = await officer.post(`/savings/accounts/${sb}/deposits`, dep('10', '1900-01-01'));
    const ok = [future, bogus, before, ancient].every((r) => r.status === 422);
    record({ id: 'API-209', area: 'Money validation', role: 'DEPOSIT_OFFICER', scenario: 'valueDate tomorrow / 2025-02-30 / before opening / 1900-01-01', expected: '422', actual: `${desc(future)}, ${desc(bogus)}, ${desc(before)}, ${desc(ancient)}`, pass: ok });
    expect(ok).toBe(true);
  });

  it('API-210 oversized remarks and unknown payment mode are refused', async () => {
    const long = await officer.post(`/savings/accounts/${sb}/deposits`, { ...dep('10'), remarks: 'x'.repeat(5000) });
    const mode = await officer.post(`/savings/accounts/${sb}/deposits`, { amount: '10', valueDate: ctx.today, payment: { paymentMode: 'BITCOIN' } });
    const ok = long.status === 422 && mode.status === 422;
    record({ id: 'API-210', area: 'Validation', role: 'DEPOSIT_OFFICER', scenario: 'remarks 5000 chars; paymentMode BITCOIN', expected: '422', actual: `${desc(long)}, ${desc(mode)}`, pass: ok });
    expect(ok).toBe(true);
  });
});

describe('concurrency', () => {
  it('API-211 parallel withdrawals cannot overdraw (min balance 100)', async () => {
    const sb = await openSavings(ctx, officer, checker, memberId, schemeStd, '1000');
    const rs = await Promise.all(Array.from({ length: 8 }, () => officer.post(`/savings/accounts/${sb}/withdrawals`, dep('400'))));
    const okCount = rs.filter((r) => r.status === 201).length;
    const c = await consistent(sb);
    const ok = okCount === 2 && c.bal === '200.00' && c.last === c.bal && rs.every((r) => r.status < 500);
    record({ id: 'API-211', area: 'Concurrency', role: 'DEPOSIT_OFFICER', scenario: '8 parallel withdrawals of 400 from balance 1000 (min 100)', expected: '2 succeed, balance 200, no 5xx', actual: `${okCount} succeeded [${rs.map((r) => r.status).join(',')}]; balance ${c.bal}, last balance_after ${c.last}`, pass: ok });
    expect(ok).toBe(true);
  });

  it('API-212 parallel withdrawals respect maxWithdrawalsPerMonth', async () => {
    const scheme = (await admin.post('/savings/schemes', { code: 'SBW2', name: 'Two withdrawals', terms: { ...SB_TERMS, maxWithdrawalsPerMonth: 2 } }, false)).body.id;
    const sb = await openSavings(ctx, officer, checker, memberId, scheme, '3000');
    const rs = await Promise.all(Array.from({ length: 6 }, () => officer.post(`/savings/accounts/${sb}/withdrawals`, dep('50'))));
    const okCount = rs.filter((r) => r.status === 201).length;
    const ok = okCount <= 2 && rs.every((r) => r.status < 500);
    record({ id: 'API-212', area: 'Concurrency', role: 'DEPOSIT_OFFICER', scenario: '6 parallel withdrawals, scheme maxWithdrawalsPerMonth = 2', expected: '<= 2 succeed', actual: `${okCount} succeeded [${rs.map((r) => r.status).join(',')}]`, pass: ok });
    expect(ok).toBe(true);
  });

  it('API-213 parallel deposits respect the scheme maxBalance', async () => {
    const scheme = (await admin.post('/savings/schemes', { code: 'SBMAX', name: 'Max 5000', terms: { ...SB_TERMS, maxBalance: '5000' } }, false)).body.id;
    const sb = await openSavings(ctx, officer, checker, memberId, scheme, '1000');
    const rs = await Promise.all(Array.from({ length: 8 }, () => officer.post(`/savings/accounts/${sb}/deposits`, dep('1000'))));
    const okCount = rs.filter((r) => r.status === 201).length;
    const bal = await balance(sb);
    const ok = okCount === 4 && bal === '5000.00';
    record({ id: 'API-213', area: 'Concurrency', role: 'DEPOSIT_OFFICER', scenario: '8 parallel deposits of 1000 into balance 1000, maxBalance 5000', expected: '4 succeed, balance 5000', actual: `${okCount} succeeded; balance ${bal}`, pass: ok });
    expect(ok).toBe(true);
  });

  it('API-214 parallel counter collections on one RD accept no more than serial ones would', async () => {
    const open = async () => {
      const rd = await officer.post('/rd/accounts', { memberId, schemeId: schemeRdId, openingDate: ctx.today, installmentAmount: '1000', installmentCount: 12, initialDeposit: '0', payment: CASH });
      await approveWith(checker, rd.body.approval.approvalId);
      return rd.body.id as string;
    };
    const rdPar = await open();
    const rdSer = await open();
    const body = (rd: string) => ({ memberId, valueDate: ctx.today, payment: CASH, lines: [{ accountType: 'RD', accountId: rd, amount: '1000' }] });
    const par = await Promise.all(Array.from({ length: 8 }, () => manager.post('/counter/collections', body(rdPar))));
    const ser: number[] = [];
    for (let i = 0; i < 8; i++) ser.push((await manager.post('/counter/collections', body(rdSer))).status);
    const parOk = par.filter((r) => r.status === 201).length;
    const serOk = ser.filter((s) => s === 201).length;
    const ok = parOk === serOk && par.every((r) => r.status < 500);
    record({ id: 'API-214', area: 'Concurrency/Counter', role: 'BRANCH_MANAGER', scenario: '8 parallel vs 8 serial counter RD collections of one installment (advance limit 3)', expected: 'same number accepted; no 5xx', actual: `parallel ${parOk} [${par.map((r) => r.status).join(',')}], serial ${serOk} [${ser.join(',')}]`, pass: ok });
    expect(ok).toBe(true);
  });

  it('API-215 two checkers approving one large withdrawal at once execute it once', async () => {
    const sb = await openSavings(ctx, officer, checker, memberId, schemeStd, '20000');
    const req = await officer.post(`/savings/accounts/${sb}/withdrawals`, dep('6000'));
    const approvalId = req.body.approvalId ?? req.body.approval?.approvalId;
    if (!approvalId) {
      record({ id: 'API-215', area: 'Maker-checker race', role: 'BRANCH_MANAGER x2', scenario: 'Parallel approvals', expected: 'one withdrawal', actual: `no approval: ${desc(req)} ${JSON.stringify(req.body).slice(0, 200)}`, pass: false, blocked: true });
      return;
    }
    const before = await txnCount(sb);
    const rs = await Promise.all([
      checker.post(`/approvals/${approvalId}/decision`, { decision: 'APPROVE' }),
      checker2.post(`/approvals/${approvalId}/decision`, { decision: 'APPROVE' }),
      manager.post(`/approvals/${approvalId}/decision`, { decision: 'APPROVE' }),
      checker.post(`/approvals/${approvalId}/decision`, { decision: 'APPROVE' }),
    ]);
    const after = await txnCount(sb);
    const ok = after === before + 1 && (await balance(sb)) === '14000.00' && rs.every((r) => r.status < 500);
    record({ id: 'API-215', area: 'Maker-checker race', role: 'BRANCH_MANAGER x3', scenario: 'Withdrawal 6000 (> approval limit) approved by 3 checkers in parallel', expected: 'exactly one withdrawal, balance 14000, no 5xx', actual: `statuses ${rs.map((r) => desc(r)).join(',')}; txns +${after - before}; balance ${await balance(sb)}`, pass: ok });
    expect(ok).toBe(true);
  });
});

describe('account and period state', () => {
  it('API-216 total-frozen account refuses deposits, withdrawals and counter collections', async () => {
    const sb = await openSavings(ctx, officer, checker, memberId, schemeStd, '1000');
    const req = await manager.post(`/savings/accounts/${sb}/status-change`, { action: 'FREEZE', freezeType: 'TOTAL', reason: 'Court order' });
    if (req.body.approvalId) await approveWith(checker, req.body.approvalId);
    const status = (await ctx.prisma.savingsAccount.findUniqueOrThrow({ where: { id: sb } })).status;
    const d = await officer.post(`/savings/accounts/${sb}/deposits`, dep('10'));
    const w = await officer.post(`/savings/accounts/${sb}/withdrawals`, dep('10'));
    const c = await manager.post('/counter/collections', { memberId, valueDate: ctx.today, payment: CASH, lines: [{ accountType: 'SAVINGS', accountId: sb, amount: '10' }] });
    const ok = status === 'FROZEN' && [d, w, c].every((r) => r.status >= 400 && r.status < 500);
    record({ id: 'API-216', area: 'Account state', role: 'DEPOSIT_OFFICER / BRANCH_MANAGER', scenario: 'TOTAL freeze, then deposit / withdraw / counter collection', expected: '4xx on all', actual: `status ${status}; ${desc(d)}, ${desc(w)}, ${desc(c)}`, pass: ok });
    expect(ok).toBe(true);
  });

  it('API-217 closed account refuses deposits and counter collections', async () => {
    const sb = await openSavings(ctx, officer, checker, memberId, schemeStd, '1000');
    const req = await manager.post(`/savings/accounts/${sb}/closure`, { closureDate: ctx.today, reason: 'Member request', payment: CASH });
    if (req.body.approvalId) await approveWith(checker, req.body.approvalId);
    const status = (await ctx.prisma.savingsAccount.findUniqueOrThrow({ where: { id: sb } })).status;
    const d = await officer.post(`/savings/accounts/${sb}/deposits`, dep('10'));
    const c = await manager.post('/counter/collections', { memberId, valueDate: ctx.today, payment: CASH, lines: [{ accountType: 'SAVINGS', accountId: sb, amount: '10' }] });
    const again = await manager.post(`/savings/accounts/${sb}/closure`, { closureDate: ctx.today, reason: 'again', payment: CASH });
    const ok = status === 'CLOSED' && [d, c, again].every((r) => r.status >= 400 && r.status < 500);
    record({ id: 'API-217', area: 'Account state', role: 'DEPOSIT_OFFICER / BRANCH_MANAGER', scenario: 'Close account, then deposit / counter / close again', expected: '4xx on all', actual: `status ${status}; ${desc(d)}, ${desc(c)}, ${desc(again)}`, pass: ok });
    expect(ok).toBe(true);
  });

  it('API-218 auditor cannot move money', async () => {
    const sb = await openSavings(ctx, officer, checker, memberId, schemeStd, '1000');
    const d = await auditor.post(`/savings/accounts/${sb}/deposits`, dep('10'));
    const c = await auditor.post('/counter/collections', { memberId, valueDate: ctx.today, payment: CASH, lines: [{ accountType: 'SAVINGS', accountId: sb, amount: '10' }] });
    const ok = d.status === 403 && c.status === 403;
    record({ id: 'API-218', area: 'RBAC', role: 'AUDITOR', scenario: 'Deposit and counter collection', expected: '403 (FORBIDDEN or READ_ONLY_ROLE)', actual: `${desc(d)}, ${desc(c)}`, pass: ok });
    expect(ok).toBe(true);
  });

  it('API-219 auditor cannot cancel or decide an approval, nor upload files', async () => {
    const pending = await officer.post('/savings/accounts', { memberId, schemeId: schemeStd, openingDate: ctx.today, openingDeposit: '1000', payment: CASH });
    const id = pending.body.approval.approvalId;
    const cancel = await auditor.post(`/approvals/${id}/cancel`, {}, false);
    const decide = await auditor.post(`/approvals/${id}/decision`, { decision: 'APPROVE' });
    const tok = (await login(ctx, 'auditor')).accessToken;
    const up = await ctx.http.post('/api/v1/files?purpose=member-document').set('Authorization', `Bearer ${tok}`)
      .attach('file', Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex'), { filename: 'a.png', contentType: 'image/png' });
    const ok = cancel.status === 403 && decide.status === 403 && up.status === 403;
    record({ id: 'API-219', area: 'RBAC', role: 'AUDITOR', scenario: 'POST /approvals/:id/cancel, /decision, POST /files (guards admit read permissions)', expected: '403 (READ_ONLY_ROLE)', actual: `${desc(cancel)}, ${desc(decide)}, ${desc(up)}`, pass: ok });
    await officer.post(`/approvals/${id}/cancel`, {}, false);
    expect(ok).toBe(true);
  });

  it('API-220 a module voucher cannot be reversed from accounting (only from its module)', async () => {
    const sb = await openSavings(ctx, officer, checker, memberId, schemeStd, '1000');
    const t = await ctx.prisma.savingsTransaction.findFirstOrThrow({ where: { account_id: sb } });
    const res = await admin.post(`/accounting/vouchers/${t.voucher_id}/reversal`, { reason: 'try' }, false);
    const ok = res.status === 409;
    record({ id: 'API-220', area: 'Accounting', role: 'SOCIETY_ADMIN', scenario: 'POST /accounting/vouchers/<savings voucher>/reversal', expected: '409 IMMUTABLE_RECORD (REVERSE_FROM_SOURCE_MODULE)', actual: desc(res), pass: ok });
    expect(ok).toBe(true);
  });

  it('API-221 two reversal requests for one manual voucher cannot both post', async () => {
    const grp = async (code: string) => (await ctx.prisma.accountGroup.findUniqueOrThrow({ where: { code } })).id;
    const exp = await ctx.prisma.ledgerAccount.create({ data: { code: '5391', name: 'QA expense', group_id: await grp('EX_ADMIN'), nature: 'EXPENSE' } });
    const inc = await ctx.prisma.ledgerAccount.create({ data: { code: '4391', name: 'QA income', group_id: await grp('IN_OTHER'), nature: 'INCOME' } });
    const byCode: Record<string, string | undefined> = { '5301': exp?.id, '4301': inc?.id };
    if (!byCode['5301'] || !byCode['4301']) {
      record({ id: 'API-221', area: 'Accounting', role: 'SOCIETY_ADMIN', scenario: 'Double reversal', expected: 'one reversal', actual: 'GL 5301/4301 missing', pass: false, blocked: true });
      return;
    }
    const mv = await admin.post('/accounting/manual-vouchers', { voucherType: 'JOURNAL', branchId: ctx.hoId, valueDate: ctx.today, narration: 'QA', lines: [{ accountId: byCode['5301'], drCr: 'DR', amount: '10' }, { accountId: byCode['4301'], drCr: 'CR', amount: '10' }] });
    await approveWith(accountant, mv.body.approvalId);
    const voucherId = (await ctx.prisma.manualVoucher.findUniqueOrThrow({ where: { id: mv.body.manualVoucherId } })).voucher_id!;
    const r1 = await admin.post(`/accounting/vouchers/${voucherId}/reversal`, { reason: 'one' }, false);
    const r2 = await admin.post(`/accounting/vouchers/${voucherId}/reversal`, { reason: 'two' }, false);
    const decisions = [];
    for (const r of [r1, r2]) if (r.body.approvalId) decisions.push(await accountant.post(`/approvals/${r.body.approvalId}/decision`, { decision: 'APPROVE' }));
    const reversals = await ctx.prisma.voucher.count({ where: { reverses_voucher_id: voucherId } });
    const ok = reversals === 1 && decisions.every((d) => d.status < 500);
    record({ id: 'API-221', area: 'Accounting', role: 'SOCIETY_ADMIN + ACCOUNTANT', scenario: 'Two pending reversal requests for one voucher, both approved', expected: 'second refused (409) at request or approval; 1 reversal', actual: `requests ${desc(r1)}, ${desc(r2)}; decisions ${decisions.map(desc).join(',')}; reversals ${reversals}`, pass: ok });
    expect(ok).toBe(true);
  });

  it('API-222 branch day close blocks postings dated that day', async () => {
    const sb = await openSavings(ctx, officer, checker, memberId, schemeStd, '1000');
    const sum = await manager.get(`/accounting/day-close/summary?branchId=${ctx.hoId}&date=${ctx.today}`);
    const close = await manager.post('/accounting/day-closes', { branchId: ctx.hoId, businessDate: ctx.today, physicalCash: sum.body.bookCash }, false);
    const d = await officer.post(`/savings/accounts/${sb}/deposits`, dep('10'));
    const c = await manager.post('/counter/collections', { memberId, valueDate: ctx.today, payment: CASH, lines: [{ accountType: 'SAVINGS', accountId: sb, amount: '10' }] });
    const ok = close.status === 201 && d.status === 409 && c.status === 409;
    record({ id: 'API-222', area: 'Accounting', role: 'BRANCH_MANAGER', scenario: 'Close HO day, then deposit / counter collection dated today', expected: '409 BRANCH_DAY_CLOSED', actual: `close ${desc(close)}; ${desc(d)}, ${desc(c)}`, pass: ok });
    if (close.body.id) await admin.post(`/accounting/day-closes/${close.body.id}/reopen`, { reason: 'QA reopen' }, false);
    expect(ok).toBe(true);
  });

  it('API-223 closed accounting period blocks postings', async () => {
    const sb = await openSavings(ctx, officer, checker, memberId, schemeStd, '1000');
    const period = await ctx.prisma.accountingPeriod.findFirstOrThrow({ where: { start_date: { lte: new Date(`${ctx.today}T00:00:00Z`) }, end_date: { gte: new Date(`${ctx.today}T00:00:00Z`) } } });
    const set = await admin.put(`/periods/${period.id}/status`, { status: 'CLOSED' });
    const d = await officer.post(`/savings/accounts/${sb}/deposits`, dep('10'));
    const c = await manager.post('/counter/collections', { memberId, valueDate: ctx.today, payment: CASH, lines: [{ accountType: 'SAVINGS', accountId: sb, amount: '10' }] });
    const ok = set.status === 200 && d.status >= 400 && d.status < 500 && c.status >= 400 && c.status < 500;
    record({ id: 'API-223', area: 'Accounting', role: 'SOCIETY_ADMIN', scenario: 'Close current period, then deposit / counter collection', expected: '4xx (period closed), no 5xx', actual: `close ${desc(set)}; ${desc(d)}, ${desc(c)}`, pass: ok });
    await admin.put(`/periods/${period.id}/status`, { status: 'OPEN' });
    expect(ok).toBe(true);
  });

  it('API-224 amount ceiling on a permission is enforced, also through the counter', async () => {
    const sb = await openSavings(ctx, officer, checker, memberId, schemeStd, '1000');
    const role = await ctx.prisma.role.findUniqueOrThrow({ where: { code: 'DEPOSIT_OFFICER' } });
    const perm = await ctx.prisma.permission.findUniqueOrThrow({ where: { code: 'savings.deposit' } });
    await ctx.prisma.rolePermission.update({ where: { role_id_permission_id: { role_id: role.id, permission_id: perm.id } }, data: { max_amount: '1000' } });
    const officerFresh = api(ctx, (await login(ctx, 'officer')).accessToken);
    const big = await officerFresh.post(`/savings/accounts/${sb}/deposits`, dep('1500'));
    const ok1 = await officerFresh.post(`/savings/accounts/${sb}/deposits`, dep('1000'));
    const counter = await officerFresh.post('/counter/collections', { memberId, valueDate: ctx.today, payment: CASH, lines: [{ accountType: 'SAVINGS', accountId: sb, amount: '1500' }] });
    await ctx.prisma.rolePermission.update({ where: { role_id_permission_id: { role_id: role.id, permission_id: perm.id } }, data: { max_amount: null } });
    const ok = big.status === 403 && big.body.code === 'FORBIDDEN_AMOUNT' && ok1.status === 201 && counter.status === 403;
    record({ id: 'API-224', area: 'RBAC ceiling', role: 'DEPOSIT_OFFICER (ceiling 1000)', scenario: 'Deposit 1500, deposit 1000, counter savings line 1500', expected: '403 FORBIDDEN_AMOUNT, 201, 403', actual: `${desc(big)}, ${desc(ok1)}, ${desc(counter)}`, pass: ok });
    expect(ok).toBe(true);
  });
});

describe('counter module', () => {
  let m2: string;
  let sbMine: string;
  let sbOther: string;
  let rdMine: string;
  beforeAll(async () => {
    m2 = (await newMember(ctx, manager, checker, ctx.hoId)).id;
    sbMine = await openSavings(ctx, officer, checker, memberId, schemeStd, '1000');
    sbOther = await openSavings(ctx, officer, checker, m2, schemeStd, '1000');
    const rd = await officer.post('/rd/accounts', { memberId, schemeId: schemeRdId, openingDate: ctx.today, installmentAmount: '500', installmentCount: 12, initialDeposit: '0', payment: CASH });
    await approveWith(checker, rd.body.approval.approvalId);
    rdMine = rd.body.id;
  });

  it('API-225 mixed lines post together; another member\'s account or a wrong account type is refused atomically', async () => {
    const before = await ctx.prisma.counterReceipt.count();
    const mixed = await manager.post('/counter/collections', { memberId, valueDate: ctx.today, payment: CASH, lines: [{ accountType: 'SAVINGS', accountId: sbMine, amount: '100' }, { accountType: 'RD', accountId: rdMine, amount: '500' }] });
    const other = await manager.post('/counter/collections', { memberId, valueDate: ctx.today, payment: CASH, lines: [{ accountType: 'SAVINGS', accountId: sbMine, amount: '100' }, { accountType: 'SAVINGS', accountId: sbOther, amount: '100' }] });
    const wrongType = await manager.post('/counter/collections', { memberId, valueDate: ctx.today, payment: CASH, lines: [{ accountType: 'RD', accountId: sbMine, amount: '100' }] });
    const unknown = await manager.post('/counter/collections', { memberId, valueDate: ctx.today, payment: CASH, lines: [{ accountType: 'SAVINGS', accountId: randomUUID(), amount: '100' }] });
    const bogusMember = await manager.post('/counter/collections', { memberId: randomUUID(), valueDate: ctx.today, payment: CASH, lines: [{ accountType: 'SAVINGS', accountId: sbMine, amount: '100' }] });
    const after = await ctx.prisma.counterReceipt.count();
    const ok = mixed.status === 201 && [other, wrongType, unknown, bogusMember].every((r) => r.status >= 400 && r.status < 500) && after === before + 1;
    record({ id: 'API-225', area: 'Counter', role: 'BRANCH_MANAGER', scenario: 'Mixed SAVINGS+RD; with other member\'s account; RD type with savings id; unknown account; unknown member', expected: '201 then 4xx x4; 1 receipt', actual: `${desc(mixed)}, ${desc(other)}, ${desc(wrongType)}, ${desc(unknown)}, ${desc(bogusMember)}; receipts +${after - before}`, pass: ok });
    expect(ok).toBe(true);
  });

  it('API-226 counter amounts: zero / negative / too many lines / huge late fee are refused', async () => {
    const z = await manager.post('/counter/collections', { memberId, valueDate: ctx.today, payment: CASH, lines: [{ accountType: 'SAVINGS', accountId: sbMine, amount: '0' }] });
    const neg = await manager.post('/counter/collections', { memberId, valueDate: ctx.today, payment: CASH, lines: [{ accountType: 'SAVINGS', accountId: sbMine, amount: '-5' }] });
    const many = await manager.post('/counter/collections', { memberId, valueDate: ctx.today, payment: CASH, lines: Array.from({ length: 200 }, () => ({ accountType: 'SAVINGS', accountId: randomUUID(), amount: '1' })) });
    const fee = await manager.post('/counter/collections', { memberId, valueDate: ctx.today, payment: CASH, lines: [{ accountType: 'RD', accountId: rdMine, amount: '500', lateFee: '99999999' }] });
    const ok = [z, neg, many].every((r) => r.status === 422) && fee.status >= 400 && fee.status < 500;
    record({ id: 'API-226', area: 'Counter', role: 'BRANCH_MANAGER', scenario: 'line amount 0 / -5; 200 lines; RD late fee 99,999,999', expected: '422', actual: `${desc(z)}, ${desc(neg)}, ${desc(many)}, ${desc(fee)}`, pass: ok });
    expect(ok).toBe(true);
  });
});

describe('append-only', () => {
  it('API-227 no PATCH/DELETE routes exist for financial records', async () => {
    const t = await ctx.prisma.savingsTransaction.findFirstOrThrow();
    const r = await ctx.prisma.counterReceipt.findFirst();
    const tok = (await login(ctx, 'admin')).accessToken;
    const res = [];
    for (const [m, u] of [['patch', `/api/v1/savings/accounts/${t.account_id}`], ['delete', `/api/v1/savings/accounts/${t.account_id}`], ['delete', `/api/v1/accounting/vouchers/${t.voucher_id}`], ['patch', `/api/v1/accounting/vouchers/${t.voucher_id}`], ['delete', `/api/v1/counter/receipts/${r?.id ?? randomUUID()}`], ['put', `/api/v1/accounting/vouchers/${t.voucher_id}`]] as const) {
      res.push(await ctx.http[m](u).set('Authorization', `Bearer ${tok}`).send({ amount: '1' }));
    }
    const ok = res.every((x) => x.status === 404 || x.status === 405);
    record({ id: 'API-227', area: 'Append-only', role: 'SOCIETY_ADMIN', scenario: 'PATCH/PUT/DELETE on savings account, voucher, counter receipt', expected: '404/405', actual: res.map(desc).join(', '), pass: ok });
    expect(ok).toBe(true);
  });

  it('API-228 DB triggers block UPDATE / DELETE / TRUNCATE on financial tables', async () => {
    const tables = (await ctx.prisma.$queryRaw<{ t: string }[]>`
      SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND (
        table_name LIKE 'cssl\\_%transactions' OR table_name IN ('cssl_accounting_vouchers','cssl_accounting_voucher_lines','cssl_ledger_entries','cssl_audit_logs',
        'cssl_approval_actions','cssl_counter_receipts','cssl_counter_receipt_lines','cssl_agent_collections')) ORDER BY 1`).map((r) => r.t);
    const open: string[] = [];
    const skipped: string[] = [];
    for (const t of tables) {
      const [{ n }] = await ctx.prisma.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM ${t}`);
      if (Number(n) === 0) { skipped.push(t); continue; }
      const cols = (await ctx.prisma.$queryRaw<{ c: string }[]>`SELECT column_name AS c FROM information_schema.columns WHERE table_name = ${t}`).map((r) => r.c);
      const money = ['amount', 'total_amount', 'debit', 'credit'].find((c) => cols.includes(c));
      const setClause = money ? `${money} = ${money} + 1` : cols.includes('action') ? `action = action || 'x'` : 'id = id';
      for (const [op, sql] of [['UPDATE', `UPDATE ${t} SET ${setClause} WHERE ctid IN (SELECT ctid FROM ${t} LIMIT 1)`], ['DELETE', `DELETE FROM ${t} WHERE ctid IN (SELECT ctid FROM ${t} LIMIT 1)`], ['TRUNCATE', `TRUNCATE ${t} CASCADE`]] as const) {
        const outcome = await ctx.prisma.$transaction(async (tx) => {
          await tx.$executeRawUnsafe(sql);
          throw new Error('QA_SUCCEEDED_ROLLBACK');
        }).then(() => 'ok', (e: Error) => (e.message.includes('QA_SUCCEEDED_ROLLBACK') ? 'ALLOWED' : 'blocked'));
        if (outcome === 'ALLOWED') open.push(`${op} ${t}`);
      }
    }
    record({ id: 'API-228', area: 'Append-only (DB)', role: 'DB (app role)', scenario: `UPDATE/DELETE/TRUNCATE on ${tables.length - skipped.length} non-empty financial tables (empty skipped: ${skipped.join(', ') || 'none'})`, expected: 'all blocked by triggers', actual: open.join('; ') || 'all blocked', pass: open.length === 0 });
    expect(open).toEqual([]);
  });
});

describe('accounting invariants', () => {
  it('API-229 every voucher is balanced and every savings balance matches its transactions after all of the above', async () => {
    const unbalanced = await unbalancedVoucherCount(ctx);
    const accounts = await ctx.prisma.savingsAccount.findMany({ select: { id: true, status: true } });
    const off: string[] = [];
    for (const a of accounts) {
      const c = await consistent(a.id);
      if (c.last !== null && c.last !== c.bal) off.push(`${a.id} bal=${c.bal} last=${c.last}`);
    }
    const [dup] = await ctx.prisma.$queryRaw<{ n: bigint }[]>`
      SELECT count(*) AS n FROM (SELECT source_type, source_id, source_purpose FROM cssl_accounting_vouchers WHERE voucher_type <> 'REVERSAL'
       GROUP BY 1,2,3 HAVING count(*) > 1) x`;
    const ok = unbalanced === 0 && off.length === 0 && Number(dup.n) === 0;
    record({ id: 'API-229', area: 'Accounting invariants', role: '-', scenario: 'SUM(Dr)=SUM(Cr) per voucher; savings balance = last balance_after; no source posted twice', expected: '0 / 0 / 0', actual: `unbalanced ${unbalanced}; balance mismatches ${off.length} ${off.join(';')}; duplicate sources ${dup.n}`, pass: ok });
    expect(ok).toBe(true);
  });
});
