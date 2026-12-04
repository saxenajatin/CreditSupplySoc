/**
 * Phase 8 exit criteria: fixed deposits.
 *  - interest and maturity match the financial-engine golden values (cumulative, quarterly and monthly payouts,
 *    premature closure with slab rate, penalty and netting of interest already posted)
 *  - TDS posts to the TDS payable account (and a Form 15G / 15H declaration stops it)
 *  - renewals preserve history (old deposit closed and linked; new deposit funded by transfer in the same voucher)
 * plus maker-checker, the processing job, interest payment, reports, PDFs, branch scope and ledger reconciliation.
 */
import { randomUUID } from 'node:crypto';
import { createFinancialYear, toDbDate } from '@cssl/database';
import { FdService } from '../src/modules/fd/fd.service';
import { api, bootstrap, login, memberInput, setRules, staff, TestCtx } from './helpers';

let ctx: TestCtx;
let officer: ReturnType<typeof api>;
let checker: ReturnType<typeof api>;
let manager: ReturnType<typeof api>;
let admin: ReturnType<typeof api>;
let accountant: ReturnType<typeof api>;
let memberId: string;
let schemeId: string;

const TERMS = {
  interestTypes: ['CUMULATIVE', 'NON_CUMULATIVE'], payoutFrequencies: ['MONTHLY', 'QUARTERLY', 'YEARLY'], payoutInterestMethod: 'DAY_COUNT',
  cumulativeMethod: 'COMPOUND', compoundingFrequency: 'QUARTERLY', brokenPeriod: 'FRACTIONAL_COMPOUND', dayCountBasis: 'ACT_365F',
  roundingMode: 'HALF_UP', roundingUnit: '0.01', minAmount: '1000', maxAmount: null, amountMultiple: '100', minTenureDays: 7, maxTenureDays: 3660,
  rateSlabs: [{ minDays: 7, ratePercent: '7' }], seniorCitizenExtraRate: '0.5', seniorCitizenAge: 60, tdsApplicable: true,
  prematureAllowed: true, lockInDays: 7, prematureRateBasis: 'COMPLETED_TENURE_SLAB', capAtContractedRate: true, prematurePenaltyRate: '1',
  minimumDaysForInterest: 7, renewalAllowed: true,
};
const SLABS = [{ minDays: 7, ratePercent: '3.5' }, { minDays: 46, ratePercent: '4.5' }, { minDays: 180, ratePercent: '6' }, { minDays: 365, ratePercent: '7.5' }];
const TDS_POLICY = {
  enabled: true, thresholdAmount: '40000', seniorCitizenThresholdAmount: '50000', seniorCitizenAge: 60, ratePercent: '10', noPanRatePercent: '20',
  roundingMode: 'HALF_UP', roundingUnit: '1',
};
const CASH = { paymentMode: 'CASH' };
const CUM = { tenureMonths: 12, tenureDays: 0, interestType: 'CUMULATIVE', payoutFrequency: null };
const QTR = { tenureMonths: 12, tenureDays: 0, interestType: 'NON_CUMULATIVE', payoutFrequency: 'QUARTERLY' };

async function approve(approvalId: string) {
  const res = await checker.post(`/approvals/${approvalId}/decision`, { decision: 'APPROVE' });
  expect(res.status).toBe(200);
  return res;
}

async function createScheme(code: string, overrides: Record<string, unknown> = {}) {
  const res = await admin.post('/fd/schemes', { code, name: `FD ${code}`, nameGu: 'ફિક્સ્ડ ડિપોઝિટ', terms: { ...TERMS, ...overrides } }, false);
  expect(res.status).toBe(201);
  return res.body.id as string;
}

async function newMember(overrides: Record<string, unknown> = {}) {
  const created = await officer.post('/members', memberInput(ctx.hoId, ctx.today, overrides));
  expect(created.status).toBe(201);
  await approve(created.body.approval.approvalId);
  await ctx.prisma.member.update({ where: { id: created.body.id }, data: { admission_date: toDbDate('2020-01-01') } });
  return created.body.id as string;
}

async function openDeposit(opts: { member?: string; scheme?: string; date: string; principal?: string; deposit?: Record<string, unknown> }) {
  const res = await officer.post('/fd/accounts', {
    memberId: opts.member ?? memberId, schemeId: opts.scheme ?? schemeId, openingDate: opts.date, principal: opts.principal ?? '100000',
    ...(opts.deposit ?? CUM), payment: CASH,
  });
  expect(res.status).toBe(201);
  await approve(res.body.approval.approvalId);
  return res.body.id as string;
}

const account = (id: string) => ctx.prisma.fdAccount.findUniqueOrThrow({ where: { id } });
const iso = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;
const money = (v: { toFixed(n: number): string }) => v.toFixed(2);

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

