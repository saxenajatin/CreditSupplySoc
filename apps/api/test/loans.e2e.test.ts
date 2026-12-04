/**
 * Phase 9 exit criteria: loans.
 *  - a full lifecycle (application → documents, guarantor → eligibility → assessment → recommendation → 2-level sanction
 *    → agreement → disbursement → repayments with penal, charges and advance → part payment → overdue job →
 *    foreclosure) posts the expected voucher at every step
 *  - the overdue job is idempotent (a second run for the same date posts nothing and records nothing new)
 * plus automatic closure on full repayment, feature flags, maker-checker, idempotency keys, PDFs, member-closure guard,
 * schedule immutability and ledger reconciliation.
 */
import Decimal from 'decimal.js';
import { addDays, addMonths, daysBetween, emi, roundTo, startOfMonth } from '@cssl/financial-engine';
import { createFinancialYear, toDbDate } from '@cssl/database';
import { api, bootstrap, login, memberInput, setRules, staff, TestCtx } from './helpers';

let ctx: TestCtx;
let officer: ReturnType<typeof api>;
let checker: ReturnType<typeof api>;
let manager: ReturnType<typeof api>;
let admin: ReturnType<typeof api>;
let accountant: ReturnType<typeof api>;
let officerToken: string;
let borrowerId: string;
let guarantorId: string;
let productId: string;

