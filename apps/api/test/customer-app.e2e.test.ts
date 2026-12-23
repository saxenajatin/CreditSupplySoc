/**
 * Phase 15 exit criterion (server side of the customer mobile app): the member's read-only financial views are
 * verified against the API — every balance, schedule, statement and position the app shows equals what staff see for
 * the same account — and a member can never see another member's data or move money.
 * Also: OTP sign-in and the customer session limits, nominee and photo self-service, and service requests end to end.
 */
import { createHash, randomUUID } from 'node:crypto';
import { addDays, addMonths, startOfMonth } from '@cssl/financial-engine';
import { createFinancialYear, toDbDate } from '@cssl/database';
import Decimal from 'decimal.js';
import { formatCurrency } from '@cssl/i18n';
import { PdfService } from '../src/modules/documents/pdf.service';
import { api, bootstrap, login, memberInput, setRules, staff, TestCtx } from './helpers';

type Api = ReturnType<typeof api>;
let ctx: TestCtx;
let checker: Api;
let manager: Api;
let officer: Api;
let admin: Api;
let me: Api;
let other: Api;
let meToken: { accessToken: string; refreshToken: string; sessionId: string };
let memberId: string;
let otherMemberId: string;
let guarantorName: string;
let savingsId: string;
let rdId: string;
let fdId: string;
let loanId: string;
let otherSavingsId: string;
let collectionId: string;
let D0: string;

const CASH = { paymentMode: 'CASH' };
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');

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

async function newMember(overrides: Record<string, unknown> = {}) {
  const input = memberInput(ctx.hoId, ctx.today, overrides);
  const created = await manager.post('/members', input);
  expect(created.status).toBe(201);
  await approve(created.body.approval.approvalId);
  await ctx.prisma.member.update({ where: { id: created.body.id }, data: { admission_date: toDbDate('2020-01-01') } });
  return { id: created.body.id as string, mobile: input.mobile as string };
}

/** OTP sign-in as the app does it. The development 'log' provider only logs the code, so the test sets a known one. */
async function otpSignIn(mobile: string) {
  const req = await ctx.http.post('/api/v1/auth/otp/request').send({ mobile, purpose: 'CUSTOMER_LOGIN' });
  expect(req.status).toBe(200);
  const challenge = await ctx.prisma.otpChallenge.findFirstOrThrow({ where: { mobile }, orderBy: { created_at: 'desc' } });
  await ctx.prisma.otpChallenge.update({ where: { id: challenge.id }, data: { code_hash: sha256(`${mobile}:123456`) } });
  return ctx.http.post('/api/v1/auth/otp/verify').send({ mobile, purpose: 'CUSTOMER_LOGIN', code: '123456', deviceId: 'phone-1', deviceName: 'Test phone' });
}

async function setting(key: string, value: unknown, from = '2001-01-01') {
  await ctx.prisma.systemSetting.upsert({
    where: { key_scope_key_effective_from: { key, scope_key: '*', effective_from: toDbDate(from) } },
    create: { key, scope_key: '*', effective_from: toDbDate(from), value: value as object },
    update: { value: value as object },
  });
}

