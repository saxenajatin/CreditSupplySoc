/**
 * Counter (branch) collections: staff take a member's payment at the branch for one or more RD, savings and loan
 * accounts and hand over one receipt. No agent is involved.
 *  - every line posts through the account's own service: cash to the branch cash account (1001), bank modes to the bank,
 *    never to agent clearing (1301); balanced vouchers
 *  - all lines post together with the receipt, or nothing posts
 *  - a replayed Idempotency-Key returns the first receipt and posts nothing
 *  - each line needs the account's own permission; accounts must belong to the member
 *  - receipt list / detail / PDF (A5 and thermal), public QR verification, append-only rows, member app receipts
 */
import { createHash, randomUUID } from 'node:crypto';
import { addDays, addMonths, startOfMonth } from '@cssl/financial-engine';
import { createFinancialYear, toDbDate } from '@cssl/database';
import { api, bootstrap, login, memberInput, setRules, staff, TestCtx } from './helpers';

type Api = ReturnType<typeof api>;
let ctx: TestCtx;
let admin: Api;
let manager: Api;
let checker: Api;
let officer: Api; // DEPOSIT_OFFICER: rd.collect + savings.deposit, no loans.repay
let agent: Api; // FIELD_AGENT: no counter permissions
let me: Api; // the member in the customer app
let other: Api; // another member in the customer app
let memberId: string;
let otherMemberId: string;
let memberMobile: string;
let otherMobile: string;
let savingsId: string;
let otherSavingsId: string;
let rdId: string;
let loanId: string;
let bankId: string;
let emi: string;
let D0: string;
let receipt: { id: string; receiptNo: string; verifyToken: string };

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

async function newMember() {
  const input = memberInput(ctx.hoId, ctx.today);
  const created = await manager.post('/members', input);
  expect(created.status).toBe(201);
  await approve(created.body.approval.approvalId);
  await ctx.prisma.member.update({ where: { id: created.body.id }, data: { admission_date: toDbDate('2020-01-01') } });
  return { id: created.body.id as string, mobile: input.mobile as string };
}

async function otpSignIn(mobile: string) {
  const req = await ctx.http.post('/api/v1/auth/otp/request').send({ mobile, purpose: 'CUSTOMER_LOGIN' });
  expect(req.status).toBe(200);
  const challenge = await ctx.prisma.otpChallenge.findFirstOrThrow({ where: { mobile }, orderBy: { created_at: 'desc' } });
  await ctx.prisma.otpChallenge.update({ where: { id: challenge.id }, data: { code_hash: sha256(`${mobile}:123456`) } });
  const res = await ctx.http.post('/api/v1/auth/otp/verify').send({ mobile, purpose: 'CUSTOMER_LOGIN', code: '123456', deviceId: 'phone-1', deviceName: 'Test phone' });
  expect(res.status).toBe(200);
  return res.body.accessToken as string;
}

/** Ledger effect of one voucher: GL code → net debit (credit negative). */
async function voucherNet(voucherId: string) {
  const rows = await ctx.prisma.$queryRaw<{ code: string; net: string }[]>`
    SELECT a.code, SUM(le.debit - le.credit)::text AS net
      FROM cssl_ledger_entries le JOIN cssl_chart_of_accounts a ON a.id = le.account_id
     WHERE le.voucher_id = ${voucherId}::uuid GROUP BY a.code ORDER BY a.code`;
  return Object.fromEntries(rows.map((r) => [r.code, r.net]));
}

const counts = async () => ({
  receipts: await ctx.prisma.counterReceipt.count(),
  savings: await ctx.prisma.savingsTransaction.count({ where: { account_id: savingsId } }),
  rd: await ctx.prisma.rdTransaction.count({ where: { account_id: rdId } }),
  loan: await ctx.prisma.loanTransaction.count({ where: { account_id: loanId } }),
});