async function closeAndApprove(id: string, body: Record<string, unknown>) {
  const req = await manager.post(`/fd/accounts/${id}/closure`, { reason: 'Member request', payment: CASH, ...body });
  expect(req.status).toBe(201);
  expect(req.body.status).toBe('PENDING');
  return approve(req.body.approvalId);
}

async function runJob() {
  const res = await accountant.post('/fd/runs', {});
  expect(res.status).toBe(201);
  for (let i = 0; i < 200; i++) {
    const run = await accountant.get(`/fd/runs/${res.body.id}`);
    if (run.body.status === 'COMPLETED' || run.body.status === 'FAILED') return run.body;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('FD run did not finish');
}

/**
 * Post the scheduled payouts due up to `upTo` through the service itself. The processing job always runs "as of
 * today", so this is the only way to reproduce a deposit observed part-way through its life (used for the
 * premature-closure golden values, which need exactly the first quarterly payout posted).
 */
async function postPayoutsUpTo(id: string, upTo: string) {
  const fd = ctx.app.get(FdService) as unknown as {
    postDuePayouts: (tx: unknown, a: unknown, upTo: string, actor: { createdBy: string }) => Promise<unknown>;
  };
  const user = await ctx.prisma.user.findUniqueOrThrow({ where: { username: 'accountant' } });
  await ctx.prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM cssl_fd_accounts WHERE id = ${id}::uuid FOR UPDATE`;
    const a = await tx.fdAccount.findUniqueOrThrow({ where: { id } });
    await fd.postDuePayouts(tx, a, upTo, { createdBy: user.id });
  });
}

beforeAll(async () => {
  ctx = await bootstrap();
  await setRules(ctx);
  await ctx.prisma.systemSetting.create({ data: { key: 'tds.policy', scope_key: '*', effective_from: toDbDate('2000-01-01'), value: TDS_POLICY } });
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

  // The golden deposits run from Jan 2025: financial years 2024-25 and 2025-26 must exist next to the current one.
  const society = await ctx.prisma.society.findFirstOrThrow();
  for (const start of ['2024-04-01', '2025-04-01']) {
    if (!(await ctx.prisma.financialYear.findFirst({ where: { start_date: toDbDate(start) } }))) {
      await createFinancialYear(ctx.prisma, { societyId: society.id, startDate: start, fyStartMonth: 4 });
    }
  }
  memberId = await newMember();
  schemeId = await createScheme('FDQ');
});
afterAll(async () => ctx?.close());

describe('schemes', () => {
  it('validates terms', async () => {
    const noPayout = await admin.post('/fd/schemes', { code: 'BAD1', name: 'Bad', terms: { ...TERMS, payoutFrequencies: [] } }, false);
    expect(noPayout.status).toBe(422);
    expect(noPayout.body.details).toEqual(expect.arrayContaining([expect.objectContaining({ field: 'terms.payoutFrequencies' })]));
    const dupSlab = await admin.post('/fd/schemes', { code: 'BAD2', name: 'Bad', terms: { ...TERMS, rateSlabs: [{ minDays: 7, ratePercent: '5' }, { minDays: 7, ratePercent: '6' }] } }, false);
    expect(dupSlab.body.details).toEqual(expect.arrayContaining([expect.objectContaining({ field: 'terms.rateSlabs.1.minDays', code: 'validation:duplicate' })]));
    const tenure = await admin.post('/fd/schemes', { code: 'BAD3', name: 'Bad', terms: { ...TERMS, minTenureDays: 400, maxTenureDays: 100 } }, false);
    expect(tenure.body.details).toEqual(expect.arrayContaining([expect.objectContaining({ field: 'terms.maxTenureDays' })]));
  });

  it('rejects a duplicate code and keeps the code of a scheme in use', async () => {
    const dup = await admin.post('/fd/schemes', { code: 'fdq', name: 'Again', terms: TERMS }, false);
    expect(dup.body.code).toBe('FD_SCHEME_CODE_EXISTS');
    const id = await createScheme('FDUSE');
    await openDeposit({ scheme: id, date: ctx.today });
    const rename = await admin.put(`/fd/schemes/${id}`, { code: 'FDUSE2', name: 'FD', terms: TERMS });
    expect(rename.status).toBe(409);
    const rate = await admin.put(`/fd/schemes/${id}`, { code: 'FDUSE', name: 'FD', terms: { ...TERMS, rateSlabs: [{ minDays: 7, ratePercent: '8' }] } });
    expect(rate.status).toBe(200);
  });

  it('every FD event has an accounting mapping', async () => {
    const res = await admin.get('/accounting/mappings');
    expect(res.body.missing).toEqual([]);
  });
});

describe('golden values (exit criterion)', () => {
  const preview = async (body: Record<string, unknown>, scheme = schemeId, member = memberId) => {
    const res = await officer.post('/fd/preview', { memberId: member, schemeId: scheme, openingDate: '2025-04-01', principal: '100000', ...body });
    expect(res.status).toBe(201);
    return res.body as { maturityDate: string; ratePercent: string; totalInterest: string; maturityAmount: string; payouts: { date: string; interest: string }[] };
  };

  it('cumulative: 100000 @ 7% compounded quarterly for 1 year = 107185.90', async () => {
    const r = await preview(CUM);
    expect(r).toMatchObject({ maturityDate: '2026-04-01', ratePercent: '7', totalInterest: '7185.90', maturityAmount: '107185.90' });
    expect(r.payouts).toEqual([]);
  });

  it('quarterly payouts by actual days: 1745.21, 1764.38, 1764.38, 1726.03', async () => {
    const r = await preview(QTR);
    expect(r.payouts.map((p) => [p.date, p.interest])).toEqual([
      ['2025-07-01', '1745.21'], ['2025-10-01', '1764.38'], ['2026-01-01', '1764.38'], ['2026-04-01', '1726.03'],
    ]);
    expect(r.totalInterest).toBe('7000.00');
  });

  it('monthly PERIODIC payouts: 583.33, the last absorbing rounding (583.37)', async () => {
    const periodic = await createScheme('FDPER', { payoutInterestMethod: 'PERIODIC' });
    const r = await preview({ ...QTR, payoutFrequency: 'MONTHLY' }, periodic);
    expect(r.payouts).toHaveLength(12);
    expect(r.payouts[0].interest).toBe('583.33');
    expect(r.payouts[11].interest).toBe('583.37');
  });

  it('the contracted rate comes from the tenure slab plus the senior-citizen extra', async () => {
    const slabbed = await createScheme('FDSLAB', { rateSlabs: SLABS });
    expect((await preview({ ...CUM, tenureMonths: 6 }, slabbed)).ratePercent).toBe('6');
    expect((await preview({ ...CUM, tenureMonths: 0, tenureDays: 30 }, slabbed)).ratePercent).toBe('3.5');
    const senior = await newMember({ birthDate: '1950-01-01' });
    expect((await preview(CUM, slabbed, senior)).ratePercent).toBe('8');
  });

  it('the opened deposit stores exactly the engine plan, and its payout schedule cannot be edited', async () => {
    const id = await openDeposit({ date: '2025-04-01', deposit: QTR });
    const a = await account(id);
    expect(a.account_no).toMatch(/^HO\/FD\/\d{6}$/);
    expect(iso(a.maturity_date)).toBe('2026-04-01');
    expect(money(a.interest_rate)).toBe('7.00');
    expect(money(a.total_interest)).toBe('7000.00');
    const payouts = await ctx.prisma.fdPayout.findMany({ where: { account_id: id }, orderBy: { payout_no: 'asc' } });
    expect(payouts.map((p) => money(p.interest))).toEqual(['1745.21', '1764.38', '1764.38', '1726.03']);
    await expect(ctx.prisma.fdPayout.update({ where: { id: payouts[0].id }, data: { interest: '1.00' } })).rejects.toThrow(/IMMUTABLE_RECORD/);
    await expect(ctx.prisma.fdPayout.delete({ where: { id: payouts[0].id } })).rejects.toThrow(/IMMUTABLE_RECORD/);
  });
});

describe('opening', () => {
  it('enforces amount, tenure, payout and date rules', async () => {
    const base = { memberId, schemeId, openingDate: ctx.today, principal: '100000', ...CUM, payment: CASH };
    expect((await officer.post('/fd/accounts', { ...base, principal: '500' })).body).toMatchObject({ code: 'FD_TERMS_VIOLATION', params: { field: 'principal', min: '1000.00' } });
    expect((await officer.post('/fd/accounts', { ...base, principal: '1050' })).body).toMatchObject({ code: 'FD_TERMS_VIOLATION', params: { multiple: '100.00' } });
    expect((await officer.post('/fd/accounts', { ...base, tenureMonths: 121 })).body).toMatchObject({ code: 'FD_TERMS_VIOLATION', params: { field: 'tenure' } });
    expect((await officer.post('/fd/accounts', { ...base, ...QTR, payoutFrequency: 'HALF_YEARLY' })).body).toMatchObject({ code: 'FD_TERMS_VIOLATION', params: { field: 'payoutFrequency' } });
    expect((await officer.post('/fd/accounts', { ...base, openingDate: '2019-01-01' })).body.code).toBe('FD_VALUE_DATE_INVALID');
    const noPayout = await officer.post('/fd/accounts', { ...base, interestType: 'NON_CUMULATIVE', payoutFrequency: '' });
    expect(noPayout.body.details).toEqual(expect.arrayContaining([expect.objectContaining({ field: 'payoutFrequency' })]));
  });

  it('needs a checker; nothing posts before approval; rejection marks the deposit rejected', async () => {
    const res = await officer.post('/fd/accounts', { memberId, schemeId, openingDate: ctx.today, principal: '25000', ...CUM, payment: CASH });
    expect(res.status).toBe(201);
    expect(await account(res.body.id)).toMatchObject({ status: 'PENDING_APPROVAL', account_no: null });
    expect(await ctx.prisma.fdTransaction.count({ where: { account_id: res.body.id } })).toBe(0);
    expect((await officer.post(`/approvals/${res.body.approval.approvalId}/decision`, { decision: 'APPROVE' })).status).toBe(403);
    await checker.post(`/approvals/${res.body.approval.approvalId}/decision`, { decision: 'REJECT', remarks: 'Wrong amount' });
    expect((await account(res.body.id)).status).toBe('REJECTED');
  });

  it('approval posts a balanced receipt (Dr cash, Cr fixed deposits)', async () => {
    const id = await openDeposit({ date: ctx.today, principal: '50000' });
    const txn = await ctx.prisma.fdTransaction.findFirstOrThrow({ where: { account_id: id } });
    expect(await voucherLines({ source_type: 'FD_TXN', source_id: txn.id })).toEqual({ '1001': { dr: '50000.00', cr: '0.00' }, '2103': { dr: '0.00', cr: '50000.00' } });
    const a = await account(id);
    expect(a.status).toBe('ACTIVE');
    expect(money(a.balance)).toBe('50000.00');
  });
});

// Runs before any processing job: the processing job would post every payout of these deposits (all are due by now).
describe('premature closure (exit criterion: engine golden values)', () => {
  // 100000 non-cumulative quarterly from 1 Jan 2025 at 7.5% (365-day slab). Slabs 7→3.5, 46→4.5, 180→6, 365→7.5,
  // capped at the contracted rate, 1 point penalty. First quarter (90 days) paid 1849.32 on 1 Apr.
  let slabbed: string;
  beforeAll(async () => {
    slabbed = await createScheme('FDPRE', { rateSlabs: SLABS });
  });

  it('closed on 1 Jul (181 days): 6% − 1% = 5% → 2479.45, net of the 1849.32 already posted = 630.13', async () => {
    const id = await openDeposit({ scheme: slabbed, date: '2025-01-01', deposit: QTR });
    expect(money((await account(id)).interest_rate)).toBe('7.50');
    await postPayoutsUpTo(id, '2025-04-01');
    const a = await account(id);
    expect(money(a.interest_posted)).toBe('1849.32');
    expect(money(a.interest_payable)).toBe('1849.32');

    const quote = await manager.get(`/fd/accounts/${id}/closure-quote?closureDate=2025-07-01`);
    expect(quote.body).toMatchObject({
      closureType: 'PREMATURE', completedDays: 181, ratePercent: '5', interestPosted: '1849.32', interest: '630.13', tds: '0.00', recovery: '0.00',
      deposit: '100000.00', interestPayable: '2479.45', payout: '102479.45',
    });
    const renew = await manager.post(`/fd/accounts/${id}/closure`, {
      closureDate: '2025-07-01', reason: 'x', payment: CASH, renewal: { schemeId, ...CUM, mode: 'PRINCIPAL_ONLY' },
    });
    expect(renew.body.code).toBe('FD_RENEWAL_NOT_ALLOWED');

    await closeAndApprove(id, { closureDate: '2025-07-01' });
    expect(await voucherLines({ source_type: 'FD_INTEREST', source_id: id })).toEqual({ '2104': { dr: '0.00', cr: '630.13' }, '5103': { dr: '630.13', cr: '0.00' } });
    expect(await voucherLines({ source_type: 'FD_CLOSURE', source_id: id })).toEqual({
      '1001': { dr: '0.00', cr: '102479.45' }, '2103': { dr: '100000.00', cr: '0.00' }, '2104': { dr: '2479.45', cr: '0.00' },
    });
    expect(await account(id)).toMatchObject({ status: 'CLOSED', closure_type: 'PREMATURE' });
    const statuses = await ctx.prisma.fdPayout.findMany({ where: { account_id: id }, orderBy: { payout_no: 'asc' } });
    expect(statuses.map((p) => p.status)).toEqual(['POSTED', 'CANCELLED', 'CANCELLED', 'CANCELLED']);
  });

  it('interest posted beyond the early-closure entitlement is recovered', async () => {
    // Closed on 11 Apr (100 days): slab 4.5% − 1% = 3.5% → 958.90; 1849.32 was posted, so 890.42 is recovered.
    const id = await openDeposit({ scheme: slabbed, date: '2025-01-01', deposit: QTR });
    await postPayoutsUpTo(id, '2025-04-01');
    const quote = await manager.get(`/fd/accounts/${id}/closure-quote?closureDate=2025-04-11`);
    expect(quote.body).toMatchObject({ ratePercent: '3.5', interest: '0.00', recovery: '890.42', payout: '100958.90' });
    await closeAndApprove(id, { closureDate: '2025-04-11' });
    expect(await voucherLines({ source_type: 'FD_CLOSURE', source_id: id })).toEqual({
      '1001': { dr: '0.00', cr: '100958.90' }, '2103': { dr: '100000.00', cr: '0.00' }, '2104': { dr: '1849.32', cr: '0.00' }, '5103': { dr: '0.00', cr: '890.42' },
    });
  });

  it('refuses closure inside the lock-in, and when the scheme forbids it', async () => {
    const id = await openDeposit({ date: ctx.today, principal: '10000' });
    expect((await manager.post(`/fd/accounts/${id}/closure`, { closureDate: ctx.today, reason: 'x', payment: CASH })).body)
      .toMatchObject({ code: 'FD_LOCK_IN_NOT_COMPLETED', params: { lockInDays: 7 } });
    const never = await createScheme('FDNOPRE', { prematureAllowed: false });
    const id2 = await openDeposit({ scheme: never, date: ctx.today, principal: '10000' });
    expect((await manager.get(`/fd/accounts/${id2}/closure-quote`)).body.code).toBe('FD_PREMATURE_NOT_ALLOWED');
  });
});

describe('cumulative maturity and renewal (exit criteria)', () => {
  let id: string;
  let renewedId: string;
  beforeAll(async () => {
    id = await openDeposit({ date: '2025-04-01' });
  });

  it('the processing job marks the deposit matured and is idempotent', async () => {
    const first = await runJob();
    expect(first.status).toBe('COMPLETED');
    expect(first.accountsFailed).toBe(0);
    expect(first.accountsMatured).toBeGreaterThanOrEqual(1);
    expect((await account(id)).status).toBe('MATURED');
    const second = await runJob();
    expect(second).toMatchObject({ status: 'COMPLETED', payoutsPosted: 0, accountsFailed: 0 });
  });

  it('quotes 107185.90 at maturity, and the renewal split', async () => {
    const quote = await manager.get(`/fd/accounts/${id}/closure-quote?closureDate=2026-04-01&renewalMode=PRINCIPAL_ONLY`);
    expect(quote.body).toMatchObject({
      closureType: 'MATURITY', interest: '7185.90', tds: '0.00', payout: '107185.90', renewal: { mode: 'PRINCIPAL_ONLY', principal: '100000.00', payout: '7185.90' },
    });
  });

  it('pays interest to the deposit, renews the principal and pays out the interest in one balanced closure', async () => {
    await closeAndApprove(id, { closureDate: '2026-04-01', renewal: { schemeId, ...CUM, mode: 'PRINCIPAL_ONLY' } });
    const a = await account(id);
    expect(a).toMatchObject({ status: 'CLOSED', closure_type: 'MATURITY' });
    expect(money(a.balance)).toBe('0.00');
    expect(await voucherLines({ source_type: 'FD_INTEREST', source_id: id })).toEqual({ '2103': { dr: '0.00', cr: '7185.90' }, '5103': { dr: '7185.90', cr: '0.00' } });
    // Dr deposit 107185.90; Cr the new deposit 100000.00 (transfer) and cash 7185.90.
    expect(await voucherLines({ source_type: 'FD_CLOSURE', source_id: id })).toEqual({
      '1001': { dr: '0.00', cr: '7185.90' }, '2103': { dr: '107185.90', cr: '100000.00' },
    });

    const renewed = await ctx.prisma.fdAccount.findUniqueOrThrow({ where: { renewed_from_id: id } });
    renewedId = renewed.id;
    expect(renewed).toMatchObject({ status: 'ACTIVE', renewal_mode: 'PRINCIPAL_ONLY', interest_type: 'CUMULATIVE' });
    expect(renewed.account_no).toMatch(/^HO\/FD\//);
    expect(iso(renewed.opened_date)).toBe('2026-04-01');
    expect(iso(renewed.maturity_date)).toBe('2027-04-01');
    expect(money(renewed.principal)).toBe('100000.00');
    expect(money(renewed.balance)).toBe('100000.00');
    const [deposit] = await ctx.prisma.fdTransaction.findMany({ where: { account_id: renewedId } });
    const closure = await ctx.prisma.fdTransaction.findFirstOrThrow({ where: { account_id: id, txn_type: 'CLOSURE' } });
    expect(deposit).toMatchObject({ txn_type: 'DEPOSIT', voucher_id: closure.voucher_id });
    expect(money(deposit.transfer_amount)).toBe('100000.00');
    expect(money(closure.transfer_amount)).toBe('100000.00');
    expect(money(closure.cash_amount)).toBe('7185.90');
  });

  it('renewal preserves history both ways', async () => {
    expect((await officer.get(`/fd/accounts/${renewedId}`)).body.renewedFrom).toMatchObject({ id });
    expect((await officer.get(`/fd/accounts/${id}`)).body.renewal).toMatchObject({ id: renewedId });
    expect((await manager.get(`/fd/accounts/${id}/closure-quote`)).body.code).toBe('FD_ACCOUNT_NOT_ACTIVE');
  });

  it('a second closure interest credit for the same deposit is refused by the database', async () => {
    const acc = (code: string) => ctx.prisma.ledgerAccount.findUniqueOrThrow({ where: { code } }).then((x) => x.id);
    await expect(
      ctx.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT cssl_sp_post_voucher(${JSON.stringify({
          voucherType: 'JOURNAL', branchId: ctx.hoId, valueDate: ctx.today, narration: 'dup', eventCode: 'FD_INTEREST',
          sourceType: 'FD_INTEREST', sourceId: id, sourcePurpose: 'CLOSURE', createdBy: (await ctx.prisma.user.findFirstOrThrow()).id,
          approvedBy: null, approvalId: null, manual: false,
          lines: [{ accountId: await acc('5103'), drCr: 'DR', amount: '1.00' }, { accountId: await acc('2103'), drCr: 'CR', amount: '1.00' }],
        })}::jsonb)`;
      }),
    ).rejects.toThrow(/CSSL_DUPLICATE_POSTING/);
  });
});

