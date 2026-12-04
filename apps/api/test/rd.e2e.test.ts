/**
 * Phase 7 exit criteria: recurring deposits.
 *  - engine-driven schedules match golden dates for daily, weekly and monthly RDs, including holidays
 *    (society-wide and branch-specific), weekly offs and month ends
 *  - every posting balances (collection with late fee, maturity, premature closure with penalty)
 * plus maker-checker opening / closure, renewal, payment rules, missed / default tracking, the status job,
 * agent assignment, PDFs, branch scope and ledger reconciliation.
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
let agentId: string;
let Y: number;

const TERMS = {
  frequency: 'MONTHLY', collectionWeekdays: [], dueDayOfMonth: 1, monthEndRule: 'CLAMP', holidayRule: 'NONE',
  minInstallments: 1, maxInstallments: 120, minInstallmentAmount: '100', maxInstallmentAmount: '100000', installmentMultiple: '100',
  interestRate: '7.5', interestMethod: 'COMPOUND_RUNNING_BALANCE', compoundingFrequency: 'QUARTERLY', brokenPeriod: 'FRACTIONAL_COMPOUND',
  dayCountBasis: 'ACT_365F', roundingMode: 'HALF_UP', roundingUnit: '0.01', maturityRule: 'ONE_PERIOD_AFTER_LAST_DUE', maturityHolidayRule: 'NONE',
  allowAdvance: true, maxAdvanceInstallments: 3, allowPartial: true, graceDays: 5,
  lateFeeType: 'PER_HUNDRED_PER_MONTH', lateFeeValue: '1.5', lateFeeCountFrom: 'DUE_DATE', lateFeeMonthCounting: 'STARTED', lateFeeMax: null,
  missedThreshold: 3, defaultMode: 'TOTAL', countLatePaidAsMissed: false,
  prematureAllowed: true, lockInMonths: 3, prematureRateMode: 'REDUCTION', prematureRateValue: '1', noInterestBeforeMonths: 0,
  prematurePenaltyPercent: '1', penaltyBase: 'DEPOSITS',
};
const CASH = { paymentMode: 'CASH' };

async function approve(approvalId: string) {
  const res = await checker.post(`/approvals/${approvalId}/decision`, { decision: 'APPROVE' });
  expect(res.status).toBe(200);
  return res;
}

async function createScheme(code: string, overrides: Record<string, unknown> = {}) {
  const res = await admin.post('/rd/schemes', { code, name: `RD ${code}`, nameGu: 'રિકરિંગ થાપણ', terms: { ...TERMS, ...overrides } }, false);
  expect(res.status).toBe(201);
  return res.body.id as string;
}

async function openAccount(schemeId: string, opts: { date: string; count?: number; amount?: string; deposit?: string; agentUserId?: string }) {
  const res = await officer.post('/rd/accounts', {
    memberId, schemeId, openingDate: opts.date, installmentAmount: opts.amount ?? '1000', installmentCount: opts.count ?? 12,
    agentUserId: opts.agentUserId ?? '', initialDeposit: opts.deposit ?? '0', payment: CASH,
  });
  expect(res.status).toBe(201);
  await approve(res.body.approval.approvalId);
  return res.body.id as string;
}

const collect = (id: string, amount: string, valueDate: string, lateFee = '0', key?: string) =>
  officer.post(`/rd/accounts/${id}/collections`, { amount, lateFee, valueDate, payment: CASH }, key);
const account = (id: string) => ctx.prisma.rdAccount.findUniqueOrThrow({ where: { id } });
const iso = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;

async function voucherLines(where: { source_type: string; source_id: string }) {
  const rows = await ctx.prisma.$queryRaw<{ code: string; dr: string; cr: string }[]>`
    SELECT a.code, SUM(le.debit)::text AS dr, SUM(le.credit)::text AS cr
      FROM cssl_ledger_entries le JOIN cssl_accounting_vouchers v ON v.id = le.voucher_id
      JOIN cssl_chart_of_accounts a ON a.id = le.account_id
     WHERE v.source_type = ${where.source_type} AND v.source_id = ${where.source_id}
     GROUP BY a.code ORDER BY a.code`;
  return Object.fromEntries(rows.map((r) => [r.code, { dr: r.dr, cr: r.cr }]));
}

async function closeAndApprove(id: string, body: Record<string, unknown>) {
  const req = await manager.post(`/rd/accounts/${id}/closure`, { reason: 'Member request', payment: CASH, ...body });
  expect(req.status).toBe(201);
  expect(req.body.status).toBe('PENDING');
  return approve(req.body.approvalId);
}

async function runStatus() {
  const res = await accountant.post('/rd/status-runs', {});
  expect(res.status).toBe(201);
  for (let i = 0; i < 100; i++) {
    const run = await accountant.get(`/rd/status-runs/${res.body.id}`);
    if (run.body.status === 'COMPLETED' || run.body.status === 'FAILED') return run.body;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('status run did not finish');
}

beforeAll(async () => {
  ctx = await bootstrap();
  await setRules(ctx);
  await staff(ctx, 'officer', 'DEPOSIT_OFFICER', ctx.hoId);
  await staff(ctx, 'checker', 'BRANCH_MANAGER', ctx.hoId);
  await staff(ctx, 'manager', 'BRANCH_MANAGER', ctx.hoId);
  await staff(ctx, 'admin', 'SOCIETY_ADMIN');
  await staff(ctx, 'accountant', 'ACCOUNTANT');
  await staff(ctx, 'agent', 'FIELD_AGENT', ctx.hoId);
  officer = api(ctx, (await login(ctx, 'officer')).accessToken);
  checker = api(ctx, (await login(ctx, 'checker')).accessToken);
  manager = api(ctx, (await login(ctx, 'manager')).accessToken);
  admin = api(ctx, (await login(ctx, 'admin')).accessToken);
  accountant = api(ctx, (await login(ctx, 'accountant')).accessToken);
  agentId = (await ctx.prisma.user.findUniqueOrThrow({ where: { username: 'agent' } })).id;

  const created = await officer.post('/members', memberInput(ctx.hoId, ctx.today));
  await approve(created.body.approval.approvalId);
  memberId = created.body.id;

  // Posted history lives in the previous financial year (Y-04-01 onwards); the member was admitted long before.
  const society = await ctx.prisma.society.findFirstOrThrow();
  const fy = await ctx.prisma.financialYear.findFirstOrThrow({ orderBy: { start_date: 'asc' } });
  Y = fy.start_date.getUTCFullYear() - 1;
  await createFinancialYear(ctx.prisma, { societyId: society.id, startDate: `${Y}-04-01`, fyStartMonth: 4 });
  await ctx.prisma.member.update({ where: { id: memberId }, data: { admission_date: toDbDate('2020-01-01') } });

  // Calendar for the golden schedules: Sunday weekly off at HO; 15 Aug 2025 (Fri) a society-wide holiday;
  // 21 Aug 2025 (Thu) a holiday at HO only; 25 Aug 2025 (Mon) a society-wide holiday that HO works on.
  await ctx.prisma.branch.update({ where: { id: ctx.hoId }, data: { weekly_off_days: [0] } });
  await ctx.prisma.holiday.createMany({
    data: [
      { scope_key: '*', holiday_date: toDbDate('2025-08-15'), name: 'Independence Day' },
      { scope_key: ctx.hoId, holiday_date: toDbDate('2025-08-21'), name: 'Local holiday' },
      { scope_key: '*', holiday_date: toDbDate('2025-08-25'), name: 'Regional holiday' },
      { scope_key: ctx.hoId, holiday_date: toDbDate('2025-08-25'), name: 'Working day at HO', is_working: true },
    ],
  });
});
afterAll(async () => ctx?.close());

describe('schemes', () => {
  it('validates terms per frequency', async () => {
    const noDays = await admin.post('/rd/schemes', { code: 'BADW', name: 'Bad', terms: { ...TERMS, frequency: 'WEEKLY', holidayRule: 'SKIP' } }, false);
    expect(noDays.status).toBe(422);
    expect(noDays.body.details).toEqual(expect.arrayContaining([expect.objectContaining({ field: 'terms.collectionWeekdays' })]));
    const skipMonthly = await admin.post('/rd/schemes', { code: 'BADM', name: 'Bad', terms: { ...TERMS, holidayRule: 'SKIP' } }, false);
    expect(skipMonthly.body.details).toEqual(expect.arrayContaining([expect.objectContaining({ field: 'terms.holidayRule' })]));
    const feeless = await admin.post('/rd/schemes', { code: 'BADF', name: 'Bad', terms: { ...TERMS, lateFeeValue: '' } }, false);
    expect(feeless.body.details).toEqual(expect.arrayContaining([expect.objectContaining({ field: 'terms.lateFeeValue' })]));
  });

  it('creates a scheme, rejects a duplicate code and keeps the frequency of a scheme in use', async () => {
    const id = await createScheme('RDM');
    const dup = await admin.post('/rd/schemes', { code: 'rdm', name: 'Again', terms: TERMS }, false);
    expect(dup.body.code).toBe('RD_SCHEME_CODE_EXISTS');
    await openAccount(id, { date: ctx.today, count: 6 });
    const change = await admin.put(`/rd/schemes/${id}`, { code: 'RDM', name: 'RD', terms: { ...TERMS, frequency: 'WEEKLY', collectionWeekdays: [1], holidayRule: 'SKIP' } });
    expect(change.status).toBe(409);
    const rate = await admin.put(`/rd/schemes/${id}`, { code: 'RDM', name: 'RD', terms: { ...TERMS, interestRate: '8' } });
    expect(rate.status).toBe(200);
  });

  it('every RD event has an accounting mapping', async () => {
    const res = await admin.get('/accounting/mappings');
    expect(res.body.missing).toEqual([]);
  });
});

describe('golden schedules (exit criterion)', () => {
  const preview = async (schemeId: string, openingDate: string, installmentCount: number) => {
    const res = await officer.post('/rd/preview', { schemeId, branchId: ctx.hoId, openingDate, installmentAmount: '100', installmentCount });
    expect(res.status).toBe(201);
    return res.body as { firstDueDate: string; maturityDate: string; installments: { dueDate: string; scheduledDate: string }[] };
  };
  const due = (r: { installments: { dueDate: string }[] }) => r.installments.map((i) => i.dueDate.slice(5));

  it('DAILY, SKIP: Sundays and holidays are not collection days', async () => {
    const s = await createScheme('RDDS', { frequency: 'DAILY', holidayRule: 'SKIP', maturityRule: 'LAST_DUE_DATE' });
    const r = await preview(s, '2025-08-11', 8);
    expect(due(r)).toEqual(['08-11', '08-12', '08-13', '08-14', '08-16', '08-18', '08-19', '08-20']);
    expect(r.maturityDate).toBe('2025-08-20');
  });

  it('DAILY, NEXT: a holiday installment moves to the next working day (two fall due together)', async () => {
    const s = await createScheme('RDDN', { frequency: 'DAILY', holidayRule: 'NEXT' });
    const r = await preview(s, '2025-08-11', 8);
    expect(due(r)).toEqual(['08-11', '08-12', '08-13', '08-14', '08-16', '08-16', '08-18', '08-18']);
    expect(r.installments.map((i) => i.scheduledDate.slice(5))).toEqual(['08-11', '08-12', '08-13', '08-14', '08-15', '08-16', '08-17', '08-18']);
    // One period after the last due date: 19 Aug (unadjusted next day).
    expect(r.maturityDate).toBe('2025-08-19');
  });

  it('WEEKLY Mon + Thu, NEXT: the branch holiday moves; the society holiday the branch works on does not', async () => {
    const s = await createScheme('RDW', { frequency: 'WEEKLY', collectionWeekdays: [4, 1], holidayRule: 'NEXT', maturityRule: 'LAST_DUE_DATE' });
    const r = await preview(s, '2025-08-11', 6);
    expect(due(r)).toEqual(['08-11', '08-14', '08-18', '08-22', '08-25', '08-28']);
    expect(r.installments[3].scheduledDate).toBe('2025-08-21');
    expect(r.maturityDate).toBe('2025-08-28');
  });

  it('MONTHLY on the 31st, CLAMP: leap-year February and a Sunday month end moved to Monday', async () => {
    const s = await createScheme('RDMC', { dueDayOfMonth: 31, monthEndRule: 'CLAMP', holidayRule: 'NEXT' });
    const r = await preview(s, '2024-01-31', 4);
    expect(r.installments.map((i) => i.dueDate)).toEqual(['2024-01-31', '2024-02-29', '2024-04-01', '2024-04-30']);
    expect(r.installments[2].scheduledDate).toBe('2024-03-31');
    expect(r.maturityDate).toBe('2024-05-31');
  });

  it('MONTHLY on the 31st, NEXT_MONTH_FIRST, and the opening day as due day', async () => {
    const s = await createScheme('RDMN', { dueDayOfMonth: 31, monthEndRule: 'NEXT_MONTH_FIRST' });
    expect((await preview(s, '2025-01-31', 3)).installments.map((i) => i.dueDate)).toEqual(['2025-01-31', '2025-03-01', '2025-03-31']);
    const o = await createScheme('RDMO', { dueDayOfMonth: null });
    const r = await preview(o, '2025-01-15', 3);
    expect(r.installments.map((i) => i.dueDate)).toEqual(['2025-01-15', '2025-02-15', '2025-03-15']);
    expect(r.maturityDate).toBe('2025-04-15');
  });

  it('the opened account stores exactly the engine schedule, and it cannot be edited', async () => {
    const s = await ctx.prisma.rdScheme.findUniqueOrThrow({ where: { code: 'RDDS' } });
    const id = await openAccount(s.id, { date: '2025-08-11', count: 8, amount: '100' });
    const rows = await ctx.prisma.rdInstallment.findMany({ where: { account_id: id }, orderBy: { installment_no: 'asc' } });
    expect(rows.map((r) => iso(r.due_date)!.slice(5))).toEqual(['08-11', '08-12', '08-13', '08-14', '08-16', '08-18', '08-19', '08-20']);
    const a = await account(id);
    expect(a.account_no).toMatch(/^HO\/RD\/\d{6}$/);
    expect(iso(a.maturity_date)).toBe('2025-08-20');
    await expect(ctx.prisma.rdInstallment.update({ where: { id: rows[0].id }, data: { due_date: toDbDate('2025-08-12') } })).rejects.toThrow(/IMMUTABLE_RECORD/);
    await expect(ctx.prisma.rdInstallment.delete({ where: { id: rows[0].id } })).rejects.toThrow(/IMMUTABLE_RECORD/);
  });
});

describe('opening', () => {
  let schemeId: string;
  beforeAll(async () => {
    schemeId = (await ctx.prisma.rdScheme.findUniqueOrThrow({ where: { code: 'RDM' } })).id;
  });

  it('enforces installment terms, the admission date and a valid agent', async () => {
    const base = { memberId, schemeId, openingDate: ctx.today, installmentAmount: '1000', installmentCount: 12, initialDeposit: '0', payment: CASH };
    const count = await officer.post('/rd/accounts', { ...base, installmentCount: 121 });
    expect(count.body).toMatchObject({ code: 'RD_TERMS_VIOLATION', params: { field: 'installmentCount', max: 120 } });
    const multiple = await officer.post('/rd/accounts', { ...base, installmentAmount: '1050' });
    expect(multiple.body).toMatchObject({ code: 'RD_TERMS_VIOLATION', params: { multiple: '100.00' } });
    const early = await officer.post('/rd/accounts', { ...base, openingDate: '2019-01-01' });
    expect(early.body.code).toBe('RD_VALUE_DATE_INVALID');
    const officerId = (await ctx.prisma.user.findUniqueOrThrow({ where: { username: 'officer' } })).id;
    const notAgent = await officer.post('/rd/accounts', { ...base, agentUserId: officerId });
    expect(notAgent.body.code).toBe('RD_AGENT_INVALID');
  });

  it('needs a checker; nothing posts before approval; rejection marks the account rejected', async () => {
    const res = await officer.post('/rd/accounts', {
      memberId, schemeId, openingDate: ctx.today, installmentAmount: '500', installmentCount: 12, agentUserId: agentId, initialDeposit: '500', payment: CASH,
    });
    expect(res.status).toBe(201);
    const pending = await account(res.body.id);
    expect(pending).toMatchObject({ status: 'PENDING_APPROVAL', account_no: null, agent_user_id: agentId });
    expect(await ctx.prisma.rdInstallment.count({ where: { account_id: res.body.id } })).toBe(12);
    expect(await ctx.prisma.rdTransaction.count({ where: { account_id: res.body.id } })).toBe(0);
    const self = await officer.post(`/approvals/${res.body.approval.approvalId}/decision`, { decision: 'APPROVE' });
    expect(self.status).toBe(403);
    await checker.post(`/approvals/${res.body.approval.approvalId}/decision`, { decision: 'REJECT', remarks: 'Wrong amount' });
    expect((await account(res.body.id)).status).toBe('REJECTED');
  });

  it('refuses an initial deposit the schedule cannot take', async () => {
    const strict = await createScheme('RDST', { allowAdvance: false, allowPartial: false, dueDayOfMonth: null });
    const res = await officer.post('/rd/accounts', {
      memberId, schemeId: strict, openingDate: ctx.today, installmentAmount: '1000', installmentCount: 12, initialDeposit: '2000', payment: CASH,
    });
    expect(res.body).toMatchObject({ code: 'RD_PAYMENT_REJECTED', params: { reason: 'ADVANCE_NOT_ALLOWED', accepted: '1000.00' } });
  });
});

describe('maturity lifecycle (exit criterion)', () => {
  // 12 × 1,000 monthly from 1 Apr, 7.5% compounded quarterly (fractional): the published bank formula gives 12,495.69.
  let id: string;
  let renewedId: string;
  beforeAll(async () => {
    const scheme = await createScheme('RDBANK');
    id = await openAccount(scheme, { date: `${Y}-04-01`, deposit: '1000', agentUserId: agentId });
    for (let m = 1; m < 12; m++) {
      const d = new Date(Date.UTC(Y, 3 + m, 1)).toISOString().slice(0, 10);
      const res = await collect(id, '1000', d);
      expect(res.status).toBe(201);
    }
  });

  it('each collection is a balanced receipt (Dr cash, Cr RD deposits)', async () => {
    const txn = await ctx.prisma.rdTransaction.findFirstOrThrow({ where: { account_id: id }, orderBy: { value_date: 'desc' } });
    expect(await voucherLines({ source_type: 'RD_TXN', source_id: txn.id })).toEqual({ '1001': { dr: '1000.00', cr: '0.00' }, '2102': { dr: '0.00', cr: '1000.00' } });
    const a = await account(id);
    expect(a).toMatchObject({ paid_installments: 12, missed_count: 0, is_default: false });
    expect(a.balance.toFixed(2)).toBe('12000.00');
    expect(iso(a.maturity_date)).toBe(`${Y + 1}-04-01`);
    expect(a.projected_maturity?.toFixed(2)).toBe('12495.69');
  });

  it('no further collection once the schedule is complete', async () => {
    const res = await collect(id, '1000', `${Y + 1}-03-15`);
    expect(res.body).toMatchObject({ code: 'RD_PAYMENT_REJECTED', params: { reason: 'SCHEDULE_COMPLETE' } });
  });

  it('the status job marks the account matured and is idempotent', async () => {
    const first = await runStatus();
    expect(first.status).toBe('COMPLETED');
    expect(first.accountsMatured).toBeGreaterThanOrEqual(1);
    expect((await account(id)).status).toBe('MATURED');
    const second = await runStatus();
    expect((await account(id)).status).toBe('MATURED');
    expect(second.accountsFailed).toBe(0);
  });

  it('quotes and pays 12,495.69 at maturity, with balanced interest and payout vouchers, and renews', async () => {
    const quote = await manager.get(`/rd/accounts/${id}/closure-quote?closureDate=${ctx.today}`);
    expect(quote.body).toMatchObject({ closureType: 'MATURITY', deposits: '12000.00', interest: '495.69', penalty: '0.00', payout: '12495.69' });
    const premature = await manager.post(`/rd/accounts/${id}/closure`, {
      closureDate: ctx.today, reason: 'Maturity', payment: CASH, renewal: { schemeId: (await account(id)).scheme_id, installmentAmount: '2000', installmentCount: 12 },
    });
    expect(premature.status).toBe(201);
    await approve(premature.body.approvalId);
    const a = await account(id);
    expect(a).toMatchObject({ status: 'CLOSED', closure_type: 'MATURITY' });
    expect(a.balance.toFixed(2)).toBe('0.00');
    expect(await voucherLines({ source_type: 'RD_INTEREST', source_id: id })).toEqual({ '2102': { dr: '0.00', cr: '495.69' }, '5102': { dr: '495.69', cr: '0.00' } });
    expect(await voucherLines({ source_type: 'RD_CLOSURE', source_id: id })).toEqual({ '1001': { dr: '0.00', cr: '12495.69' }, '2102': { dr: '12495.69', cr: '0.00' } });
    const renewed = await ctx.prisma.rdAccount.findUniqueOrThrow({ where: { renewed_from_id: id } });
    renewedId = renewed.id;
    expect(renewed).toMatchObject({ status: 'ACTIVE', agent_user_id: agentId, installment_count: 12 });
    expect(renewed.installment_amount.toFixed(2)).toBe('2000.00');
    expect(iso(renewed.opened_date)).toBe(ctx.today);
    expect(renewed.account_no).toMatch(/^HO\/RD\//);
  });

  it('a second interest credit or payout for the same account is refused by the database', async () => {
    const res = await manager.get(`/rd/accounts/${id}/closure-quote`);
    expect(res.body.code).toBe('RD_ACCOUNT_NOT_ACTIVE');
    const lines = (code: string) => ctx.prisma.ledgerAccount.findUniqueOrThrow({ where: { code } }).then((a) => a.id);
    await expect(
      ctx.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT cssl_sp_post_voucher(${JSON.stringify({
          voucherType: 'JOURNAL', branchId: ctx.hoId, valueDate: ctx.today, narration: 'dup', eventCode: 'RD_INTEREST',
          sourceType: 'RD_INTEREST', sourceId: id, sourcePurpose: 'CLOSURE', createdBy: (await ctx.prisma.user.findFirstOrThrow()).id,
          approvedBy: null, approvalId: null, manual: false,
          lines: [{ accountId: await lines('5102'), drCr: 'DR', amount: '1.00' }, { accountId: await lines('2102'), drCr: 'CR', amount: '1.00' }],
        })}::jsonb)`;
      }),
    ).rejects.toThrow(/CSSL_DUPLICATE_POSTING/);
  });

  it('the renewal is a live account', async () => {
    const res = await officer.get(`/rd/accounts/${renewedId}`);
    expect(res.body.renewedFrom.id).toBe(id);
    expect(res.body.schedule).toHaveLength(12);
  });
});

describe('late fees, missed installments and default', () => {
  // 6 × 1,000 monthly from 1 Apr; grace 5 days; ₹1.50 per ₹100 per started month; default after 3 missed.
  let id: string;
  beforeAll(async () => {
    const scheme = await createScheme('RDLATE', { interestMethod: 'SIMPLE_RUNNING_BALANCE', dayCountBasis: '30_360' });
    id = await openAccount(scheme, { date: `${Y}-04-01`, count: 6, deposit: '1000' });
  });

  it('a late installment carries its fee; more than what is payable is refused', async () => {
    const tooMuch = await collect(id, '1000', `${Y}-05-11`, '20');
    expect(tooMuch.body).toMatchObject({ code: 'RD_LATE_FEE_EXCEEDS_DUE', params: { due: '15.00' } });
  });

  it('the fee is income, never part of the deposit', async () => {
    const res = await collect(id, '1000', `${Y}-05-11`, '15');
    expect(res.status).toBe(201);
    expect(await voucherLines({ source_type: 'RD_TXN', source_id: res.body.id })).toEqual({
      '1001': { dr: '1015.00', cr: '0.00' }, '2102': { dr: '0.00', cr: '1000.00' }, '4103': { dr: '0.00', cr: '15.00' },
    });
    const a = await account(id);
    expect(a.balance.toFixed(2)).toBe('2000.00');
    expect(a.late_fee_collected.toFixed(2)).toBe('15.00');
  });

  it('collections are applied in date order only', async () => {
    const back = await collect(id, '1000', `${Y}-05-01`);
    expect(back.body).toMatchObject({ code: 'RD_VALUE_DATE_INVALID', params: { reason: 'BEFORE_LAST_TXN' } });
    const future = await collect(id, '1000', '2999-01-01');
    expect(future.body.params.reason).toBe('FUTURE');
  });

  it('missed installments make the account a defaulter (status job and account view agree)', async () => {
    await runStatus();
    const a = await account(id);
    // Installments 3–6 (Jun–Sep) were never paid; maturity (1 Oct) has passed.
    expect(a).toMatchObject({ status: 'MATURED', missed_count: 4, is_default: true, paid_installments: 2 });
    const view = await officer.get(`/rd/accounts/${id}`);
    expect(view.body.position).toMatchObject({ missedCount: 4, isDefault: true, lateFeePayable: '0.00' });
    expect(view.body.schedule.filter((s: { status: string }) => s.status === 'OVERDUE')).toHaveLength(4);
    const list = await officer.get('/rd/accounts?defaulted=true');
    expect(list.body.data.map((r: { id: string }) => r.id)).toContain(id);
  });

  it('maturity pays interest only on what was deposited, on the dates it was deposited', async () => {
    const quote = await manager.get(`/rd/accounts/${id}/closure-quote`);
    // 30/360 to 1 Oct at 7.5%: 1,000 × 6/12 × 7.5% = 37.50 (1 Apr) + 1,000 × 140/360 × 7.5% = 29.166… (11 May) → 66.67.
    expect(quote.body).toMatchObject({ closureType: 'MATURITY', deposits: '2000.00', interest: '66.67', payout: '2066.67', missedInstallments: 4 });
  });
});

describe('premature closure (exit criterion: balanced with penalty)', () => {
  // 6 × 1,000 on the 1st, May–Oct, closed 1 Nov. 7.5% simple, 30/360; premature rate 1 point lower, 1% penalty on deposits.
  // Remaining months per deposit 6…1 = 21: interest = 1,000 × 21/12 × 6.5% = 113.75; penalty = 60.00; payout = 6,053.75.
  let id: string;
  beforeAll(async () => {
    const scheme = await createScheme('RDPRE', { interestMethod: 'SIMPLE_RUNNING_BALANCE', dayCountBasis: '30_360' });
    id = await openAccount(scheme, { date: `${Y}-05-01`, count: 12, deposit: '1000' });
    for (let m = 1; m < 6; m++) expect((await collect(id, '1000', new Date(Date.UTC(Y, 4 + m, 1)).toISOString().slice(0, 10))).status).toBe(201);
  });

  it('pays the reduced rate less the penalty with balanced vouchers', async () => {
    const quote = await manager.get(`/rd/accounts/${id}/closure-quote?closureDate=${Y}-11-01`);
    expect(quote.body).toMatchObject({ closureType: 'PREMATURE', ratePercent: '6.5', interest: '113.75', penalty: '60.00', payout: '6053.75' });
    const renew = await manager.post(`/rd/accounts/${id}/closure`, {
      closureDate: `${Y}-11-01`, reason: 'Need funds', payment: CASH, renewal: { schemeId: (await account(id)).scheme_id, installmentAmount: '1000', installmentCount: 12 },
    });
    expect(renew.body.code).toBe('RD_RENEWAL_NOT_ALLOWED');
    await closeAndApprove(id, { closureDate: `${Y}-11-01` });
    expect(await voucherLines({ source_type: 'RD_INTEREST', source_id: id })).toEqual({ '2102': { dr: '0.00', cr: '113.75' }, '5102': { dr: '113.75', cr: '0.00' } });
    expect(await voucherLines({ source_type: 'RD_CLOSURE', source_id: id })).toEqual({
      '1001': { dr: '0.00', cr: '6053.75' }, '2102': { dr: '6113.75', cr: '0.00' }, '4104': { dr: '0.00', cr: '60.00' },
    });
    expect(await account(id)).toMatchObject({ status: 'CLOSED', closure_type: 'PREMATURE' });
  });

  it('refuses closure inside the lock-in, and when the scheme forbids premature closure', async () => {
    const scheme = (await ctx.prisma.rdScheme.findUniqueOrThrow({ where: { code: 'RDM' } })).id;
    const id2 = await openAccount(scheme, { date: ctx.today, count: 12, deposit: '1000' });
    const locked = await manager.post(`/rd/accounts/${id2}/closure`, { closureDate: ctx.today, reason: 'x', payment: CASH });
    expect(locked.body).toMatchObject({ code: 'RD_LOCK_IN_NOT_COMPLETED', params: { lockInMonths: 3 } });
    const never = await createScheme('RDNOPRE', { prematureAllowed: false });
    const id3 = await openAccount(never, { date: ctx.today, count: 12, deposit: '1000' });
    const res = await manager.post(`/rd/accounts/${id3}/closure`, { closureDate: ctx.today, reason: 'x', payment: CASH });
    expect(res.body.code).toBe('RD_PREMATURE_NOT_ALLOWED');
  });
});

describe('payment rules and concurrency', () => {
  it('advance and partial payments follow the scheme', async () => {
    const strict = (await ctx.prisma.rdScheme.findUniqueOrThrow({ where: { code: 'RDST' } })).id;
    const id = await openAccount(strict, { date: ctx.today, count: 12 });
    const adv = await collect(id, '2000', ctx.today);
    expect(adv.body).toMatchObject({ code: 'RD_PAYMENT_REJECTED', params: { reason: 'ADVANCE_NOT_ALLOWED', accepted: '1000.00' } });
    const part = await collect(id, '500', ctx.today);
    expect(part.body.params.reason).toBe('PARTIAL_NOT_ALLOWED');
  });

  it('a replayed collection never posts twice', async () => {
    const scheme = (await ctx.prisma.rdScheme.findUniqueOrThrow({ where: { code: 'RDM' } })).id;
    const id = await openAccount(scheme, { date: ctx.today, count: 12 });
    const key = randomUUID();
    const a = await collect(id, '1000', ctx.today, '0', key);
    const b = await collect(id, '1000', ctx.today, '0', key);
    expect(a.status).toBe(201);
    expect(b.headers['idempotent-replay']).toBe('true');
    expect((await account(id)).balance.toFixed(2)).toBe('1000.00');
  });

  it('concurrent collections never pay more than the schedule', async () => {
    const scheme = await createScheme('RDCON', { dueDayOfMonth: null, maxAdvanceInstallments: null });
    const id = await openAccount(scheme, { date: ctx.today, count: 3 });
    const results = await Promise.all(Array.from({ length: 6 }, () => collect(id, '1000', ctx.today)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(3);
    expect(results.filter((r) => r.status !== 201).map((r) => r.body.params?.reason)).toEqual(Array(3).fill('SCHEDULE_COMPLETE'));
    const a = await account(id);
    expect(a.balance.toFixed(2)).toBe('3000.00');
    expect(a.paid_installments).toBe(3);
  });
});

describe('agents, PDFs and access', () => {
  let id: string;
  beforeAll(async () => {
    const scheme = (await ctx.prisma.rdScheme.findUniqueOrThrow({ where: { code: 'RDM' } })).id;
    id = await openAccount(scheme, { date: ctx.today, count: 12, deposit: '1000' });
  });

  it('lists field agents and reassigns accounts with an audit record', async () => {
    const agents = await officer.get(`/rd/agents?branchId=${ctx.hoId}`);
    expect(agents.body.map((u: { id: string }) => u.id)).toEqual([agentId]);
    const denied = await officer.put(`/rd/accounts/${id}/agent`, { agentUserId: agentId });
    expect(denied.status).toBe(403);
    const ok = await manager.put(`/rd/accounts/${id}/agent`, { agentUserId: agentId, reason: 'Area allocation' });
    expect(ok.body.agentUserId).toBe(agentId);
    expect(await ctx.prisma.auditLog.count({ where: { entity_id: id, action: 'rd.agentAssign' } })).toBe(1);
    expect((await officer.get(`/rd/accounts?agentUserId=${agentId}`)).body.data.map((r: { id: string }) => r.id)).toContain(id);
  });

  it.each([['passbook', 'en+gu'], ['passbook', 'gu'], ['certificate', 'en'], ['certificate', 'gu']])('renders the %s PDF in %s', async (doc, lang) => {
    const res = await officer.get(`/rd/accounts/${id}/pdf/${doc}?lang=${encodeURIComponent(lang)}`).buffer(true).parse((r, cb) => {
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

  it('another branch can neither see nor collect; the auditor only reads', async () => {
    const s = await ctx.prisma.society.findFirstOrThrow();
    const br2 = await ctx.prisma.branch.create({ data: { society_id: s.id, code: 'BR2', name: 'Branch 2' } });
    await staff(ctx, 'br2officer', 'DEPOSIT_OFFICER', br2.id);
    const other = api(ctx, (await login(ctx, 'br2officer')).accessToken);
    expect((await other.get('/rd/accounts')).body.total).toBe(0);
    expect((await other.get(`/rd/accounts/${id}`)).body.code).toBe('FORBIDDEN_BRANCH');
    expect((await other.post(`/rd/accounts/${id}/collections`, { amount: '1000', valueDate: ctx.today, payment: CASH })).body.code).toBe('FORBIDDEN_BRANCH');
    await staff(ctx, 'auditor', 'AUDITOR');
    const auditor = api(ctx, (await login(ctx, 'auditor')).accessToken);
    expect((await auditor.get(`/rd/accounts/${id}`)).status).toBe(200);
    expect((await auditor.post(`/rd/accounts/${id}/collections`, { amount: '1000', valueDate: ctx.today, payment: CASH })).status).toBe(403);
  });

  it('a member with an open RD cannot be closed', async () => {
    const res = await manager.post(`/members/${memberId}/status-change`, { action: 'CLOSE', effectiveDate: ctx.today, reason: 'Leaving', refund: CASH });
    expect(res.body).toMatchObject({ code: 'MEMBER_HAS_BALANCES' });
    expect(res.body.params.rdAccounts).toBeGreaterThan(0);
  });
});

describe('ledger integrity', () => {
  it('RD transactions are append-only', async () => {
    const t = await ctx.prisma.rdTransaction.findFirstOrThrow();
    await expect(ctx.prisma.rdTransaction.update({ where: { id: t.id }, data: { remarks: 'edited' } })).rejects.toThrow(/IMMUTABLE_RECORD/);
  });

  it('every RD balance equals its ledger balance and every voucher balances', async () => {
    expect(await ctx.prisma.$queryRaw<unknown[]>`SELECT * FROM cssl_vw_rd_balance_mismatches`).toEqual([]);
    expect(await ctx.prisma.$queryRaw<unknown[]>`SELECT * FROM cssl_vw_unbalanced_vouchers`).toEqual([]);
    const [tot] = await ctx.prisma.$queryRaw<{ d: string; c: string }[]>`SELECT SUM(debit)::text d, SUM(credit)::text c FROM cssl_ledger_entries`;
    expect(tot.d).toBe(tot.c);
  });

  it('the dashboard shows RD deposits from the ledger', async () => {
    const res = await admin.get('/dashboard/summary');
    const [row] = await ctx.prisma.$queryRaw<{ b: string }[]>`
      SELECT SUM(le.credit - le.debit)::text b FROM cssl_ledger_entries le JOIN cssl_chart_of_accounts a ON a.id = le.account_id WHERE a.code = '2102'`;
    expect(res.body.rdDeposits).toBe(row.b);
  });
});
