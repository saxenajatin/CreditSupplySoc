/**
 * Phase 17 exit criteria:
 *  - report totals reconcile with the trial balance: every register is read from the product transaction tables, and
 *    its total equals the trial-balance balance of that product's control accounts (as of today and as of an earlier
 *    date); the day book and cash book agree with the trial balance; a configurable template agrees with the balance sheet
 *  - Gujarati survives Excel and PDF round trips: what goes into the file is read back out of it unchanged
 * plus filters (branch, agent, member, product, status), branch scope, module permissions, template validation and
 * the export audit trail.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import Decimal from 'decimal.js';
import ExcelJS from 'exceljs';
import { addDays, addMonths, startOfMonth } from '@cssl/financial-engine';
import { createFinancialYear, toDbDate } from '@cssl/database';
import { createTranslator, resources } from '@cssl/i18n';
import { api, bootstrap, login, memberInput, setRules, staff, TestCtx } from './helpers';

type Api = ReturnType<typeof api>;
let ctx: TestCtx;
let admin: Api;
let checker: Api;
let manager: Api;
let officer: Api;
let loanOfficer: Api;
let b2manager: Api;
let b2Id: string;
let memberId: string;
let otherMemberId: string;
let agentId: string;
let savingsId: string;
let sbSchemeId: string;
let L0: string;
let MID: string; // a date between the first transactions and today
const tr = createTranslator(resources);

const CASH = { paymentMode: 'CASH' };
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
const SB_TERMS = {
  interestRate: '4', interestMethod: 'DAILY_PRODUCT', dayCountBasis: 'ACT_365F', minBalanceFromDay: 10, postingFrequency: 'MONTHLY',
  minInterestPosting: '0', roundingMode: 'HALF_UP', roundingUnit: '0.01', minOpeningBalance: '500', minBalance: '100', maxBalance: null,
  maxDepositPerTxn: '200000', maxWithdrawalPerTxn: null, maxWithdrawalsPerMonth: null, withdrawalApprovalAbove: '5000', interestOnClosure: true,
};
const RD_TERMS = {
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
const FD_TERMS = {
  interestTypes: ['CUMULATIVE', 'NON_CUMULATIVE'], payoutFrequencies: ['MONTHLY', 'QUARTERLY', 'YEARLY'], payoutInterestMethod: 'DAY_COUNT',
  cumulativeMethod: 'COMPOUND', compoundingFrequency: 'QUARTERLY', brokenPeriod: 'FRACTIONAL_COMPOUND', dayCountBasis: 'ACT_365F',
  roundingMode: 'HALF_UP', roundingUnit: '0.01', minAmount: '1000', maxAmount: null, amountMultiple: '100', minTenureDays: 7, maxTenureDays: 3660,
  rateSlabs: [{ minDays: 7, ratePercent: '7' }], seniorCitizenExtraRate: '0.5', seniorCitizenAge: 60, tdsApplicable: false,
  prematureAllowed: true, lockInDays: 7, prematureRateBasis: 'COMPLETED_TENURE_SLAB', capAtContractedRate: true, prematurePenaltyRate: '1',
  minimumDaysForInterest: 7, renewalAllowed: true,
};
const LOAN_TERMS = {
  repaymentFrequency: 'MONTHLY', method: 'REDUCING_BALANCE_EMI', interestComputation: 'PERIODIC_RATE', dayCountBasis: 'ACT_365F',
  roundingMode: 'HALF_UP', roundingUnit: '0.01', emiRoundingMode: 'HALF_UP', emiRoundingUnit: '0.01', monthEndRule: 'CLAMP', holidayRule: 'NONE',
  minRatePercent: '10', maxRatePercent: '14', minAmount: '5000', maxAmount: '500000', minInstallments: 2, maxInstallments: 60,
  processingFeePercent: '1', processingFeeFlat: '0', processingFeeMin: '100', processingFeeMax: null, feeTaxPercent: '18',
  allocationOrder: ['PENAL', 'CHARGES', 'INTEREST', 'PRINCIPAL'], graceDays: 5, penalType: 'FLAT_PER_INSTALLMENT', penalRatePercent: null,
  penalFlatAmount: '100', penalAccrueFrom: 'DUE_DATE', allowAdvance: true, partPaymentAllowed: true, partPaymentMinAmount: '1000',
  partPaymentModes: ['REDUCE_TENURE', 'REDUCE_EMI'], foreclosureAllowed: true, foreclosureMinDays: 0, foreclosureChargePercent: '2',
  foreclosureChargeFlat: null, minAgeYears: 18, maxAgeYears: 65, minMembershipDays: 90, maxActiveLoans: 3, shareMultipleLimit: null,
  maxRepaymentToIncomePercent: '50', minGuarantors: 1, maxGuarantors: 2, maxGuaranteesPerMember: 3, maxLoanToValuePercent: null,
  requiredDocuments: ['IDENTITY_PROOF'],
};

async function approve(approvalId: string, by: Api = checker) {
  const res = await by.post(`/approvals/${approvalId}/decision`, { decision: 'APPROVE' });
  expect(res.status).toBe(200);
}

async function newMember(branchId: string, by: Api, approver: Api, overrides: Record<string, unknown> = {}) {
  const created = await by.post('/members', memberInput(branchId, ctx.today, overrides));
  expect(created.status).toBe(201);
  await approve(created.body.approval.approvalId, approver);
  await ctx.prisma.member.update({ where: { id: created.body.id }, data: { admission_date: toDbDate('2020-01-01') } });
  return created.body.id as string;
}

const binary = (r: import('supertest').Test) =>
  r.buffer(true).parse((res, cb) => {
    const chunks: Buffer[] = [];
    res.on('data', (c: Buffer) => chunks.push(c));
    res.on('end', () => cb(null, Buffer.concat(chunks)));
  });

beforeAll(async () => {
  ctx = await bootstrap();
  const D0 = addMonths(startOfMonth(ctx.today), -2);
  L0 = addMonths(startOfMonth(ctx.today), -1);
  MID = addDays(L0, 5);
  await setRules(ctx);
  const society = await ctx.prisma.society.findFirstOrThrow();
  b2Id = (await ctx.prisma.branch.create({ data: { society_id: society.id, code: 'B2', name: 'Branch Two', name_gu: 'શાખા બે' } })).id;
  await staff(ctx, 'admin', 'SOCIETY_ADMIN');
  await staff(ctx, 'manager', 'BRANCH_MANAGER', ctx.hoId);
  await staff(ctx, 'checker', 'BRANCH_MANAGER', ctx.hoId);
  await staff(ctx, 'officer', 'DEPOSIT_OFFICER', ctx.hoId);
  await staff(ctx, 'loanofficer', 'LOAN_OFFICER', ctx.hoId);
  await staff(ctx, 'cm', 'COLLECTION_MANAGER', ctx.hoId);
  await staff(ctx, 'b2manager', 'BRANCH_MANAGER', b2Id);
  await staff(ctx, 'b2checker', 'BRANCH_MANAGER', b2Id);
  const agentUser = await staff(ctx, 'agent', 'FIELD_AGENT', ctx.hoId);
  admin = api(ctx, (await login(ctx, 'admin')).accessToken);
  manager = api(ctx, (await login(ctx, 'manager')).accessToken);
  checker = api(ctx, (await login(ctx, 'checker')).accessToken);
  officer = api(ctx, (await login(ctx, 'officer')).accessToken);
  const loanOfficerToken = (await login(ctx, 'loanofficer')).accessToken;
  loanOfficer = api(ctx, loanOfficerToken);
  b2manager = api(ctx, (await login(ctx, 'b2manager')).accessToken);
  const b2checker = api(ctx, (await login(ctx, 'b2checker')).accessToken);
  const cm = api(ctx, (await login(ctx, 'cm')).accessToken);
  const agent = api(ctx, (await login(ctx, 'agent')).accessToken);

  const year = Number(D0.slice(0, 4));
  const fyStart = Number(D0.slice(5, 7)) >= 4 ? `${year}-04-01` : `${year - 1}-04-01`;
  if (!(await ctx.prisma.financialYear.findFirst({ where: { start_date: toDbDate(fyStart) } }))) {
    await createFinancialYear(ctx.prisma, { societyId: society.id, startDate: fyStart, fyStartMonth: 4 });
  }

  memberId = await newMember(ctx.hoId, manager, checker, { firstName: 'Ramesh', lastName: 'Patel', fullNameGu: 'રમેશભાઈ ક્ષત્રિય પટેલ' });
  otherMemberId = await newMember(ctx.hoId, manager, checker);
  const b2Member = await newMember(b2Id, b2manager, b2checker, { fullNameGu: 'સીતાબેન શ્રીમાળી' });

  // Savings: opening deposit, a later deposit, a withdrawal; a second member; and an account in branch 2.
  const sbScheme = await admin.post('/savings/schemes', { code: 'SBR', name: 'Savings', nameGu: 'સામાન્ય બચત ખાતું', terms: SB_TERMS }, false);
  sbSchemeId = sbScheme.body.id;
  const sb = await officer.post('/savings/accounts', { memberId, schemeId: sbSchemeId, openingDate: L0, openingDeposit: '5000', payment: CASH });
  await approve(sb.body.approval.approvalId);
  savingsId = sb.body.id;
  expect((await officer.post(`/savings/accounts/${savingsId}/deposits`, { amount: '1500', valueDate: addDays(L0, 9), payment: CASH })).status).toBe(201);
  expect((await officer.post(`/savings/accounts/${savingsId}/withdrawals`, { amount: '1200', valueDate: addDays(L0, 12), payment: CASH })).status).toBe(201);
  const sb2 = await officer.post('/savings/accounts', { memberId: otherMemberId, schemeId: sbSchemeId, openingDate: L0, openingDeposit: '900', payment: CASH });
  await approve(sb2.body.approval.approvalId);
  const sb3 = await b2manager.post('/savings/accounts', { memberId: b2Member, schemeId: sbSchemeId, openingDate: L0, openingDeposit: '2500', payment: CASH });
  await approve(sb3.body.approval.approvalId, b2checker);

  const rdScheme = await admin.post('/rd/schemes', { code: 'RDR', name: 'RD', terms: RD_TERMS }, false);
  const rd = await officer.post('/rd/accounts', {
    memberId, schemeId: rdScheme.body.id, openingDate: L0, installmentAmount: '1000', installmentCount: 12, initialDeposit: '0', payment: CASH,
  });
  await approve(rd.body.approval.approvalId);
  expect((await officer.post(`/rd/accounts/${rd.body.id}/collections`, { amount: '1000', lateFee: '0', valueDate: L0, payment: CASH })).status).toBe(201);
  expect((await officer.post(`/rd/accounts/${rd.body.id}/collections`, { amount: '1000', lateFee: '0', valueDate: addDays(L0, 10), payment: CASH })).status).toBe(201);

  const fdScheme = await admin.post('/fd/schemes', { code: 'FDR', name: 'FD', terms: FD_TERMS }, false);
  const fd = await officer.post('/fd/accounts', {
    memberId, schemeId: fdScheme.body.id, openingDate: L0, principal: '50000', tenureMonths: 12, tenureDays: 0, interestType: 'CUMULATIVE', payoutFrequency: null, payment: CASH,
  });
  await approve(fd.body.approval.approvalId);

  const product = await admin.post('/loans/products', { code: 'PLR', name: 'Personal loan', nameGu: 'વ્યક્તિગત લોન', category: 'PERSONAL', terms: LOAN_TERMS }, false);
  const app = await loanOfficer.post('/loans/accounts', {
    memberId, productId: product.body.id, applicationDate: ctx.today, requestedAmount: '60000', requestedInstallments: 12, purpose: 'Business',
  });
  expect(app.status).toBe(201);
  const loanId = app.body.id;
  expect((await loanOfficer.post(`/loans/accounts/${loanId}/guarantors`, { guarantorMemberId: otherMemberId }, false)).status).toBe(201);
  const file = await ctx.http.post('/api/v1/files?purpose=loan-document').set('Authorization', `Bearer ${loanOfficerToken}`)
    .attach('file', PNG, { filename: 'id.png', contentType: 'image/png' });
  const doc = await loanOfficer.post(`/loans/accounts/${loanId}/documents`, { documentType: 'IDENTITY_PROOF', fileId: file.body.id }, false);
  expect((await manager.put(`/loans/accounts/${loanId}/documents/${doc.body.id}/verify`, { status: 'VERIFIED' })).status).toBe(200);
  expect((await loanOfficer.put(`/loans/accounts/${loanId}/assessment`, {
    monthlyIncome: '50000', otherMonthlyObligations: '5000', riskGrade: 'LOW', recommendedAmount: '60000', recommendedRatePercent: '12',
    recommendedInstallments: 12, remarks: 'Regular income',
  })).status).toBe(200);
  const rec = await loanOfficer.post(`/loans/accounts/${loanId}/recommend`, { remarks: 'Recommended' });
  await approve(rec.body.approvalId);
  await ctx.prisma.loanAccount.update({ where: { id: loanId }, data: { sanction_date: toDbDate(addDays(D0, -3)) } });
  expect((await loanOfficer.put(`/loans/accounts/${loanId}/agreement`, { agreementDate: addDays(D0, -2), agreementNo: 'AG-R1' })).status).toBe(200);
  const disb = await manager.post(`/loans/accounts/${loanId}/disbursement`, { disbursementDate: D0, payment: CASH });
  await approve(disb.body.approvalId);
  const emi = (await ctx.prisma.loanAccount.findUniqueOrThrow({ where: { id: loanId } })).installment_amount!.toFixed(2);
  expect((await manager.post(`/loans/accounts/${loanId}/repayments`, { amount: emi, valueDate: addMonths(D0, 1), payment: CASH })).status).toBe(201);

  // A field agent collects a savings deposit at the member's door.
  const a = await cm.post('/agents', { userId: agentUser.id, branchId: ctx.hoId, cashLimit: '50000', joiningDate: L0 }, false);
  agentId = a.body.id;
  expect((await cm.post(`/agents/${agentId}/allocations`, { accountType: 'SAVINGS', accountId: savingsId, fromDate: L0 }, false)).status).toBe(201);
  const clientTxnId = randomUUID();
  expect((await agent.post('/agents/collections', {
    clientTxnId, accountType: 'SAVINGS', accountId: savingsId, amount: '700', lateFee: '0', paymentMode: 'CASH', valueDate: ctx.today,
  }, clientTxnId)).status).toBe(201);
}, 300_000);

afterAll(async () => ctx?.close());

const run = async (by: Api, code: string, q: Record<string, string> = {}) => {
  const res = await by.get(`/reports/${encodeURIComponent(code)}?${new URLSearchParams(q).toString()}`);
  return res;
};
const fyFrom = () => `${Number(ctx.today.slice(5, 7)) >= 4 ? ctx.today.slice(0, 4) : Number(ctx.today.slice(0, 4)) - 1}-04-01`;

/** Trial-balance closing balance (debit − credit) of the accounts mapped to a posting component, as of a date. */
async function controlBalance(component: string, asOf: string, branchId?: string): Promise<Decimal> {
  const maps = await ctx.prisma.accountingMapping.findMany({ where: { component, status: 'ACTIVE' }, select: { account_id: true } });
  const ids = new Set(maps.map((m) => m.account_id));
  expect(ids.size).toBeGreaterThan(0);
  const tb = await admin.get(`/accounting/statements/trial-balance?from=2000-01-01&to=${asOf}${branchId ? `&branchId=${branchId}` : ''}`);
  expect(tb.status).toBe(200);
  expect(tb.body.balanced).toBe(true);
  return (tb.body.rows as { accountId: string; closingDr: string; closingCr: string }[])
    .filter((r) => ids.has(r.accountId))
    .reduce((s, r) => s.plus(r.closingDr).minus(r.closingCr), new Decimal(0));
}