/** Monthly reducing-balance EMI at 12%, flat penal 100 per installment after 5 days' grace, advance allowed. */
const TERMS = {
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
const CASH = { paymentMode: 'CASH' };
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');

// Every loan here is disbursed on the 1st of the month eight months ago, so installments 1..8 have fallen due.
let D0: string;
const due = (k: number) => addMonths(D0, k);

const account = (id: string) => ctx.prisma.loanAccount.findUniqueOrThrow({ where: { id } });
const money = (v: { toFixed(n: number): string }) => v.toFixed(2);

async function approve(approvalId: string, by: ReturnType<typeof api> = checker) {
  const res = await by.post(`/approvals/${approvalId}/decision`, { decision: 'APPROVE' });
  expect(res.status).toBe(200);
  return res;
}

async function newMember() {
  const created = await manager.post('/members', memberInput(ctx.hoId, ctx.today));
  expect(created.status).toBe(201);
  await approve(created.body.approval.approvalId);
  await ctx.prisma.member.update({ where: { id: created.body.id }, data: { admission_date: toDbDate('2020-01-01') } });
  return created.body.id as string;
}

async function setting(key: string, value: unknown) {
  await ctx.prisma.systemSetting.create({ data: { key, scope_key: '*', effective_from: toDbDate('2001-01-01'), value: value as object } });
}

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

const txnOf = async (accountId: string, type: string) =>
  ctx.prisma.loanTransaction.findFirstOrThrow({ where: { account_id: accountId, txn_type: type as 'REPAYMENT' }, orderBy: { posted_at: 'desc' } });

async function uploadDoc(token: string) {
  const file = await ctx.http.post('/api/v1/files?purpose=loan-document').set('Authorization', `Bearer ${token}`)
    .attach('file', PNG, { filename: 'id.png', contentType: 'image/png' });
  expect(file.status).toBe(201);
  return file.body.id as string;
}

/** Application → documents → guarantor → assessment → recommendation → sanction (2 levels) → agreement, dated back. */
async function originate(amount: string, installments: number) {
  const app = await officer.post('/loans/accounts', {
    memberId: borrowerId, productId, applicationDate: ctx.today, requestedAmount: amount, requestedInstallments: installments, purpose: 'Business',
  });
  expect(app.status).toBe(201);
  const id = app.body.id as string;
  expect((await officer.post(`/loans/accounts/${id}/guarantors`, { guarantorMemberId: guarantorId }, false)).status).toBe(201);
  const doc = await officer.post(`/loans/accounts/${id}/documents`, { documentType: 'IDENTITY_PROOF', fileId: await uploadDoc(officerToken) }, false);
  expect((await manager.put(`/loans/accounts/${id}/documents/${doc.body.id}/verify`, { status: 'VERIFIED' })).status).toBe(200);
  const assessed = await officer.put(`/loans/accounts/${id}/assessment`, {
    monthlyIncome: '50000', otherMonthlyObligations: '5000', riskGrade: 'LOW', recommendedAmount: amount, recommendedRatePercent: '12',
    recommendedInstallments: installments, remarks: 'Regular income',
  });
  expect(assessed.status).toBe(200);
  const rec = await officer.post(`/loans/accounts/${id}/recommend`, { remarks: 'Recommended' });
  expect(rec.status).toBe(201);
  await approve(rec.body.approvalId, checker);
  await approve(rec.body.approvalId, admin);
  // Sanctioned today; dated back so the loan can be observed eight months into its life.
  await ctx.prisma.loanAccount.update({ where: { id }, data: { sanction_date: toDbDate(addDays(D0, -3)) } });
  expect((await officer.put(`/loans/accounts/${id}/agreement`, { agreementDate: addDays(D0, -2), agreementNo: `AG-${id.slice(0, 4)}` })).status).toBe(200);
  return id;
}

async function disburse(id: string) {
  const req = await manager.post(`/loans/accounts/${id}/disbursement`, { disbursementDate: D0, payment: CASH });
  expect(req.status).toBe(201);
  expect(req.body.status).toBe('PENDING');
  await approve(req.body.approvalId);
}

async function runJob() {
  const res = await accountant.post('/loans/runs', {});
  expect(res.status).toBe(201);
  for (let i = 0; i < 300; i++) {
    const run = await accountant.get(`/loans/runs/${res.body.id}`);
    if (run.body.status === 'COMPLETED' || run.body.status === 'FAILED') return run.body;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('loan run did not finish');
}

async function mismatches() {
  const [b] = await ctx.prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM cssl_vw_loan_balance_mismatches`;
  const [a] = await ctx.prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM cssl_vw_loan_advance_mismatches`;
  return Number(b.n) + Number(a.n);
}

beforeAll(async () => {
  ctx = await bootstrap();
  D0 = addMonths(startOfMonth(ctx.today), -8);
  await setRules(ctx);
  await staff(ctx, 'officer', 'LOAN_OFFICER', ctx.hoId);
  await staff(ctx, 'checker', 'BRANCH_MANAGER', ctx.hoId);
  await staff(ctx, 'manager', 'BRANCH_MANAGER', ctx.hoId);
  await staff(ctx, 'admin', 'SOCIETY_ADMIN');
  await staff(ctx, 'accountant', 'ACCOUNTANT');
  officerToken = (await login(ctx, 'officer')).accessToken;
  officer = api(ctx, officerToken);
  checker = api(ctx, (await login(ctx, 'checker')).accessToken);
  manager = api(ctx, (await login(ctx, 'manager')).accessToken);
  admin = api(ctx, (await login(ctx, 'admin')).accessToken);
  accountant = api(ctx, (await login(ctx, 'accountant')).accessToken);

  // The loans start eight months back: the previous financial year must exist next to the current one.
  const society = await ctx.prisma.society.findFirstOrThrow();
  const year = Number(D0.slice(0, 4));
  const fyStart = Number(D0.slice(5, 7)) >= 4 ? `${year}-04-01` : `${year - 1}-04-01`;
  if (!(await ctx.prisma.financialYear.findFirst({ where: { start_date: toDbDate(fyStart) } }))) {
    await createFinancialYear(ctx.prisma, { societyId: society.id, startDate: fyStart, fyStartMonth: 4 });
  }
  // Sanction needs two approval levels; buckets wide enough that the test loan stays OVERDUE whatever today is.
  const policies = await ctx.prisma.systemSetting.findFirstOrThrow({ where: { key: 'approval.policies' } });
  await setting('approval.policies', { ...(policies.value as object), LOAN_SANCTION: { enabled: true, tiers: [{ minAmount: '0', levels: 2 }] } });
  await setting('loan.classification', {
    buckets: [
      { code: 'STANDARD', label: 'Standard', minDpd: 0, npa: false },
      { code: 'OVERDUE', label: 'Overdue', minDpd: 1, npa: false },
      { code: 'NPA', label: 'Non-performing', minDpd: 181, npa: true },
    ],
  });
  borrowerId = await newMember();
  guarantorId = await newMember();
  const product = await admin.post('/loans/products', { code: 'PL1', name: 'Personal loan', nameGu: 'વ્યક્તિગત લોન', category: 'PERSONAL', terms: TERMS }, false);
  expect(product.status).toBe(201);
  productId = product.body.id;
});
afterAll(async () => ctx?.close());

describe('products and feature flags', () => {
  it('validates terms', async () => {
    const res = await admin.post('/loans/products', {
      code: 'BAD', name: 'Bad', category: 'PERSONAL',
      terms: { ...TERMS, minInstallments: 10, maxInstallments: 5, allocationOrder: ['INTEREST', 'INTEREST'], holidayRule: 'SKIP' },
    }, false);
    expect(res.status).toBe(422);
    const fields = (res.body.details as { field: string }[]).map((d) => d.field);
    expect(fields).toEqual(expect.arrayContaining(['terms.maxInstallments', 'terms.allocationOrder', 'terms.holidayRule']));
    const secured = await admin.post('/loans/products', { code: 'SEC', name: 'Secured', category: 'SECURED', terms: TERMS }, false);
    expect(secured.body.details).toEqual(expect.arrayContaining([expect.objectContaining({ field: 'terms.maxLoanToValuePercent' })]));
  });

  it('gold loans stay disabled until the society enables them', async () => {
    const gold = await admin.post('/loans/products', { code: 'GL1', name: 'Gold loan', category: 'GOLD', terms: { ...TERMS, maxLoanToValuePercent: '75' } }, false);
    expect(gold.status).toBe(201);
    const features = await officer.get('/loans/features');
    expect(features.body).toEqual({ goldLoansEnabled: false, collateralLoansEnabled: false });
    const res = await officer.post('/loans/accounts', {
      memberId: borrowerId, productId: gold.body.id, applicationDate: ctx.today, requestedAmount: '10000', requestedInstallments: 6, purpose: 'Gold',
    });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('LOAN_PRODUCT_DISABLED');
  });

  it('every loan event has an accounting mapping', async () => {
    const res = await admin.get('/accounting/mappings');
    expect(res.body.missing).toEqual([]);
  });
});

describe('full lifecycle (exit criterion)', () => {
  let id: string;

  it('application: terms, guarantor and documents with maker-checker', async () => {
    const tooBig = await officer.post('/loans/accounts', {
      memberId: borrowerId, productId, applicationDate: ctx.today, requestedAmount: '900000', requestedInstallments: 12, purpose: 'x',
    });
    expect(tooBig.body.code).toBe('LOAN_TERMS_VIOLATION');
    const app = await officer.post('/loans/accounts', {
      memberId: borrowerId, productId, applicationDate: ctx.today, requestedAmount: '100000', requestedInstallments: 12, purpose: 'Shop renovation',
    });
    expect(app.status).toBe(201);
    expect(app.body.applicationNo).toMatch(/^LA\//);
    id = app.body.id;

    const self = await officer.post(`/loans/accounts/${id}/guarantors`, { guarantorMemberId: borrowerId }, false);
    expect(self.body).toMatchObject({ code: 'LOAN_GUARANTOR_INVALID', params: { reason: 'BORROWER' } });
    expect((await officer.post(`/loans/accounts/${id}/guarantors`, { guarantorMemberId: guarantorId }, false)).status).toBe(201);
    const security = await officer.post(`/loans/accounts/${id}/securities`, { securityType: 'PROPERTY', description: 'House', value: '500000', valuationDate: ctx.today }, false);
    expect(security.body.code).toBe('LOAN_SECURITY_NOT_ALLOWED');

    const doc = await officer.post(`/loans/accounts/${id}/documents`, { documentType: 'IDENTITY_PROOF', fileId: await uploadDoc(officerToken) }, false);
    expect(doc.status).toBe(201);
    const own = await officer.put(`/loans/accounts/${id}/documents/${doc.body.id}/verify`, { status: 'VERIFIED' });
    expect(own.body.code).toBe('MAKER_CANNOT_CHECK');
    expect((await manager.put(`/loans/accounts/${id}/documents/${doc.body.id}/verify`, { status: 'VERIFIED' })).status).toBe(200);
  });

  it('eligibility, assessment and recommendation', async () => {
    const early = await officer.post(`/loans/accounts/${id}/recommend`, {});
    expect(early.body.code).toBe('LOAN_ASSESSMENT_REQUIRED');
    const before = await officer.get(`/loans/accounts/${id}`);
    expect(before.body.eligibility.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'REPAYMENT_CAPACITY', passed: false, params: { reason: 'NOT_ASSESSED' } }),
      expect.objectContaining({ code: 'GUARANTORS', passed: true }),
      expect.objectContaining({ code: 'DOCUMENTS', passed: true }),
    ]));
    const rate = await officer.put(`/loans/accounts/${id}/assessment`, {
      monthlyIncome: '50000', otherMonthlyObligations: '5000', riskGrade: 'LOW', recommendedAmount: '100000', recommendedRatePercent: '15',
      recommendedInstallments: 12, remarks: 'x',
    });
    expect(rate.body).toMatchObject({ code: 'LOAN_TERMS_VIOLATION', params: { field: 'ratePercent' } });
    const assessed = await officer.put(`/loans/accounts/${id}/assessment`, {
      monthlyIncome: '50000', otherMonthlyObligations: '5000', riskGrade: 'LOW', recommendedAmount: '100000', recommendedRatePercent: '12',
      recommendedInstallments: 12, remarks: 'Regular income',
    });
    expect(assessed.status).toBe(200);
    const after = await officer.get(`/loans/accounts/${id}`);
    expect(after.body.eligibility.eligible).toBe(true);
    // EMI 8884.88 + obligations 5000 against income 50000.
    expect(after.body.eligibility.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'REPAYMENT_CAPACITY', passed: true, params: expect.objectContaining({ ratioPercent: '27.77' }) }),
    ]));
  });

  it('sanction needs two approval levels', async () => {
    const rec = await officer.post(`/loans/accounts/${id}/recommend`, { remarks: 'Good record' });
    expect(rec.status).toBe(201);
    expect(rec.body.status).toBe('PENDING');
    expect((await account(id)).status).toBe('RECOMMENDED');
    await approve(rec.body.approvalId, checker);
    expect((await account(id)).status).toBe('RECOMMENDED');
    const again = await checker.post(`/approvals/${rec.body.approvalId}/decision`, { decision: 'APPROVE' });
    expect(again.body.code).toBe('APPROVAL_ALREADY_DECIDED_BY_USER');
    await approve(rec.body.approvalId, admin);
    const a = await account(id);
    expect(a.status).toBe('SANCTIONED');
    expect(a.sanction_date?.toISOString().slice(0, 10)).toBe(ctx.today);
    const pdf = await officer.get(`/loans/accounts/${id}/pdf/sanction-letter?lang=en%2Bgu`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
  });

  it('disbursement: agreement first, maker-checker, schedule and voucher', async () => {
    await ctx.prisma.loanAccount.update({ where: { id }, data: { sanction_date: toDbDate(addDays(D0, -3)) } });
    const noAgreement = await manager.post(`/loans/accounts/${id}/disbursement`, { disbursementDate: D0, payment: CASH });
    expect(noAgreement.body.code).toBe('LOAN_AGREEMENT_REQUIRED');
    expect((await officer.put(`/loans/accounts/${id}/agreement`, { agreementDate: addDays(D0, -2), agreementNo: 'AG-1' })).status).toBe(200);

    const req = await manager.post(`/loans/accounts/${id}/disbursement`, { disbursementDate: D0, payment: CASH });
    expect(req.status).toBe(201);
    const own = await manager.post(`/approvals/${req.body.approvalId}/decision`, { decision: 'APPROVE' });
    expect(own.body.code).toBe('MAKER_CANNOT_CHECK');
    await approve(req.body.approvalId);

    const a = await account(id);
    expect(a).toMatchObject({ status: 'ACTIVE', schedule_revision: 1 });
    expect(a.account_no).toMatch(/^HO\/LN\//);
    expect(money(a.installment_amount!)).toBe('8884.88');
    expect(money(a.scheduled_interest!)).toBe('6618.53');
    expect(money(a.processing_fee)).toBe('1000.00');
    expect(money(a.fee_tax)).toBe('180.00');
    expect(money(a.net_disbursed!)).toBe('98820.00');
    const rows = await ctx.prisma.loanInstallment.findMany({ where: { account_id: id }, orderBy: { installment_no: 'asc' } });
    expect(rows).toHaveLength(12);
    expect(rows.slice(0, 3).map((r) => [r.due_date.toISOString().slice(0, 10), money(r.interest), money(r.principal)])).toEqual([
      [due(1), '1000.00', '7884.88'], [due(2), '921.15', '7963.73'], [due(3), '841.51', '8043.37'],
    ]);
    const disb = await txnOf(id, 'DISBURSEMENT');
    expect(await voucherLines({ source_type: 'LOAN_TXN', source_id: disb.id })).toEqual({
      '1001': { dr: '0.00', cr: '98820.00' }, '1201': { dr: '100000.00', cr: '0.00' }, '2202': { dr: '0.00', cr: '180.00' }, '4105': { dr: '0.00', cr: '1000.00' },
    });
  });

  it('repayment on the due date: interest then principal', async () => {
    const res = await officer.post(`/loans/accounts/${id}/repayments`, { amount: '8884.88', valueDate: due(1), payment: CASH });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ interest: '1000.00', principal: '7884.88', penal: '0.00', advance: '0.00' });
    expect(await voucherLines({ source_type: 'LOAN_TXN', source_id: res.body.id })).toEqual({
      '1001': { dr: '8884.88', cr: '0.00' }, '1201': { dr: '0.00', cr: '7884.88' }, '4201': { dr: '0.00', cr: '1000.00' },
    });
    const backdated = await officer.post(`/loans/accounts/${id}/repayments`, { amount: '100', valueDate: addDays(due(1), -1), payment: CASH });
    expect(backdated.body).toMatchObject({ code: 'LOAN_VALUE_DATE_INVALID', params: { reason: 'BEFORE_LAST_TXN' } });
  });

  it('late repayment: penal first (after the grace period)', async () => {
    const res = await officer.post(`/loans/accounts/${id}/repayments`, { amount: '8984.88', valueDate: addDays(due(2), 10), payment: CASH });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ penal: '100.00', interest: '921.15', principal: '7963.73' });
    expect(await voucherLines({ source_type: 'LOAN_TXN', source_id: res.body.id })).toEqual({
      '1001': { dr: '8984.88', cr: '0.00' }, '1201': { dr: '0.00', cr: '7963.73' }, '4201': { dr: '0.00', cr: '921.15' }, '4202': { dr: '0.00', cr: '100.00' },
    });
  });

  it('charges, then a repayment with advance applied on the next due date', async () => {
    const early = await officer.post(`/loans/accounts/${id}/charges`, { chargeType: 'CHEQUE_BOUNCE', amount: '500', chargeDate: addDays(due(2), 10) });
    expect(early.body).toMatchObject({ code: 'LOAN_VALUE_DATE_INVALID', params: { reason: 'NOT_AFTER_LAST_PAYMENT' } });
    const charge = await officer.post(`/loans/accounts/${id}/charges`, { chargeType: 'CHEQUE_BOUNCE', amount: '500', chargeDate: addDays(due(2), 12) });
    expect(charge.status).toBe(201);

    // 500 charge + installment 3 + 1000 held in advance.
    const res = await officer.post(`/loans/accounts/${id}/repayments`, { amount: '10384.88', valueDate: due(3), payment: CASH });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ charges: '500.00', interest: '841.51', principal: '8043.37', advance: '1000.00' });
    expect(await voucherLines({ source_type: 'LOAN_TXN', source_id: res.body.id })).toEqual({
      '1001': { dr: '10384.88', cr: '0.00' }, '1201': { dr: '0.00', cr: '8043.37' }, '2105': { dr: '0.00', cr: '1000.00' },
      '4106': { dr: '0.00', cr: '500.00' }, '4201': { dr: '0.00', cr: '841.51' },
    });
    // The advance was applied to installment 4 on its due date (interest 761.08 first, then principal).
    const row4 = await ctx.prisma.loanInstallment.findFirstOrThrow({ where: { account_id: id, revision: 1, installment_no: 4 } });
    expect(await voucherLines({ source_type: 'LOAN_INSTALLMENT', source_id: row4.id, source_purpose: 'ADVANCE' })).toEqual({
      '1201': { dr: '0.00', cr: '238.92' }, '2105': { dr: '1000.00', cr: '0.00' }, '4201': { dr: '0.00', cr: '761.08' },
    });
    const adj = await txnOf(id, 'ADVANCE_ADJUSTMENT');
    expect(adj.value_date.toISOString().slice(0, 10)).toBe(due(4));
    expect(money((await account(id)).advance_balance)).toBe('0.00');
  });

  it('part payment (reduce EMI): dues first, then the schedule is recomputed as revision 2', async () => {
    const exceeds = await officer.post(`/loans/accounts/${id}/repayments`, { amount: '999999', valueDate: addDays(due(5), 2), payment: CASH });
    expect(exceeds.body.code).toBe('LOAN_PAYMENT_EXCEEDS_OUTSTANDING');
    const short = await officer.post(`/loans/accounts/${id}/part-payments`, { amount: '5000', valueDate: addDays(due(5), 2), mode: 'REDUCE_EMI', payment: CASH });
    // Dues: penal 100 (installment 4 past grace) + 7884.88 (rest of installment 4) + 8884.88 (installment 5).
    expect(short.body).toMatchObject({ code: 'LOAN_PART_PAYMENT_NOT_ALLOWED', params: { reason: 'DUES_PENDING', dues: '16869.76' } });

    const res = await officer.post(`/loans/accounts/${id}/part-payments`, { amount: '36869.76', valueDate: addDays(due(5), 2), mode: 'REDUCE_EMI', payment: CASH });
    expect(res.status).toBe(201);
    const newEmi = roundTo(emi('39779.18', '12', 7, 12), { mode: 'HALF_UP', unit: '0.01' }).toFixed(2);
    expect(res.body).toMatchObject({
      penal: '100.00', interest: '679.84', principal: '16089.92', prepaidPrincipal: '20000.00', revision: 2, remainingInstallments: 7,
      outstandingAfter: '39779.18', newInstallmentAmount: newEmi,
    });
    expect(await voucherLines({ source_type: 'LOAN_TXN', source_id: res.body.id })).toEqual({
      '1001': { dr: '36869.76', cr: '0.00' }, '1201': { dr: '0.00', cr: '36089.92' }, '4201': { dr: '0.00', cr: '679.84' }, '4202': { dr: '0.00', cr: '100.00' },
    });
    const a = await account(id);
    expect(a).toMatchObject({ schedule_revision: 2 });
    expect(money(a.principal_outstanding)).toBe('39779.18');
    expect(money(a.installment_amount!)).toBe(newEmi);
    const rev2 = await ctx.prisma.loanInstallment.findMany({ where: { account_id: id, revision: 2 }, orderBy: { installment_no: 'asc' } });
    expect(rev2).toHaveLength(12);
    expect(rev2.slice(0, 5).every((r) => r.settled_date !== null)).toBe(true);
    expect(money(rev2[5].opening)).toBe('39779.18');
    expect(money(rev2[5].amount)).toBe(newEmi);
    // Revision 1 is kept as history and can never be rewritten.
    await expect(ctx.prisma.$executeRaw`UPDATE cssl_loan_installments SET principal = 1 WHERE account_id = ${id}::uuid AND revision = 1`).rejects.toThrow(/IMMUTABLE/);
  });

  it('overdue job: DPD, classification and snapshot; a second run changes nothing (exit criterion)', async () => {
    const dpd = daysBetween(due(6), ctx.today);
    const run1 = await runJob();
    expect(run1.status).toBe('COMPLETED');
    expect(run1.accountsFailed).toBe(0);
    const a = await account(id);
    expect(a).toMatchObject({ dpd, asset_class: 'OVERDUE' });
    const snap = await ctx.prisma.loanOverdueSnapshot.findMany({ where: { account_id: id } });
    expect(snap).toHaveLength(1);
    expect(snap[0]).toMatchObject({ dpd, asset_class: 'OVERDUE' });

    const counts = async () => ({
      vouchers: await ctx.prisma.loanTransaction.count({ where: { account_id: id } }),
      ledger: await ctx.prisma.ledgerEntry.count(),
      classes: await ctx.prisma.loanClassificationChange.count({ where: { account_id: id } }),
      snapshots: await ctx.prisma.loanOverdueSnapshot.count({ where: { account_id: id } }),
    });
    const before = await counts();
    const run2 = await runJob();
    expect(run2).toMatchObject({ status: 'COMPLETED', adjustmentsPosted: 0, classificationChanges: 0, accountsFailed: 0 });
    expect(await counts()).toEqual(before);
    const again = await account(id);
    expect([again.dpd, again.asset_class, money(again.overdue_principal), money(again.penal_due)]).toEqual([a.dpd, a.asset_class, money(a.overdue_principal), money(a.penal_due)]);

    const report = await accountant.get('/loans/reports/overdue');
    expect(report.status).toBe(200);
    expect(report.body.rows).toEqual(expect.arrayContaining([expect.objectContaining({ accountId: id, dpd, assetClass: 'OVERDUE' })]));
  });

  it('foreclosure (maker-checker): the quote is posted and the loan closes', async () => {
    const quote = await officer.get(`/loans/accounts/${id}/foreclosure-quote`);
    expect(quote.status).toBe(200);
    expect(quote.body).toMatchObject({ outstandingPrincipal: '39779.18', foreclosureCharge: '795.58', taxOnCharge: '143.20', advanceAdjusted: '0.00' });
    const q = quote.body;
    const total = new Decimal(q.outstandingPrincipal).plus(q.dueInterest).plus(q.accruedInterest).plus(q.penalDue).plus(q.chargesDue)
      .plus(q.foreclosureCharge).plus(q.taxOnCharge);
    expect(q.totalPayable).toBe(total.toFixed(2));

    const req = await manager.post(`/loans/accounts/${id}/foreclosure`, { foreclosureDate: ctx.today, reason: 'Member request', payment: CASH });
    expect(req.status).toBe(201);
    expect(req.body.status).toBe('PENDING');
    await approve(req.body.approvalId);

    const a = await account(id);
    expect(a).toMatchObject({ status: 'CLOSED', closure_type: 'FORECLOSED' });
    expect(money(a.principal_outstanding)).toBe('0.00');
    const txn = await txnOf(id, 'FORECLOSURE');
    const interest = new Decimal(q.dueInterest).plus(q.accruedInterest).toFixed(2);
    const expected: Record<string, { dr: string; cr: string }> = {
      '1001': { dr: q.totalPayable, cr: '0.00' }, '1201': { dr: '0.00', cr: '39779.18' }, '2202': { dr: '0.00', cr: '143.20' },
      '4107': { dr: '0.00', cr: '795.58' }, '4201': { dr: '0.00', cr: interest },
    };
    if (q.penalDue !== '0.00') expected['4202'] = { dr: '0.00', cr: q.penalDue };
    expect(await voucherLines({ source_type: 'LOAN_TXN', source_id: txn.id })).toEqual(expected);
    const g = await ctx.prisma.loanGuarantor.findFirstOrThrow({ where: { account_id: id } });
    expect(g.status).toBe('RELEASED');
    expect((await officer.get(`/loans/accounts/${id}/pdf/closure-certificate?lang=gu`)).status).toBe(200);
    expect(await mismatches()).toBe(0);
  });
});