beforeAll(async () => {
  ctx = await bootstrap();
  D0 = addMonths(startOfMonth(ctx.today), -2);
  const L0 = addMonths(startOfMonth(ctx.today), -1);
  await setRules(ctx);
  await staff(ctx, 'admin', 'SOCIETY_ADMIN');
  await staff(ctx, 'manager', 'BRANCH_MANAGER', ctx.hoId);
  await staff(ctx, 'checker', 'BRANCH_MANAGER', ctx.hoId);
  await staff(ctx, 'officer', 'DEPOSIT_OFFICER', ctx.hoId);
  await staff(ctx, 'loanofficer', 'LOAN_OFFICER', ctx.hoId);
  await staff(ctx, 'cm', 'COLLECTION_MANAGER', ctx.hoId);
  const agentUser = await staff(ctx, 'agent', 'FIELD_AGENT', ctx.hoId);
  admin = api(ctx, (await login(ctx, 'admin')).accessToken);
  manager = api(ctx, (await login(ctx, 'manager')).accessToken);
  checker = api(ctx, (await login(ctx, 'checker')).accessToken);
  officer = api(ctx, (await login(ctx, 'officer')).accessToken);
  const loanOfficerToken = (await login(ctx, 'loanofficer')).accessToken;
  const loanOfficer = api(ctx, loanOfficerToken);
  const cm = api(ctx, (await login(ctx, 'cm')).accessToken);
  const agent = api(ctx, (await login(ctx, 'agent')).accessToken);

  // The loan starts two months back: that financial year must exist.
  const society = await ctx.prisma.society.findFirstOrThrow();
  const year = Number(D0.slice(0, 4));
  const fyStart = Number(D0.slice(5, 7)) >= 4 ? `${year}-04-01` : `${year - 1}-04-01`;
  if (!(await ctx.prisma.financialYear.findFirst({ where: { start_date: toDbDate(fyStart) } }))) {
    await createFinancialYear(ctx.prisma, { societyId: society.id, startDate: fyStart, fyStartMonth: 4 });
  }

  const mine = await newMember({ pan: 'ABCDE1234F' });
  memberId = mine.id;
  const theirs = await newMember();
  otherMemberId = theirs.id;
  guarantorName = (await ctx.prisma.member.findUniqueOrThrow({ where: { id: otherMemberId } })).full_name;

  // Savings with a later deposit, an RD with one collection, a cumulative FD and a disbursed loan with one repayment.
  const sbScheme = await admin.post('/savings/schemes', { code: 'SBC', name: 'Savings', nameGu: 'બચત', terms: SB_TERMS }, false);
  const sb = await officer.post('/savings/accounts', { memberId, schemeId: sbScheme.body.id, openingDate: L0, openingDeposit: '5000', payment: CASH });
  await approve(sb.body.approval.approvalId);
  savingsId = sb.body.id;
  expect((await officer.post(`/savings/accounts/${savingsId}/deposits`, { amount: '1500', valueDate: addDays(L0, 9), payment: CASH })).status).toBe(201);
  const sbOther = await officer.post('/savings/accounts', { memberId: otherMemberId, schemeId: sbScheme.body.id, openingDate: L0, openingDeposit: '900', payment: CASH });
  await approve(sbOther.body.approval.approvalId);
  otherSavingsId = sbOther.body.id;

  const rdScheme = await admin.post('/rd/schemes', { code: 'RDC', name: 'RD', terms: RD_TERMS }, false);
  const rd = await officer.post('/rd/accounts', {
    memberId, schemeId: rdScheme.body.id, openingDate: L0, installmentAmount: '1000', installmentCount: 12, initialDeposit: '0', payment: CASH,
  });
  await approve(rd.body.approval.approvalId);
  rdId = rd.body.id;
  expect((await officer.post(`/rd/accounts/${rdId}/collections`, { amount: '1000', lateFee: '0', valueDate: L0, payment: CASH })).status).toBe(201);

  const fdScheme = await admin.post('/fd/schemes', { code: 'FDC', name: 'FD', terms: FD_TERMS }, false);
  const fd = await officer.post('/fd/accounts', {
    memberId, schemeId: fdScheme.body.id, openingDate: L0, principal: '50000', tenureMonths: 12, tenureDays: 0, interestType: 'CUMULATIVE', payoutFrequency: null, payment: CASH,
  });
  await approve(fd.body.approval.approvalId);
  fdId = fd.body.id;

  const product = await admin.post('/loans/products', { code: 'PLC', name: 'Personal loan', nameGu: 'વ્યક્તિગત લોન', category: 'PERSONAL', terms: LOAN_TERMS }, false);
  const app = await loanOfficer.post('/loans/accounts', {
    memberId, productId: product.body.id, applicationDate: ctx.today, requestedAmount: '60000', requestedInstallments: 12, purpose: 'Business',
  });
  expect(app.status).toBe(201);
  loanId = app.body.id;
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
  expect((await loanOfficer.put(`/loans/accounts/${loanId}/agreement`, { agreementDate: addDays(D0, -2), agreementNo: 'AG-C1' })).status).toBe(200);
  const disb = await manager.post(`/loans/accounts/${loanId}/disbursement`, { disbursementDate: D0, payment: CASH });
  await approve(disb.body.approvalId);
  const emi = (await ctx.prisma.loanAccount.findUniqueOrThrow({ where: { id: loanId } })).installment_amount!.toFixed(2);
  expect((await manager.post(`/loans/accounts/${loanId}/repayments`, { amount: emi, valueDate: addMonths(D0, 1), payment: CASH })).status).toBe(201);

  // A field agent collects a savings deposit at the member's door (a receipt in the app).
  const a = await cm.post('/agents', { userId: agentUser.id, branchId: ctx.hoId, cashLimit: '50000', joiningDate: L0 }, false);
  expect((await cm.post(`/agents/${a.body.id}/allocations`, { accountType: 'SAVINGS', accountId: savingsId, fromDate: L0 }, false)).status).toBe(201);
  const clientTxnId = randomUUID();
  const col = await agent.post('/agents/collections', {
    clientTxnId, accountType: 'SAVINGS', accountId: savingsId, amount: '700', lateFee: '0', paymentMode: 'CASH', valueDate: ctx.today,
  }, clientTxnId);
  expect(col.status).toBe(201);
  collectionId = col.body.id;

  const signedIn = await otpSignIn(mine.mobile);
  expect(signedIn.status).toBe(200);
  meToken = signedIn.body;
  me = api(ctx, meToken.accessToken);
  other = api(ctx, (await otpSignIn(theirs.mobile)).body.accessToken);
}, 240_000);