describe('report totals reconcile with the trial balance', () => {
  const dates = () => [['today', ctx.today], ['mid-period', MID]] as const;

  it.each(['today', 'mid-period'])('registers equal their control accounts (%s)', async (which) => {
    const asOf = dates().find(([w]) => w === which)![1];
    const checks: [string, string, string, 1 | -1][] = [
      ['member-register', 'shareCapital', 'SHARE_CAPITAL', -1],
      ['savings-register', 'balance', 'SAVINGS_DEPOSIT', -1],
      ['rd-register', 'balance', 'RD_DEPOSIT', -1],
      ['fd-register', 'balance', 'FD_DEPOSIT', -1],
      ['fd-register', 'interestPayable', 'FD_INTEREST_PAYABLE', -1],
      ['loan-register', 'outstanding', 'LOAN_PRINCIPAL', 1],
    ];
    for (const [code, col, component, sign] of checks) {
      const r = await run(admin, code, { asOf });
      expect(r.status).toBe(200);
      const gl = (await controlBalance(component, asOf)).mul(sign);
      expect([code, col, r.body.totals[col]]).toEqual([code, col, gl.toFixed(2)]);
    }
  });

  it('mid-period balances differ from today (the as-of date is honoured)', async () => {
    const mid = await run(admin, 'savings-register', { asOf: MID });
    const now = await run(admin, 'savings-register', { asOf: ctx.today });
    expect(mid.body.totals.balance).toBe('8400.00'); // 5000 + 900 + 2500 before the later deposit, withdrawal and agent collection
    expect(new Decimal(now.body.totals.balance).gt(mid.body.totals.balance)).toBe(true);
    const rdMid = await run(admin, 'rd-register', { asOf: MID });
    expect(rdMid.body.totals.balance).toBe('1000.00');
  });

  it('per branch, registers equal the branch trial balance', async () => {
    for (const branchId of [ctx.hoId, b2Id]) {
      const r = await run(admin, 'savings-register', { asOf: ctx.today, branchId });
      expect(r.body.totals.balance).toBe((await controlBalance('SAVINGS_DEPOSIT', ctx.today, branchId)).neg().toFixed(2));
    }
  });

  it('the deposit summary adds up the deposit registers', async () => {
    const sum = await run(admin, 'deposit-summary', { asOf: ctx.today });
    const parts = await Promise.all(['savings-register', 'rd-register', 'fd-register'].map((c) => run(admin, c, { asOf: ctx.today })));
    expect(sum.body.totals.balance).toBe(parts.reduce((s, p) => s.plus(p.body.totals.balance), new Decimal(0)).toFixed(2));
    expect(sum.body.totals.accounts).toBe(String(parts.reduce((n, p) => n + p.body.rows.length, 0)));
  });

  it('the day book, cash book and trial-balance report agree with the trial balance', async () => {
    const q = { from: fyFrom(), to: ctx.today };
    const tb = await admin.get(`/accounting/statements/trial-balance?from=${q.from}&to=${q.to}`);
    const day = await run(admin, 'day-book', q);
    expect(day.body.totals.debit).toBe(tb.body.totals.debit);
    expect(day.body.totals.credit).toBe(tb.body.totals.credit);
    const tbr = await run(admin, 'trial-balance', q);
    expect(tbr.body.totals).toEqual(tb.body.totals);
    expect(tbr.body.notes).toContain('reports:notes.balanced');

    const cash = await run(admin, 'cash-book', q);
    const closing = cash.body.rows[cash.body.rows.length - 1];
    const cashIds = new Set((await ctx.prisma.ledgerAccount.findMany({ where: { is_cash: true } })).map((a) => a.id));
    const glCash = (tb.body.rows as { accountId: string; closingDr: string; closingCr: string }[])
      .filter((r) => cashIds.has(r.accountId)).reduce((s, r) => s.plus(r.closingDr).minus(r.closingCr), new Decimal(0));
    expect(closing.balance).toBe(glCash.toFixed(2));
    const opening = new Decimal(cash.body.rows[0].balance);
    expect(opening.plus(cash.body.totals.debit).minus(cash.body.totals.credit).toFixed(2)).toBe(closing.balance);
  });

  it('a configurable BALANCE template of the asset groups equals the balance sheet', async () => {
    const roots = await ctx.prisma.accountGroup.findMany({ where: { nature: 'ASSET', parent_id: null }, select: { code: true } });
    const created = await admin.post('/reports/templates', {
      code: 'ASSETS', name: 'Assets', nameGu: 'મિલકતો', basis: 'BALANCE',
      lines: [
        { key: 'H', type: 'HEADING', label: 'Assets', labelGu: 'મિલકતો' },
        { key: 'ALL', type: 'LINE', label: 'All assets', side: 'DEBIT', groupCodes: roots.map((g) => g.code) },
        { key: 'LOANS', type: 'LINE', label: 'Loans', side: 'DEBIT', accountCodes: [] as string[], groupCodes: roots.map((g) => g.code).slice(0, 1) },
        { key: 'T', type: 'TOTAL', label: 'Total assets', totalOf: ['ALL'] },
        { key: 'NET', type: 'TOTAL', label: 'Others', totalOf: ['ALL', '-LOANS'] },
      ],
    }, false);
    expect(created.status).toBe(201);
    const bs = await admin.get(`/accounting/statements/balance-sheet?asOf=${ctx.today}`);
    const r = await run(admin, 'template:ASSETS', { asOf: ctx.today });
    expect(r.status).toBe(200);
    const total = r.body.rows.find((x: { line: { en: string } }) => x.line?.en === 'Total assets');
    expect(total.amount).toBe(bs.body.totalAssets);
    const net = r.body.rows.find((x: { line: { en: string } }) => x.line?.en === 'Others');
    const loans = r.body.rows.find((x: { line: { en: string } }) => x.line?.en === 'Loans');
    expect(new Decimal(net.amount).plus(loans.amount).toFixed(2)).toBe(bs.body.totalAssets);
    expect((await admin.get('/reports')).body.map((c: { code: string }) => c.code)).toContain('template:ASSETS');
  });
});