const body = (lines: Record<string, unknown>[], extra: Record<string, unknown> = {}) => ({ memberId, valueDate: ctx.today, payment: CASH, lines, ...extra });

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
  await staff(ctx, 'agent', 'FIELD_AGENT', ctx.hoId);
  admin = api(ctx, (await login(ctx, 'admin')).accessToken);
  manager = api(ctx, (await login(ctx, 'manager')).accessToken);
  checker = api(ctx, (await login(ctx, 'checker')).accessToken);
  officer = api(ctx, (await login(ctx, 'officer')).accessToken);
  agent = api(ctx, (await login(ctx, 'agent')).accessToken);
  const loanOfficerToken = (await login(ctx, 'loanofficer')).accessToken;
  const loanOfficer = api(ctx, loanOfficerToken);

  // The loan starts two months back: that financial year must exist.
  const society = await ctx.prisma.society.findFirstOrThrow();
  const year = Number(D0.slice(0, 4));
  const fyStart = Number(D0.slice(5, 7)) >= 4 ? `${year}-04-01` : `${year - 1}-04-01`;
  if (!(await ctx.prisma.financialYear.findFirst({ where: { start_date: toDbDate(fyStart) } }))) {
    await createFinancialYear(ctx.prisma, { societyId: society.id, startDate: fyStart, fyStartMonth: 4 });
  }

  const mine = await newMember();
  memberId = mine.id;
  memberMobile = mine.mobile;
  const theirs = await newMember();
  otherMemberId = theirs.id;
  otherMobile = theirs.mobile;

  const sbScheme = await admin.post('/savings/schemes', { code: 'SBK', name: 'Savings', nameGu: 'બચત', terms: SB_TERMS }, false);
  const sb = await officer.post('/savings/accounts', { memberId, schemeId: sbScheme.body.id, openingDate: L0, openingDeposit: '1000', payment: CASH });
  await approve(sb.body.approval.approvalId);
  savingsId = sb.body.id;
  const sbOther = await officer.post('/savings/accounts', { memberId: otherMemberId, schemeId: sbScheme.body.id, openingDate: L0, openingDeposit: '900', payment: CASH });
  await approve(sbOther.body.approval.approvalId);
  otherSavingsId = sbOther.body.id;

  // An RD with no agent: the counter is how the member pays it.
  const rdScheme = await admin.post('/rd/schemes', { code: 'RDK', name: 'RD', terms: RD_TERMS }, false);
  const rd = await officer.post('/rd/accounts', {
    memberId, schemeId: rdScheme.body.id, openingDate: L0, installmentAmount: '1000', installmentCount: 12, initialDeposit: '0', payment: CASH,
  });
  expect(rd.status).toBe(201);
  await approve(rd.body.approval.approvalId);
  rdId = rd.body.id;

  const product = await admin.post('/loans/products', { code: 'PLK', name: 'Personal loan', category: 'PERSONAL', terms: LOAN_TERMS }, false);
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
  expect((await loanOfficer.put(`/loans/accounts/${loanId}/agreement`, { agreementDate: addDays(D0, -2), agreementNo: 'AG-K1' })).status).toBe(200);
  const disb = await manager.post(`/loans/accounts/${loanId}/disbursement`, { disbursementDate: D0, payment: CASH });
  await approve(disb.body.approvalId);
  emi = (await ctx.prisma.loanAccount.findUniqueOrThrow({ where: { id: loanId } })).installment_amount!.toFixed(2);

  const group = await ctx.prisma.accountGroup.findUniqueOrThrow({ where: { code: 'AS_BANK' } });
  const gl = await ctx.prisma.ledgerAccount.create({ data: { code: '1101', name: 'Bank of Test', group_id: group.id, nature: 'ASSET' } });
  bankId = (await ctx.prisma.bankAccount.create({ data: { branch_id: ctx.hoId, gl_account_id: gl.id, bank_name: 'Bank of Test', account_no: '1234567890' } })).id;

  me = api(ctx, await otpSignIn(memberMobile));
  other = api(ctx, await otpSignIn(otherMobile));
}, 240_000);

afterAll(async () => ctx?.close());