describe('automatic closure and guards', () => {
  let id: string;

  it('a repayment covering the whole loan is held in advance and closes the loan when applied', async () => {
    id = await originate('10000', 2);
    await disburse(id);
    // 10000 @ 12% over 2 months: 5075.12 + 5075.13.
    const over = await officer.post(`/loans/accounts/${id}/repayments`, { amount: '10150.26', valueDate: due(1), payment: CASH });
    expect(over.body).toMatchObject({ code: 'LOAN_PAYMENT_EXCEEDS_OUTSTANDING', params: { max: '10150.25' } });

    const key = 'loan-repay-once';
    const first = await officer.post(`/loans/accounts/${id}/repayments`, { amount: '10150.25', valueDate: due(1), payment: CASH }, key);
    expect(first.status).toBe(201);
    const replay = await officer.post(`/loans/accounts/${id}/repayments`, { amount: '10150.25', valueDate: due(1), payment: CASH }, key);
    expect(replay.body.id).toBe(first.body.id);
    expect(await ctx.prisma.loanTransaction.count({ where: { account_id: id, txn_type: 'REPAYMENT' } })).toBe(1);

    expect(first.body).toMatchObject({ interest: '100.00', principal: '4975.12', advance: '5075.13', closed: true });
    expect(await voucherLines({ source_type: 'LOAN_TXN', source_id: first.body.id })).toEqual({
      '1001': { dr: '10150.25', cr: '0.00' }, '1201': { dr: '0.00', cr: '4975.12' }, '2105': { dr: '0.00', cr: '5075.13' }, '4201': { dr: '0.00', cr: '100.00' },
    });
    const row2 = await ctx.prisma.loanInstallment.findFirstOrThrow({ where: { account_id: id, installment_no: 2 } });
    expect(await voucherLines({ source_type: 'LOAN_INSTALLMENT', source_id: row2.id })).toEqual({
      '1201': { dr: '0.00', cr: '5024.88' }, '2105': { dr: '5075.13', cr: '0.00' }, '4201': { dr: '0.00', cr: '50.25' },
    });
    const a = await account(id);
    expect(a).toMatchObject({ status: 'CLOSED', closure_type: 'REPAID' });
    expect(a.closed_date?.toISOString().slice(0, 10)).toBe(due(2));
    expect((await officer.get(`/loans/accounts/${id}/pdf/closure-certificate`)).status).toBe(200);
    expect(await mismatches()).toBe(0);
  });

  it('a guarantor with an open guarantee cannot close membership', async () => {
    const open = await originate('20000', 6);
    const res = await manager.post(`/members/${guarantorId}/status-change`, { action: 'CLOSE', effectiveDate: ctx.today, reason: 'Leaving', refund: CASH });
    expect(res.body).toMatchObject({ code: 'MEMBER_HAS_BALANCES', params: expect.objectContaining({ loanGuarantees: 1 }) });
    const cancelled = await officer.post(`/loans/accounts/${open}/cancel`, { reason: 'Not needed' });
    expect(cancelled.body.status).toBe('CANCELLED');
  });

  it('registers list guarantors and branch staff only', async () => {
    const reg = await accountant.get(`/loans/reports/guarantors?memberId=${guarantorId}&status=RELEASED`);
    expect(reg.status).toBe(200);
    expect(reg.body.length).toBeGreaterThanOrEqual(2);
    const sec = await accountant.get('/loans/reports/securities');
    expect(sec.body).toMatchObject({ rows: [], totalValue: '0.00' });
  });
});