describe('filters, branch scope and permissions', () => {
  it('filters by member, agent, scheme and status', async () => {
    const byMember = await run(admin, 'savings-register', { memberId });
    expect(byMember.body.rows).toHaveLength(1);
    const byAgent = await run(admin, 'savings-register', { agentId });
    expect(byAgent.body.rows.map((r: { accountNo: string }) => r.accountNo)).toEqual(byMember.body.rows.map((r: { accountNo: string }) => r.accountNo));
    expect((await run(admin, 'savings-register', { productId: sbSchemeId })).body.rows).toHaveLength(3);
    expect((await run(admin, 'savings-register', { status: 'CLOSED' })).body.rows).toHaveLength(0);
    expect((await run(admin, 'savings-register', { status: 'BOGUS' })).body.code).toBe('VALIDATION_FAILED');
    const col = await run(admin, 'collection-register', { from: L0, to: ctx.today, agentId });
    expect(col.body.rows).toHaveLength(1);
    expect(col.body.totals.amount).toBe('700.00');
    const shares = await run(admin, 'share-register', { from: '2000-01-01', to: ctx.today, memberId });
    expect(shares.body.rows.length).toBeGreaterThan(0);
  });

  it('a period report needs its period; an unknown report is not found', async () => {
    expect((await run(admin, 'day-book')).body.code).toBe('REPORT_FILTER_REQUIRED');
    expect((await run(admin, 'general-ledger', { from: L0, to: ctx.today })).body.code).toBe('REPORT_FILTER_REQUIRED');
    expect((await run(admin, 'no-such-report')).status).toBe(404);
    expect((await run(admin, 'template:NOPE', { asOf: ctx.today })).status).toBe(404);
  });

  it('a branch manager sees only their branch', async () => {
    const r = await run(b2manager, 'savings-register', { asOf: ctx.today });
    expect(r.status).toBe(200);
    expect(r.body.rows).toHaveLength(1);
    expect(r.body.totals.balance).toBe('2500.00');
    expect((await run(b2manager, 'savings-register', { branchId: ctx.hoId })).status).toBe(403);
    const exp = await b2manager.get(`/reports/savings-register/export?format=csv&branchId=${ctx.hoId}`);
    expect(exp.status).toBe(403);
  });

  it('each report needs its module permission', async () => {
    const cat = await loanOfficer.get('/reports');
    const codes = cat.body.map((c: { code: string }) => c.code);
    expect(codes).toContain('loan-register');
    expect(codes).not.toContain('savings-register');
    expect(codes).not.toContain('trial-balance');
    expect((await run(loanOfficer, 'savings-register')).status).toBe(403);
    expect((await run(loanOfficer, 'loan-register')).status).toBe(200);
  });

  it('templates: validated, unique, only for those who manage them, and retired not deleted', async () => {
    const bad = await admin.post('/reports/templates', {
      code: 'BAD', name: 'Bad', basis: 'MOVEMENT', lines: [{ key: 'A', type: 'LINE', label: 'A', groupCodes: ['NO_SUCH_GROUP'] }],
    }, false);
    expect(bad.body.code).toBe('REPORT_TEMPLATE_UNKNOWN_CODE');
    const order = await admin.post('/reports/templates', {
      code: 'BAD2', name: 'Bad', basis: 'MOVEMENT', lines: [{ key: 'T', type: 'TOTAL', label: 'T', totalOf: ['LATER'] }, { key: 'LATER', type: 'LINE', label: 'L', accountCodes: ['1001'] }],
    }, false);
    expect(order.body.code).toBe('VALIDATION_FAILED');
    const dup = await admin.post('/reports/templates', { code: 'ASSETS', name: 'Again', basis: 'BALANCE', lines: [{ key: 'A', type: 'LINE', label: 'A', accountCodes: ['1001'] }] }, false);
    expect(dup.body.code).toBe('REPORT_TEMPLATE_EXISTS');
    expect((await manager.post('/reports/templates', { code: 'MGR', name: 'M', basis: 'BALANCE', lines: [{ key: 'A', type: 'LINE', label: 'A', accountCodes: ['1001'] }] }, false)).status).toBe(403);

    const mv = await admin.post('/reports/templates', {
      code: 'INCOME', name: 'Income', basis: 'MOVEMENT', lines: [{ key: 'I', type: 'LINE', label: 'Income', side: 'CREDIT', groupCodes: (await ctx.prisma.accountGroup.findMany({ where: { nature: 'INCOME', parent_id: null } })).map((g) => g.code) }],
    }, false);
    expect(mv.status).toBe(201);
    const pl = await admin.get(`/accounting/statements/profit-and-loss?from=${fyFrom()}&to=${ctx.today}`);
    const r = await run(admin, 'template:INCOME', { from: fyFrom(), to: ctx.today });
    expect(r.body.rows[0].amount).toBe(pl.body.totalIncome);
    expect((await run(admin, 'template:INCOME', { asOf: ctx.today })).body.code).toBe('REPORT_FILTER_REQUIRED');

    const upd = await admin.put(`/reports/templates/${mv.body.id}`, { code: 'INCOME', name: 'Income v2', basis: 'MOVEMENT', lines: mv.body.lines });
    expect(upd.status).toBe(200);
    expect(upd.body.version).toBe(2);
    expect((await admin.post(`/reports/templates/${mv.body.id}/status`, { status: 'INACTIVE' }, false)).status).toBe(201);
    expect((await run(admin, 'template:INCOME', { from: fyFrom(), to: ctx.today })).status).toBe(404);
    await expect(ctx.prisma.reportTemplate.delete({ where: { id: mv.body.id } })).rejects.toThrow(/CSSL_IMMUTABLE_RECORD/);
  });
});