describe('accounts to collect', () => {
  it("lists the member's savings, RD and loan with what is due, and what the user may collect", async () => {
    const res = await manager.get(`/counter/members/${memberId}/accounts`);
    expect(res.status).toBe(200);
    expect(res.body.member).toMatchObject({ id: memberId });
    const byType = Object.fromEntries(res.body.accounts.map((a: { accountType: string }) => [a.accountType, a]));
    expect(Object.keys(byType).sort()).toEqual(['LOAN', 'RD', 'SAVINGS']);
    expect(byType.SAVINGS).toMatchObject({ accountId: savingsId, due: null, canCollect: true });
    expect(byType.RD).toMatchObject({ accountId: rdId, installmentAmount: '1000.00', canCollect: true });
    expect(Number(byType.RD.due.dueAmount)).toBeGreaterThanOrEqual(1000);
    expect(byType.LOAN).toMatchObject({ accountId: loanId, installmentAmount: emi, canCollect: true });
    expect(byType.LOAN.due.dueCount).toBeGreaterThanOrEqual(1);

    const asOfficer = await officer.get(`/counter/members/${memberId}/accounts`);
    const loan = asOfficer.body.accounts.find((a: { accountType: string }) => a.accountType === 'LOAN');
    expect(loan.canCollect).toBe(false);
    expect((await agent.get(`/counter/members/${memberId}/accounts`)).status).toBe(403);
  });
});