afterAll(async () => {
  await ctx?.close();
});

describe('sign-in and session', () => {
  it('an active member signs in with an OTP; the session follows the customer app limits (90 days by default)', async () => {
    const session = await ctx.prisma.userSession.findUniqueOrThrow({ where: { id: meToken.sessionId } });
    expect(session.client_app).toBe('customer-mobile');
    const days = (session.expires_at.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(89.9);
    expect(days).toBeLessThan(90.1);
    const user = await ctx.prisma.user.findFirstOrThrow({ where: { member_id: memberId } });
    expect(user.user_type).toBe('CUSTOMER');
  });

  it('a phone unused for hours still refreshes (PIN unlock), unlike a staff session; beyond the idle days it does not', async () => {
    // Customer: 3 hours without use is well inside 30 idle days.
    await ctx.prisma.userSession.update({ where: { id: meToken.sessionId }, data: { last_seen_at: new Date(Date.now() - 3 * 3_600_000) } });
    const r1 = await ctx.http.post('/api/v1/auth/refresh').send({ refreshToken: meToken.refreshToken });
    expect(r1.status).toBe(200);
    meToken = { ...meToken, ...r1.body };
    me = api(ctx, meToken.accessToken);

    // Staff (agent app): the security policy's 30 idle minutes apply.
    const staffTokens = await login(ctx, 'officer');
    const staffSession = await ctx.prisma.userSession.findFirstOrThrow({ where: { user: { username: 'officer' } }, orderBy: { created_at: 'desc' } });
    await ctx.prisma.userSession.update({ where: { id: staffSession.id }, data: { last_seen_at: new Date(Date.now() - 3 * 3_600_000) } });
    expect((await ctx.http.post('/api/v1/auth/refresh').send({ refreshToken: staffTokens.refreshToken })).body.code).toBe('SESSION_EXPIRED');

    // A customer phone left unused for longer than the idle days needs a new OTP.
    const third = await newMember();
    const t = (await otpSignIn(third.mobile)).body;
    await ctx.prisma.userSession.update({ where: { id: t.sessionId }, data: { last_seen_at: new Date(Date.now() - 31 * 86_400_000) } });
    expect((await ctx.http.post('/api/v1/auth/refresh').send({ refreshToken: t.refreshToken })).body.code).toBe('SESSION_EXPIRED');
  });

  it('staff password sign-in cannot claim the customer app (and its longer session)', async () => {
    const res = await ctx.http.post('/api/v1/auth/login').send({ username: 'officer', password: 'Str0ng#Passw0rd!', clientApp: 'customer-mobile' });
    expect(res.status).toBe(422);
  });

  it('a mobile typed in Gujarati digits is accepted', async () => {
    const res = await ctx.http.post('/api/v1/auth/otp/request').send({ mobile: '૯૮૭૬૫૪૩૨૧૦', purpose: 'CUSTOMER_LOGIN' });
    expect(res.status).toBe(200);
  });

  it('customers and staff stay on their own side of the API', async () => {
    expect((await me.get(`/savings/accounts/${savingsId}`)).status).toBe(403);
    expect((await me.get('/members')).status).toBe(403);
    expect((await me.get('/service-requests')).status).toBe(403);
    expect((await officer.get('/customers/me')).status).toBe(403);
    expect((await officer.get('/customers/me/accounts')).status).toBe(403);
  });
});

describe('read-only financial views match the staff views of the same accounts', () => {
  it('profile: own data with masked identifiers, nominees, KYC and share holding', async () => {
    const res = await me.get('/customers/me');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: memberId, panMasked: 'XXXXXX234F', selfService: { nominees: true, photo: true } });
    expect(res.body.pan).toBeUndefined();
    expect(res.body.nominees).toHaveLength(1);
    const staffView = await manager.get(`/members/${memberId}`);
    expect(res.body.shareHolding).toEqual(staffView.body.shareHolding);
    expect(res.body.memberNo).toBe(staffView.body.memberNo);
  });

  it('overview: each account balance equals the staff view, totals add up', async () => {
    const res = await me.get('/customers/me/accounts');
    expect(res.status).toBe(200);
    const [sb, rd, fd, ln] = await Promise.all([
      manager.get(`/savings/accounts/${savingsId}`), manager.get(`/rd/accounts/${rdId}`), manager.get(`/fd/accounts/${fdId}`), manager.get(`/loans/accounts/${loanId}`),
    ]);
    expect(res.body.savings.map((a: { id: string }) => a.id)).toEqual([savingsId]);
    expect(res.body.savings[0].balance).toBe(sb.body.balance);
    expect(res.body.rd[0]).toMatchObject({ id: rdId, balance: rd.body.balance, projectedMaturity: rd.body.projectedMaturity, maturityDate: rd.body.maturityDate });
    expect(res.body.fd[0]).toMatchObject({ id: fdId, balance: fd.body.balance, maturityAmount: fd.body.maturityAmount, maturityDate: fd.body.maturityDate });
    expect(res.body.loans[0]).toMatchObject({ id: loanId, principalOutstanding: ln.body.principalOutstanding });
    expect(res.body.totals.savings).toBe(Number(sb.body.balance).toFixed(2));
    const deposits = ['savings', 'rd', 'fd'].reduce((s, k) => s + Math.round(Number(res.body.totals[k]) * 100), 0);
    expect(Math.round(Number(res.body.totals.deposits) * 100)).toBe(deposits);
    expect(res.body.shares).toEqual((await manager.get(`/members/${memberId}`)).body.shareHolding);
  });

  it('savings: details and statement equal the staff statement, with a date range', async () => {
    const detail = await me.get(`/customers/me/savings/${savingsId}`);
    const staffDetail = await manager.get(`/savings/accounts/${savingsId}`);
    // The app formats accruedInterest as money: it must stay a string (or null), not the staff accrual object.
    expect(detail.body).toMatchObject({
      balance: staffDetail.body.balance, interestRate: '4',
      accruedInterest: staffDetail.body.accruedInterest?.amount ?? null, accruedFrom: staffDetail.body.accruedInterest?.fromDate ?? null,
    });
    expect(detail.body.accruedInterest === null || typeof detail.body.accruedInterest === 'string').toBe(true);
    expect(detail.body.pendingApprovals).toBeUndefined();
    expect(detail.body.createdBy).toBeUndefined();

    const all = await me.get(`/customers/me/savings/${savingsId}/statement`);
    const staffTxns = await manager.get(`/savings/accounts/${savingsId}/transactions`);
    expect(all.body.lines.map((l: { id: string; amount: string }) => [l.id, l.amount])).toEqual(staffTxns.body.map((t: { id: string; amount: string }) => [t.id, t.amount]));
    expect(all.body.closing).toBe(Number(staffDetail.body.balance).toFixed(2));
    // The agent's collection today is in the statement.
    expect(all.body.lines.at(-1)).toMatchObject({ amount: '700', balance: all.body.closing });

    const firstDeposit = all.body.lines[1].valueDate;
    const ranged = await me.get(`/customers/me/savings/${savingsId}/statement?from=${firstDeposit}`);
    expect(ranged.body.opening).toBe(all.body.lines[0].balance);
    expect(ranged.body.closing).toBe(all.body.closing);
    expect((await me.get(`/customers/me/savings/${savingsId}/statement?from=2026-05-01&to=2026-04-01`)).status).toBe(422);
  });

  it('RD: schedule and position equal the staff view; transactions match', async () => {
    const mine = await me.get(`/customers/me/rd/${rdId}`);
    const staffView = await manager.get(`/rd/accounts/${rdId}`);
    expect(mine.status).toBe(200);
    expect(mine.body.schedule).toEqual(staffView.body.schedule);
    expect(mine.body.position).toEqual(staffView.body.position);
    expect(mine.body).toMatchObject({ installmentAmount: '1000', paidInstallments: 1, interestRate: '7.5' });
    expect(mine.body.agent).toBeUndefined();
    const txns = await me.get(`/customers/me/rd/${rdId}/transactions`);
    const staffTxns = await manager.get(`/rd/accounts/${rdId}/transactions`);
    expect(txns.body.map((t: { id: string; balanceAfter: string }) => [t.id, t.balanceAfter])).toEqual(staffTxns.body.map((t: { id: string; balanceAfter: string }) => [t.id, t.balanceAfter]));
    expect(txns.body[0].remarks).toBeUndefined();
  });

  it('FD: maturity, payouts and position equal the staff view', async () => {
    const mine = await me.get(`/customers/me/fd/${fdId}`);
    const staffView = await manager.get(`/fd/accounts/${fdId}`);
    expect(mine.body).toMatchObject({
      principal: staffView.body.principal, maturityAmount: staffView.body.maturityAmount, maturityDate: staffView.body.maturityDate,
      totalInterest: staffView.body.totalInterest, interestRate: staffView.body.interestRate,
    });
    expect(mine.body.position).toEqual(staffView.body.position);
    expect(mine.body.payouts).toEqual(staffView.body.payouts.map((x: Record<string, unknown>) => ({ payoutNo: x.payoutNo, payoutDate: x.payoutDate, interest: x.interest, status: x.status })));
    const txns = await me.get(`/customers/me/fd/${fdId}/transactions`);
    expect(txns.body).toHaveLength((await manager.get(`/fd/accounts/${fdId}/transactions`)).body.length);
  });

  it('loan: schedule, position and transactions equal the staff view; guarantors and assessment are not shown', async () => {
    const mine = await me.get(`/customers/me/loans/${loanId}`);
    const staffView = await manager.get(`/loans/accounts/${loanId}`);
    const staffSchedule = await manager.get(`/loans/accounts/${loanId}/schedule`);
    expect(mine.status).toBe(200);
    expect(mine.body).toMatchObject({ loanAmount: staffView.body.loanAmount, principalOutstanding: staffView.body.principalOutstanding, installmentAmount: staffView.body.installmentAmount });
    const { installments: _staffRows, ...staffPosition } = staffView.body.position;
    expect(mine.body.position).toEqual(staffPosition);
    expect(mine.body.schedule.map((r: Record<string, unknown>) => [r.installmentNo, r.dueDate, r.amount, r.principalPaid, r.interestPaid]))
      .toEqual(staffSchedule.body.map((r: Record<string, unknown>) => [r.installmentNo, r.dueDate, r.amount, r.principalPaid, r.interestPaid]));
    expect(mine.body.schedule[0].status).toBe('PAID');
    const txns = await me.get(`/customers/me/loans/${loanId}/transactions`);
    const staffTxns = await manager.get(`/loans/accounts/${loanId}/transactions`);
    expect(txns.body.map((t: Record<string, unknown>) => [t.txnType, t.amount, t.principal, t.interest]))
      .toEqual(staffTxns.body.map((t: Record<string, unknown>) => [t.txnType, t.amount, t.principal, t.interest]));
    // Nothing about other members (the guarantor) or the officer's assessment leaves the API.
    const raw = JSON.stringify(mine.body);
    expect(raw).not.toContain(guarantorName);
    expect(mine.body.guarantors).toBeUndefined();
    expect(mine.body.riskGrade).toBeUndefined();
    expect(mine.body.assessmentRemarks).toBeUndefined();
  });

  it('share capital and agent receipts', async () => {
    const shares = await me.get('/customers/me/shares');
    expect(shares.body.holding.shares).toBe(5);
    expect(shares.body.txns).toHaveLength(1);
    const receipts = await me.get('/customers/me/receipts');
    expect(receipts.body.total).toBe(1);
    expect(receipts.body.data[0]).toMatchObject({ id: collectionId, status: 'POSTED', total: '700.00', accountType: 'SAVINGS' });
    expect(receipts.body.data[0].accountNo).toMatch(/SB/);
  });

  it('PDFs: savings statement, RD passbook, FD receipt, member statement and agent receipt', async () => {
    const pdf = async (url: string) => {
      const res = await me.get(url).buffer(true).parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });
      return res;
    };
    for (const url of [
      `/customers/me/savings/${savingsId}/pdf/statement?lang=gu`, `/customers/me/rd/${rdId}/pdf/passbook`, `/customers/me/fd/${fdId}/pdf/receipt?lang=en%2Bgu`,
      '/customers/me/pdf/statement', `/customers/me/receipts/${collectionId}/pdf`,
    ]) {
      const res = await pdf(url);
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe('application/pdf');
      expect((res.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    }
    // A loan's closure certificate exists only once the loan is closed; other documents are not offered.
    expect((await me.get(`/customers/me/loans/${loanId}/pdf/closure-certificate`)).body.code).toBe('CUSTOMER_DOCUMENT_NOT_AVAILABLE');
    expect((await me.get(`/customers/me/loans/${loanId}/pdf/sanction-letter`)).status).toBe(404);
    expect((await me.get(`/customers/me/savings/${savingsId}/pdf/passbook`)).status).toBe(404);
    expect((await me.get(`/customers/me/fd/${fdId}/pdf/passbook`)).status).toBe(404);
  }, 120_000);

  it('statement PDFs of RD, FD and loan: opening, period lines and closing come from the stored rows', async () => {
    const pdf = ctx.app.get(PdfService);
    const spy = jest.spyOn(pdf, 'render');
    const society = await ctx.prisma.society.findFirstOrThrow();
    const money = (v: { toFixed(n: number): string }) => formatCurrency(v.toFixed(2), { lang: 'en', numerals: society.gujarati_numerals ? 'gujr' : 'latn' });
    const html = async (url: string) => {
      spy.mockClear();
      const res = await me.get(url);
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe('application/pdf');
      expect(spy).toHaveBeenCalledTimes(1);
      return spy.mock.calls[0][0] as string;
    };
    try {
      // Loan from the month after disbursement: the disbursement is before the period, so it is the opening position.
      const [disb, repay] = await ctx.prisma.loanTransaction.findMany({ where: { account_id: loanId }, orderBy: [{ value_date: 'asc' }, { posted_at: 'asc' }] });
      const loan = await html(`/customers/me/loans/${loanId}/pdf/statement?lang=en&from=${addMonths(D0, 1)}&to=${ctx.today}`);
      expect(loan).toContain('Loan Statement');
      expect(loan).toMatch(new RegExp(`Opening principal outstanding</span></b></td><td class="num">${money(disb.principal_after).replace(/[.]/g, '\\.')}<`));
      expect(loan).toMatch(new RegExp(`Closing principal outstanding</span></b></td><td class="num">${money(repay.principal_after).replace(/[.]/g, '\\.')}<`));
      expect(loan).toContain('>Repayment<');
      expect(loan).not.toContain('>Disbursement<');
      // The whole loan by default: the disbursement shows the loan amount, and the opening is zero.
      const whole = await html(`/customers/me/loans/${loanId}/pdf/statement?lang=en`);
      expect(whole).toContain('>Disbursement<');
      expect(whole).toContain(money(disb.principal));

      const rdRow = await ctx.prisma.rdTransaction.findFirstOrThrow({ where: { account_id: rdId } });
      const rd = await html(`/customers/me/rd/${rdId}/pdf/statement?lang=en`);
      expect(rd).toContain('Recurring Deposit Statement');
      expect(rd).toContain('Installment collected');
      expect(rd).toMatch(new RegExp(`Closing balance</span></b></td><td class="num">${money(rdRow.balance_after).replace(/[.]/g, '\\.')}<`));
      // A period before the collection: no lines, both balances zero.
      const empty = await html(`/customers/me/rd/${rdId}/pdf/statement?lang=en&from=${addDays(D0, -40)}&to=${addDays(D0, -35)}`);
      expect(empty).toContain('No transactions in this period.');

      const fd = await html(`/customers/me/fd/${fdId}/pdf/statement?lang=en%2Bgu`);
      expect(fd).toContain('Fixed Deposit Statement');
      expect(fd).toContain('ફિક્સ્ડ ડિપોઝિટ');
      expect(fd).toContain(money(new Decimal(50000)));
    } finally {
      spy.mockRestore();
    }
  }, 120_000);
});