describe('payouts, interest payment and maturity of a payout deposit', () => {
  let id: string;
  beforeAll(async () => {
    id = await openDeposit({ date: '2025-04-01', deposit: QTR });
    await runJob();
  });

  it('the job posted every due payout to interest payable on its own date (Dr interest expense, Cr interest payable)', async () => {
    const payouts = await ctx.prisma.fdPayout.findMany({ where: { account_id: id }, orderBy: { payout_no: 'asc' } });
    expect(payouts.every((p) => p.status === 'POSTED' && p.txn_id)).toBe(true);
    expect(await voucherLines({ source_type: 'FD_PAYOUT', source_id: payouts[0].id })).toEqual({ '2104': { dr: '0.00', cr: '1745.21' }, '5103': { dr: '1745.21', cr: '0.00' } });
    const txns = await ctx.prisma.fdTransaction.findMany({ where: { account_id: id, txn_type: 'INTEREST' }, orderBy: { value_date: 'asc' } });
    expect(txns.map((t) => [iso(t.value_date), money(t.amount), t.credit_to])).toEqual([
      ['2025-07-01', '1745.21', 'PAYABLE'], ['2025-10-01', '1764.38', 'PAYABLE'], ['2026-01-01', '1764.38', 'PAYABLE'], ['2026-04-01', '1726.03', 'PAYABLE'],
    ]);
    const a = await account(id);
    expect(a.status).toBe('MATURED');
    expect(money(a.interest_payable)).toBe('7000.00');
    expect(money(a.balance)).toBe('100000.00');
  });

  it('pays interest out of interest payable only, once per idempotency key', async () => {
    const tooMuch = await officer.post(`/fd/accounts/${id}/interest-payments`, { amount: '7000.01', valueDate: ctx.today, payment: CASH });
    expect(tooMuch.body).toMatchObject({ code: 'FD_PAYMENT_EXCEEDS_PAYABLE', params: { payable: '7000.00' } });
    const key = randomUUID();
    const body = { amount: '1745.21', valueDate: ctx.today, payment: CASH };
    const first = await officer.post(`/fd/accounts/${id}/interest-payments`, body, key);
    const replay = await officer.post(`/fd/accounts/${id}/interest-payments`, body, key);
    expect(first.status).toBe(201);
    expect(replay.headers['idempotent-replay']).toBe('true');
    expect(await voucherLines({ source_type: 'FD_TXN', source_id: first.body.id })).toEqual({ '1001': { dr: '0.00', cr: '1745.21' }, '2104': { dr: '1745.21', cr: '0.00' } });
    expect(money((await account(id)).interest_payable)).toBe('5254.79');
  });

  it('concurrent payments never pay more than what is payable', async () => {
    const results = await Promise.all(Array.from({ length: 3 }, () => officer.post(`/fd/accounts/${id}/interest-payments`, { amount: '5254.79', valueDate: ctx.today, payment: CASH })));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status !== 201).map((r) => r.body.code)).toEqual(['FD_PAYMENT_EXCEEDS_PAYABLE', 'FD_PAYMENT_EXCEEDS_PAYABLE']);
    const a = await account(id);
    expect(money(a.interest_payable)).toBe('0.00');
    expect(money(a.interest_paid)).toBe('7000.00');
  });

  it('maturity repays the principal; no interest after the maturity date', async () => {
    const quote = await manager.get(`/fd/accounts/${id}/closure-quote`);
    expect(quote.body).toMatchObject({ closureType: 'MATURITY', interest: '0.00', payout: '100000.00' });
    await closeAndApprove(id, { closureDate: ctx.today });
    expect(await voucherLines({ source_type: 'FD_CLOSURE', source_id: id })).toEqual({ '1001': { dr: '0.00', cr: '100000.00' }, '2103': { dr: '100000.00', cr: '0.00' } });
  });
});