describe('collection', () => {
  it('posts every line through its account and issues one receipt; cash goes to branch cash, not agent clearing', async () => {
    const before = await counts();
    const key = randomUUID();
    const res = await manager.post('/counter/collections', body([
      { accountType: 'RD', accountId: rdId, amount: '1000', lateFee: '15' },
      { accountType: 'SAVINGS', accountId: savingsId, amount: '2500' },
      { accountType: 'LOAN', accountId: loanId, amount: emi },
    ], { remarks: 'Paid at counter' }), key);
    expect(res.status).toBe(201);
    expect(res.body.receiptNo).toMatch(/\/R\d{7}$/);
    expect(res.body.lineCount).toBe(3);
    expect(res.body.lines.map((l: { lineNo: number }) => l.lineNo)).toEqual([1, 2, 3]);
    const total = (1000 + 15 + 2500 + Number(emi)).toFixed(2);
    expect(res.body.totalAmount).toBe(total);
    receipt = { id: res.body.id, receiptNo: res.body.receiptNo, verifyToken: res.body.verifyToken };

    const after = await counts();
    expect(after).toEqual({ receipts: before.receipts + 1, savings: before.savings + 1, rd: before.rd + 1, loan: before.loan + 1 });

    // Each line's voucher takes the cash in the branch cash account and never touches agent clearing.
    let cashIn = 0;
    for (const l of res.body.lines) {
      const net = await voucherNet(l.voucherId);
      expect(Object.values(net).reduce((s, v) => s + Number(v), 0)).toBeCloseTo(0, 2);
      expect(net['1301']).toBeUndefined();
      cashIn += Number(net['1001']);
    }
    expect(cashIn.toFixed(2)).toBe(total);
    // The receipt number is the payment reference on the account transactions.
    const sbTxn = await ctx.prisma.savingsTransaction.findUniqueOrThrow({ where: { id: res.body.lines[1].sourceTxnId } });
    expect(sbTxn).toMatchObject({ payment_mode: 'CASH', payment_ref: receipt.receiptNo, txn_type: 'DEPOSIT' });
    expect(sbTxn.amount.toFixed(2)).toBe('2500.00');

    // Replay with the same key: the same receipt, nothing posted again.
    const replay = await manager.post('/counter/collections', body([
      { accountType: 'RD', accountId: rdId, amount: '1000', lateFee: '15' },
      { accountType: 'SAVINGS', accountId: savingsId, amount: '2500' },
      { accountType: 'LOAN', accountId: loanId, amount: emi },
    ], { remarks: 'Paid at counter' }), key);
    expect(replay.status).toBe(201);
    expect(replay.body.id).toBe(receipt.id);
    expect(await counts()).toEqual(after);
  });

  it('a bank receipt posts to the bank account and keeps the bank reference', async () => {
    const res = await manager.post('/counter/collections', body([{ accountType: 'SAVINGS', accountId: savingsId, amount: '400' }], {
      payment: { paymentMode: 'BANK_TRANSFER', bankAccountId: bankId, paymentRef: 'NEFT-778899' },
    }));
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ paymentMode: 'BANK_TRANSFER', paymentRef: 'NEFT-778899', bankAccountId: bankId, totalAmount: '400.00' });
    const net = await voucherNet(res.body.lines[0].voucherId);
    expect(net['1101']).toBe('400.00');
    expect(net['1001']).toBeUndefined();
    const noBank = await manager.post('/counter/collections', body([{ accountType: 'SAVINGS', accountId: savingsId, amount: '400' }], {
      payment: { paymentMode: 'UPI', paymentRef: 'UPI-1' },
    }));
    expect(noBank.status).toBe(422);
    expect(noBank.body.details).toEqual(expect.arrayContaining([expect.objectContaining({ field: 'payment.bankAccountId', code: 'validation:bankAccountRequired' })]));
  });

  it('validates the lines', async () => {
    const empty = await manager.post('/counter/collections', body([]));
    expect(empty.status).toBe(422);
    expect(empty.body.details).toEqual(expect.arrayContaining([expect.objectContaining({ field: 'lines', code: 'validation:counterNoLines' })]));

    const dup = await manager.post('/counter/collections', body([
      { accountType: 'SAVINGS', accountId: savingsId, amount: '100' }, { accountType: 'SAVINGS', accountId: savingsId, amount: '200' },
    ]));
    expect(dup.body.details).toEqual(expect.arrayContaining([expect.objectContaining({ field: 'lines', code: 'validation:counterDuplicateAccount' })]));

    const lateFee = await manager.post('/counter/collections', body([{ accountType: 'SAVINGS', accountId: savingsId, amount: '100', lateFee: '5' }]));
    expect(lateFee.body.details).toEqual(expect.arrayContaining([expect.objectContaining({ field: 'lines.0.lateFee', code: 'validation:lateFeeRdOnly' })]));

    const notMine = await manager.post('/counter/collections', body([
      { accountType: 'SAVINGS', accountId: savingsId, amount: '100' }, { accountType: 'SAVINGS', accountId: otherSavingsId, amount: '100' },
    ]));
    expect(notMine.status).toBe(422);
    expect(notMine.body.details).toEqual([expect.objectContaining({ field: 'lines.1.accountId', code: 'validation:counterAccountNotMember' })]);

    const future = await manager.post('/counter/collections', body([{ accountType: 'SAVINGS', accountId: savingsId, amount: '100' }], { valueDate: addDays(ctx.today, 1) }));
    expect(future.status).toBe(422);
  });

  it('posts all lines or none: a refused line rolls back the whole receipt', async () => {
    const before = await counts();
    const res = await manager.post('/counter/collections', body([
      { accountType: 'SAVINGS', accountId: savingsId, amount: '300' },
      { accountType: 'LOAN', accountId: loanId, amount: '9999999' },
    ]));
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('LOAN_PAYMENT_EXCEEDS_OUTSTANDING');
    expect(await counts()).toEqual(before);
  });

  it("needs each account's own permission", async () => {
    const withLoan = await officer.post('/counter/collections', body([
      { accountType: 'SAVINGS', accountId: savingsId, amount: '100' }, { accountType: 'LOAN', accountId: loanId, amount: '100' },
    ]));
    expect(withLoan.status).toBe(403);
    expect(withLoan.body).toMatchObject({ code: 'FORBIDDEN', params: { permission: 'loans.repay' } });

    const deposits = await officer.post('/counter/collections', body([
      { accountType: 'SAVINGS', accountId: savingsId, amount: '100' }, { accountType: 'RD', accountId: rdId, amount: '1000' },
    ]));
    expect(deposits.status).toBe(201);
    expect((await agent.post('/counter/collections', body([{ accountType: 'SAVINGS', accountId: savingsId, amount: '100' }]))).status).toBe(403);
  });
});