describe("a member never sees another member's data", () => {
  it("another member's accounts, receipts and PDFs answer NOT_FOUND", async () => {
    for (const url of [
      `/customers/me/savings/${savingsId}`, `/customers/me/savings/${savingsId}/statement`, `/customers/me/rd/${rdId}`, `/customers/me/fd/${fdId}`,
      `/customers/me/loans/${loanId}`, `/customers/me/loans/${loanId}/transactions`, `/customers/me/receipts/${collectionId}/pdf`,
      `/customers/me/savings/${savingsId}/pdf/statement`, `/customers/me/rd/${rdId}/pdf/statement`, `/customers/me/loans/${loanId}/pdf/statement`,
    ]) {
      expect((await other.get(url)).status).toBe(404);
    }
    expect((await me.get(`/customers/me/savings/${otherSavingsId}`)).status).toBe(404);
    const list = await other.get('/customers/me/accounts');
    expect(list.body.savings.map((a: { id: string }) => a.id)).toEqual([otherSavingsId]);
    expect(list.body.loans).toEqual([]);
    expect((await other.get('/customers/me/receipts')).body.total).toBe(0);
  });

  it('accounts pending approval are not listed', async () => {
    const scheme = await ctx.prisma.savingsScheme.findFirstOrThrow();
    const pending = await officer.post('/savings/accounts', { memberId, schemeId: scheme.id, openingDate: ctx.today, openingDeposit: '600', payment: CASH });
    expect(pending.status).toBe(201);
    expect((await me.get('/customers/me/accounts')).body.savings).toHaveLength(1);
    expect((await me.get(`/customers/me/savings/${pending.body.id}`)).status).toBe(404);
  });
});