describe('TDS (exit criterion: posts to TDS payable)', () => {
  // 500000 at 9% with one yearly payout of 45000 on 1 Apr 2026: above the 40000 threshold, PAN on record → 10% = 4500.
  let tdsScheme: string;
  beforeAll(async () => {
    tdsScheme = await createScheme('FDTDS', { rateSlabs: [{ minDays: 7, ratePercent: '9' }] });
  });
  const YEARLY = { ...QTR, payoutFrequency: 'YEARLY' };

  it('deducts TDS on the whole year interest above the threshold and credits TDS payable', async () => {
    const withPan = await newMember();
    await ctx.prisma.member.update({ where: { id: withPan }, data: { pan: 'ABCDE1234F' } });
    const id = await openDeposit({ member: withPan, scheme: tdsScheme, date: '2025-04-01', principal: '500000', deposit: YEARLY });
    const run = await runJob();
    expect(run.accountsFailed).toBe(0);
    const payout = await ctx.prisma.fdPayout.findFirstOrThrow({ where: { account_id: id } });
    expect(money(payout.interest)).toBe('45000.00');
    expect(await voucherLines({ source_type: 'FD_PAYOUT', source_id: payout.id })).toEqual({
      '2104': { dr: '0.00', cr: '40500.00' }, '2201': { dr: '0.00', cr: '4500.00' }, '5103': { dr: '45000.00', cr: '0.00' },
    });
    const a = await account(id);
    expect(money(a.tds_deducted)).toBe('4500.00');
    expect(money(a.interest_payable)).toBe('40500.00');
    const txn = await ctx.prisma.fdTransaction.findFirstOrThrow({ where: { payout_id: payout.id } });
    expect(money(txn.tds_amount)).toBe('4500.00');
  });

  it('a Form 15G / 15H on record for the year stops TDS; one declaration per member and year', async () => {
    const declared = await newMember();
    const fy = await ctx.prisma.financialYear.findFirstOrThrow({ where: { start_date: { lte: toDbDate('2026-04-01') }, end_date: { gte: toDbDate('2026-04-01') } } });
    const decl = await officer.post('/fd/tds-declarations', { memberId: declared, financialYearId: fy.id, formType: 'FORM_15G', declarationDate: '2026-04-01', referenceNo: '15G/1' }, false);
    expect(decl.status).toBe(201);
    const again = await officer.post('/fd/tds-declarations', { memberId: declared, financialYearId: fy.id, formType: 'FORM_15H', declarationDate: '2026-04-02' }, false);
    expect(again.body.code).toBe('FD_TDS_DECLARATION_EXISTS');
    const id = await openDeposit({ member: declared, scheme: tdsScheme, date: '2025-04-01', principal: '500000', deposit: YEARLY });
    await runJob();
    const a = await account(id);
    expect(money(a.interest_posted)).toBe('45000.00');
    expect(money(a.tds_deducted)).toBe('0.00');
    expect((await officer.get(`/fd/tds-declarations?memberId=${declared}`)).body).toHaveLength(1);
    const revoked = await officer.put(`/fd/tds-declarations/${decl.body.id}/revoke`, { reason: 'Income above limit' });
    expect(revoked.body.status).toBe('INACTIVE');
  });
});