describe('Gujarati survives Excel, CSV and PDF round trips', () => {
  const gu = (key: string) => tr('gu', key);
  let expectedName: string;
  let societyGu: string;

  beforeAll(async () => {
    expectedName = (await ctx.prisma.member.findUniqueOrThrow({ where: { id: memberId } })).full_name_gu!;
    societyGu = (await ctx.prisma.society.findFirstOrThrow()).name_gu!;
    expect(expectedName).toBe('રમેશભાઈ ક્ષત્રિય પટેલ');
  });

  it('Excel (gu): every Gujarati text is read back unchanged, amounts stay numbers equal to the report totals', async () => {
    const json = await run(admin, 'savings-register', { asOf: ctx.today });
    const res = await binary(admin.get(`/reports/savings-register/export?format=xlsx&lang=gu&asOf=${ctx.today}`));
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('spreadsheetml');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(new Uint8Array(res.body as Buffer).buffer as ArrayBuffer);
    const ws = wb.worksheets[0];
    const cells: unknown[] = [];
    ws.eachRow((r) => r.eachCell((c) => cells.push(c.value)));
    expect(cells).toContain(societyGu);
    expect(cells).toContain(gu('reports:titles.savings-register'));
    for (const col of json.body.columns) expect(cells).toContain(gu(col.label));
    expect(cells).toContain(expectedName);
    expect(cells).toContain('સામાન્ય બચત ખાતું');
    expect(cells).toContain(gu('savings:statuses.ACTIVE'));
    // The totals row: label in Gujarati, amount as a number equal to the server's decimal total.
    let totalRow: ExcelJS.Row | undefined;
    ws.eachRow((r) => { if (r.getCell(1).value === gu('reports:total')) totalRow = r; });
    expect(totalRow).toBeDefined();
    const balanceCol = json.body.columns.findIndex((c: { key: string }) => c.key === 'balance') + 1;
    expect(new Decimal(totalRow!.getCell(balanceCol).value as number).toFixed(2)).toBe(json.body.totals.balance);
    expect(totalRow!.getCell(balanceCol).numFmt).toBe('#,##0.00;-#,##0.00');
  });

  it('Excel (en+gu): bilingual cells keep both languages', async () => {
    const res = await binary(admin.get(`/reports/member-register/export?format=xlsx&lang=${encodeURIComponent('en+gu')}`));
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(new Uint8Array(res.body as Buffer).buffer as ArrayBuffer);
    const cells: unknown[] = [];
    wb.worksheets[0].eachRow((r) => r.eachCell((c) => cells.push(c.value)));
    expect(cells).toContain(`${tr('en', 'reports:col.memberNo')} / ${gu('reports:col.memberNo')}`);
    expect(cells.some((v) => typeof v === 'string' && v.endsWith(` / ${expectedName}`))).toBe(true);
  });

  it('CSV (gu): UTF-8 with a byte-order mark; Gujarati and plain amounts read back', async () => {
    const res = await binary(admin.get(`/reports/savings-register/export?format=csv&lang=gu&memberId=${memberId}`));
    const buf = res.body as Buffer;
    expect([...buf.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const text = buf.toString('utf8').slice(1);
    const lines = text.trim().split('\r\n');
    expect(lines[0].split(',')).toContain(gu('reports:col.name'));
    expect(lines[1]).toContain(expectedName);
    expect(lines[2].startsWith(gu('reports:total'))).toBe(true);
    expect(lines[2].endsWith((await run(admin, 'savings-register', { memberId })).body.totals.balance)).toBe(true);
  });

  /** Text as a PDF reader copies it: shaped Gujarati clusters come from the ActualText the renderer writes. */
  const pdfText = (pdf: Buffer) => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cssl-pdf-')), 'r.pdf');
    fs.writeFileSync(file, pdf);
    const pages = JSON.parse(execFileSync(process.execPath, [path.join(__dirname, 'pdf-text.mjs'), file]).toString()) as string[];
    return pages.join('\n');
  };
  const squash = (s: string) => s.replace(/\s+/g, '');

  it.each(['gu', 'en+gu'])('PDF (%s): the Gujarati text is extracted back unchanged', async (lang) => {
    const res = await binary(admin.get(`/reports/savings-register/export?format=pdf&lang=${encodeURIComponent(lang)}&asOf=${ctx.today}`));
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    const text = pdfText(res.body as Buffer);
    expect([text.includes('\u0000'), text.includes('\uFFFD')]).toEqual([false, false]);
    const body = squash(text);
    for (const s of [societyGu, gu('reports:titles.savings-register'), gu('reports:col.name'), gu('reports:col.balance'), expectedName,
      'સામાન્ય બચત ખાતું', gu('savings:statuses.ACTIVE'), gu('reports:total'), gu('reports:notes.currentStatus')]) {
      expect([s, body.includes(squash(s))]).toEqual([s, true]);
    }
    if (lang === 'en+gu') expect(body).toContain(squash(tr('en', 'reports:titles.savings-register')));
  });

  it('PDF (gu): conjunct-heavy names (શ્રી, ક્ષ) survive', async () => {
    const res = await binary(admin.get(`/reports/member-register/export?format=pdf&lang=gu&branchId=${b2Id}`));
    const body = squash(pdfText(res.body as Buffer));
    expect(body).toContain(squash('સીતાબેન શ્રીમાળી'));
    expect(body).toContain(squash('શાખા બે'));
  });

  it('every export is written to the audit trail', async () => {
    const logs = await ctx.prisma.auditLog.findMany({ where: { action: 'reports.export' } });
    expect(logs.length).toBeGreaterThanOrEqual(6);
    expect(logs.some((l) => (l.after_data as { code?: string })?.code === 'savings-register')).toBe(true);
  });
});