describe('self-service: nominees and photo', () => {
  const nominees = [
    { name: 'Sita Patel', relationship: 'Wife', sharePercent: '60' },
    { name: 'Ravi Patel', relationship: 'Son', birthDate: '2015-02-01', sharePercent: '40', guardianName: 'Sita Patel', guardianRelation: 'Mother' },
  ];

  it('replaces the nominees with the staff rules; history and the activity log keep the old ones', async () => {
    const before = await ctx.prisma.nominee.findMany({ where: { member_id: memberId, deleted_at: null } });
    const res = await me.put('/customers/me/nominees', { nominees });
    expect(res.status).toBe(200);
    expect(res.body.map((n: { name: string; sharePercent: string }) => [n.name, n.sharePercent])).toEqual([['Sita Patel', '60'], ['Ravi Patel', '40']]);
    expect(await ctx.prisma.nominee.count({ where: { id: { in: before.map((n) => n.id) }, deleted_at: { not: null } } })).toBe(before.length);
    const log = await ctx.prisma.auditLog.findFirst({ where: { action: 'customer.nominees', entity_id: memberId } });
    expect(log).not.toBeNull();
    expect((await manager.get(`/members/${memberId}`)).body.nominees).toHaveLength(2);
  });

  it('refuses invalid nominees (shares must total 100, a minor needs a guardian)', async () => {
    expect((await me.put('/customers/me/nominees', { nominees: [{ ...nominees[0], sharePercent: '50' }] })).body.code).toBe('MEMBER_NOMINEE_SHARE_TOTAL');
    const minor = await me.put('/customers/me/nominees', { nominees: [{ name: 'Ravi', relationship: 'Son', birthDate: '2015-02-01', sharePercent: '100' }] });
    expect(minor.body.details).toEqual([expect.objectContaining({ field: 'nominees.0.guardianName' })]);
  });

  it('replaces the photo with an image only; the member can view it', async () => {
    const send = (buf: Buffer, type: string) =>
      ctx.http.post('/api/v1/customers/me/photo').set('Authorization', `Bearer ${meToken.accessToken}`).attach('file', buf, { filename: 'p', contentType: type });
    const res = await send(PNG, 'image/png');
    expect(res.status).toBe(200);
    const member = await ctx.prisma.member.findUniqueOrThrow({ where: { id: memberId } });
    expect(member.photo_file_id).toBe(res.body.photoFileId);
    expect((await me.get(`/files/${res.body.photoFileId}`)).status).toBe(200);
    expect((await other.get(`/files/${res.body.photoFileId}`)).status).toBe(403);
    expect((await send(Buffer.from('%PDF-1.4 test'), 'application/pdf')).status).toBe(415);
    expect(await ctx.prisma.auditLog.count({ where: { action: 'customer.photo', entity_id: memberId } })).toBe(1);
  });

  it('the society can switch self-service off', async () => {
    await setting('customer.app', { sessionIdleDays: 30, sessionMaxDays: 90, nomineeSelfService: false, photoSelfService: false }, '2002-01-01');
    try {
      expect((await me.put('/customers/me/nominees', { nominees })).body).toMatchObject({ code: 'CUSTOMER_SELF_SERVICE_DISABLED', params: { feature: 'nominees' } });
      const photo = await ctx.http.post('/api/v1/customers/me/photo').set('Authorization', `Bearer ${meToken.accessToken}`).attach('file', PNG, { filename: 'p.png', contentType: 'image/png' });
      expect(photo.body.code).toBe('CUSTOMER_SELF_SERVICE_DISABLED');
      expect((await me.get('/customers/me')).body.selfService).toEqual({ nominees: false, photo: false });
    } finally {
      await setting('customer.app', { sessionIdleDays: 30, sessionMaxDays: 90, nomineeSelfService: true, photoSelfService: true }, '2002-01-01');
    }
  });
});