describe('receipts', () => {
  it('list, detail and PDF (A5 and thermal roll)', async () => {
    const list = await manager.get(`/counter/receipts?memberId=${memberId}`);
    expect(list.status).toBe(200);
    expect(list.body.total).toBe(3);
    expect(list.body.data.map((r: { id: string }) => r.id)).toContain(receipt.id);
    const byNo = await manager.get(`/counter/receipts?q=${encodeURIComponent(receipt.receiptNo)}`);
    expect(byNo.body.data.map((r: { id: string }) => r.id)).toEqual([receipt.id]);

    const one = await officer.get(`/counter/receipts/${receipt.id}`);
    expect(one.status).toBe(200);
    expect(one.body).toMatchObject({ receiptNo: receipt.receiptNo, member: { id: memberId }, createdByName: expect.any(String) });
    expect(one.body.lines[0]).toMatchObject({ accountType: 'RD', total: '1015.00', voucherNo: expect.any(String), account: { accountNo: expect.stringMatching(/RD/) } });

    for (const paper of ['a5', '58mm', '80mm']) {
      const pdf = await manager.get(`/counter/receipts/${receipt.id}/pdf?lang=en%2Bgu&paper=${paper}`);
      expect(pdf.status).toBe(200);
      expect(pdf.headers['content-type']).toContain('application/pdf');
    }
    // Staff screens only: a customer token is refused.
    expect((await me.get(`/counter/receipts/${receipt.id}`)).status).toBe(403);
  });

  it('the QR code verifies the receipt publicly with masked facts', async () => {
    const res = await ctx.http.get(`/api/v1/public/receipts/${receipt.verifyToken}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ valid: true, kind: 'COUNTER', receiptNo: receipt.receiptNo });
    expect(res.body.lines).toHaveLength(3);
    expect(res.body.lines[0].accountNo).toMatch(/^••••/);
    expect((await ctx.http.get('/api/v1/public/receipts/AAAAAAAAAAAAAAAAAAAAAAAA')).body).toEqual({ valid: false });
  });

  it('receipts and their lines are append-only', async () => {
    await expect(ctx.prisma.counterReceipt.update({ where: { id: receipt.id }, data: { remarks: 'changed' } })).rejects.toThrow(/IMMUTABLE/);
    await expect(ctx.prisma.counterReceiptLine.deleteMany({ where: { receipt_id: receipt.id } })).rejects.toThrow(/IMMUTABLE/);
  });

  it('every voucher still balances and the mappings are complete', async () => {
    const [u] = await ctx.prisma.$queryRaw<{ n: bigint }[]>`
      SELECT count(*) AS n FROM (SELECT voucher_id FROM cssl_ledger_entries GROUP BY voucher_id HAVING SUM(debit) <> SUM(credit)) x`;
    expect(Number(u.n)).toBe(0);
    expect((await admin.get('/accounting/mappings')).body.missing).toEqual([]);
  });
});

describe('member app', () => {
  it('shows counter receipts next to agent receipts and shares the PDF only with the member', async () => {
    const res = await me.get('/customers/me/receipts');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(3);
    const r = res.body.data.find((x: { id: string }) => x.id === receipt.id);
    expect(r).toMatchObject({ kind: 'COUNTER', receiptNo: receipt.receiptNo, status: 'POSTED', agent: null, accountType: null });
    expect(r.lines).toHaveLength(3);
    expect(r.lines[1]).toMatchObject({ accountType: 'SAVINGS', total: '2500.00', accountNo: expect.stringMatching(/SB/) });

    const pdf = await me.get(`/customers/me/receipts/${receipt.id}/pdf?lang=gu`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');
    expect((await other.get(`/customers/me/receipts/${receipt.id}/pdf`)).status).toBe(404);
    expect((await other.get('/customers/me/receipts')).body.total).toBe(0);
  });
});