describe('reports, PDFs and access', () => {
  let id: string;
  beforeAll(async () => {
    id = await openDeposit({ date: ctx.today, principal: '20000', deposit: { ...CUM, tenureMonths: 0, tenureDays: 20 } });
  });

  it('the maturity register lists deposits maturing in the window', async () => {
    const res = await officer.get('/fd/maturities');
    expect(res.status).toBe(200);
    expect(res.body.data.map((r: { id: string }) => r.id)).toContain(id);
    const later = await officer.get('/fd/maturities?from=2099-01-01&to=2099-12-31');
    expect(later.body.count).toBe(0);
    const dash = await admin.get('/dashboard/summary');
    expect(dash.body.fdMaturingSoon).toBeGreaterThanOrEqual(1);
  });

  it('the interest payable report adds posted-unpaid and accrued interest', async () => {
    const res = await accountant.get('/fd/reports/interest-payable');
    expect(res.status).toBe(200);
    const row = res.body.rows.find((r: { accountId: string }) => r.accountId === id);
    expect(row).toMatchObject({ interestPayable: '0.00', accruedInterest: '0.00' });
    const [payable] = await ctx.prisma.$queryRaw<{ s: string }[]>`
      SELECT COALESCE(SUM(interest_payable), 0)::numeric(18,2)::text s FROM cssl_fd_accounts WHERE status IN ('ACTIVE', 'MATURED')`;
    expect(res.body.totalPayable).toBe(payable.s);
  });

  it.each(['en', 'gu', 'en+gu'])('renders the FD receipt in %s', async (lang) => {
    const res = await officer.get(`/fd/accounts/${id}/pdf/receipt?lang=${encodeURIComponent(lang)}`).buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect((res.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('another branch can neither see nor pay; the auditor only reads', async () => {
    const s = await ctx.prisma.society.findFirstOrThrow();
    const br2 = await ctx.prisma.branch.create({ data: { society_id: s.id, code: 'BR2', name: 'Branch 2' } });
    await staff(ctx, 'br2officer', 'DEPOSIT_OFFICER', br2.id);
    const other = api(ctx, (await login(ctx, 'br2officer')).accessToken);
    expect((await other.get('/fd/accounts')).body.total).toBe(0);
    expect((await other.get(`/fd/accounts/${id}`)).body.code).toBe('FORBIDDEN_BRANCH');
    expect((await other.post(`/fd/accounts/${id}/interest-payments`, { amount: '1', valueDate: ctx.today, payment: CASH })).body.code).toBe('FORBIDDEN_BRANCH');
    await staff(ctx, 'auditor', 'AUDITOR');
    const auditor = api(ctx, (await login(ctx, 'auditor')).accessToken);
    expect((await auditor.get(`/fd/accounts/${id}`)).status).toBe(200);
    expect((await auditor.post(`/fd/accounts/${id}/closure`, { closureDate: ctx.today, reason: 'x', payment: CASH })).status).toBe(403);
  });

  it('a member with a live FD cannot be closed', async () => {
    const res = await manager.post(`/members/${memberId}/status-change`, { action: 'CLOSE', effectiveDate: ctx.today, reason: 'Leaving', refund: CASH });
    expect(res.body.code).toBe('MEMBER_HAS_BALANCES');
    expect(res.body.params.fdAccounts).toBeGreaterThan(0);
  });
});

describe('ledger integrity', () => {
  it('FD transactions are append-only', async () => {
    const t = await ctx.prisma.fdTransaction.findFirstOrThrow();
    await expect(ctx.prisma.fdTransaction.update({ where: { id: t.id }, data: { remarks: 'edited' } })).rejects.toThrow(/IMMUTABLE_RECORD/);
  });

  it('every deposit and interest-payable summary equals the ledger, and every voucher balances', async () => {
    expect(await ctx.prisma.$queryRaw<unknown[]>`SELECT * FROM cssl_vw_fd_balance_mismatches`).toEqual([]);
    expect(await ctx.prisma.$queryRaw<unknown[]>`SELECT * FROM cssl_vw_fd_payable_mismatches`).toEqual([]);
    expect(await ctx.prisma.$queryRaw<unknown[]>`SELECT * FROM cssl_vw_unbalanced_vouchers`).toEqual([]);
    const [tot] = await ctx.prisma.$queryRaw<{ d: string; c: string }[]>`SELECT SUM(debit)::text d, SUM(credit)::text c FROM cssl_ledger_entries`;
    expect(tot.d).toBe(tot.c);
  });

  it('the dashboard shows FD deposits from the ledger', async () => {
    const res = await admin.get('/dashboard/summary');
    const [row] = await ctx.prisma.$queryRaw<{ b: string }[]>`
      SELECT SUM(le.credit - le.debit)::text b FROM cssl_ledger_entries le JOIN cssl_chart_of_accounts a ON a.id = le.account_id WHERE a.code = '2103'`;
    expect(res.body.fdDeposits).toBe(row.b);
  });
});