describe('service requests', () => {
  let requestId: string;

  it('a support question gets a number; a retry with the same key returns the same request', async () => {
    const key = randomUUID();
    const body = { requestType: 'SUPPORT', subject: 'Interest certificate', description: 'Please send the interest certificate for last year.' };
    const a = await me.post('/customers/me/service-requests', body, key);
    expect(a.status).toBe(201);
    expect(a.body.requestNo).toMatch(/SR\d{6}$/);
    const b = await me.post('/customers/me/service-requests', body, key);
    expect(b.body.id).toBe(a.body.id);
    requestId = a.body.id;
    expect(await ctx.prisma.serviceRequest.count({ where: { member_id: memberId } })).toBe(1);
  });

  it('account requests name one of the member\'s own accounts', async () => {
    const closure = { requestType: 'ACCOUNT_CLOSURE', accountType: 'SAVINGS', accountId: savingsId, subject: 'Close savings', description: 'Moving to another town.' };
    expect((await me.post('/customers/me/service-requests', { ...closure, accountType: 'LOAN', accountId: loanId })).status).toBe(422);
    expect((await other.post('/customers/me/service-requests', closure)).body.code).toBe('SERVICE_REQUEST_ACCOUNT_INVALID');
    expect((await me.post('/customers/me/service-requests', { ...closure, accountId: undefined })).status).toBe(422);
    const ok = await me.post('/customers/me/service-requests', closure);
    expect(ok.status).toBe(201);
    expect(ok.body.accountNo).toMatch(/SB/);
    expect((await me.post('/customers/me/service-requests', closure)).body.code).toBe('SERVICE_REQUEST_DUPLICATE');
    const copy = await me.post('/customers/me/service-requests', {
      requestType: 'STATEMENT_COPY', accountType: 'LOAN', accountId: loanId, fromDate: D0, toDate: ctx.today, subject: 'Loan statement', description: 'Stamped copy for the bank.',
    });
    expect(copy.status).toBe(201);
    // The member cancels it.
    const cancelled = await me.post(`/customers/me/service-requests/${copy.body.id}/cancel`, { reason: 'Not needed' });
    expect(cancelled.body.status).toBe('CANCELLED');
    expect((await me.post(`/customers/me/service-requests/${copy.body.id}/messages`, { body: 'Hello?' })).body.code).toBe('SERVICE_REQUEST_NOT_OPEN');
  });

  it('staff see the request in their branch, answer it and resolve it; the member reads the answer', async () => {
    const list = await manager.get('/service-requests?status=OPEN');
    expect(list.status).toBe(200);
    expect(list.body.data.map((r: { id: string }) => r.id)).toContain(requestId);
    expect((await manager.get('/service-requests/open-count')).body.open).toBe(2);
    expect((await manager.get(`/service-requests?q=${encodeURIComponent((await ctx.prisma.serviceRequest.findUniqueOrThrow({ where: { id: requestId } })).request_no)}`)).body.total).toBe(1);

    const reply = await manager.post(`/service-requests/${requestId}/messages`, { body: 'We will post it this week.' });
    expect(reply.body.status).toBe('IN_PROGRESS');
    const mine = await me.post(`/customers/me/service-requests/${requestId}/messages`, { body: 'Thank you.' });
    expect(mine.body.messages.map((m: { authorType: string }) => m.authorType)).toEqual(['STAFF', 'CUSTOMER']);
    expect(mine.body.messages[0].authorName).toBe('manager');
    expect(mine.body.member).toBeUndefined();

    expect((await manager.post(`/service-requests/${requestId}/status`, { status: 'RESOLVED' })).status).toBe(422);
    const done = await manager.post(`/service-requests/${requestId}/status`, { status: 'RESOLVED', message: 'Posted on Monday.' });
    expect(done.body).toMatchObject({ status: 'RESOLVED', resolution: 'Posted on Monday.' });
    expect((await me.post(`/customers/me/service-requests/${requestId}/cancel`, {})).body.code).toBe('SERVICE_REQUEST_NOT_OPEN');
    const seen = await me.get(`/customers/me/service-requests/${requestId}`);
    expect(seen.body.messages.at(-1)).toMatchObject({ authorType: 'STAFF', statusTo: 'RESOLVED', body: 'Posted on Monday.' });
    expect((await other.get(`/customers/me/service-requests/${requestId}`)).status).toBe(404);
  });

  it('closed requests and the conversation cannot be changed, even directly in the database', async () => {
    await expect(ctx.prisma.serviceRequest.update({ where: { id: requestId }, data: { status: 'OPEN' } })).rejects.toThrow(/SERVICE_REQUEST_NOT_OPEN/);
    const msg = await ctx.prisma.serviceRequestMessage.findFirstOrThrow({ where: { request_id: requestId } });
    await expect(ctx.prisma.serviceRequestMessage.update({ where: { id: msg.id }, data: { body: 'changed' } })).rejects.toThrow(/IMMUTABLE_RECORD/);
    await expect(ctx.prisma.serviceRequestMessage.delete({ where: { id: msg.id } })).rejects.toThrow(/IMMUTABLE_RECORD/);
  });

  it('staff without the permission, or outside the branch scope, cannot act on requests', async () => {
    const req = await ctx.prisma.serviceRequest.findFirstOrThrow({ where: { status: 'OPEN' } });
    expect((await officer.post(`/service-requests/${req.id}/messages`, { body: 'x' })).status).toBe(403);
    const auditor = await staff(ctx, 'auditor', 'AUDITOR');
    void auditor;
    const aud = api(ctx, (await login(ctx, 'auditor')).accessToken);
    expect((await aud.get(`/service-requests/${req.id}`)).status).toBe(200);
    expect((await aud.post(`/service-requests/${req.id}/status`, { status: 'IN_PROGRESS' })).status).toBe(403);
  });
});

describe('customers never move money', () => {
  it('money endpoints refuse a customer token', async () => {
    expect((await me.post(`/savings/accounts/${savingsId}/deposits`, { amount: '10', valueDate: ctx.today, payment: CASH })).status).toBe(403);
    expect((await me.post(`/savings/accounts/${savingsId}/withdrawals`, { amount: '10', valueDate: ctx.today, payment: CASH })).status).toBe(403);
    expect((await me.post(`/loans/accounts/${loanId}/repayments`, { amount: '10', valueDate: ctx.today, payment: CASH })).status).toBe(403);
    expect((await me.post('/agents/collections', {})).status).toBe(403);
  });
});
