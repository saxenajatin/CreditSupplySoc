/**
 * Phase 10 exit criteria: agents, collections, settlement and commission.
 *  - agent collections post to agent clearing (sub-ledger per agent)
 *  - end-of-day settlement clears it with zero residue, or records the shortage / excess
 *  - a duplicate client transaction id never posts twice (retries, other idempotency keys, concurrent requests)
 * plus masters and allocation (with RD screen sync), cash limit, digital collections behind a feature flag with
 * maker-checker verification, commission compute / approve / pay with shortage recovery, receipts with public QR
 * verification, permissions, append-only collection rows and ledger reconciliation.
 */
import { randomUUID } from 'node:crypto';
import { addDays, addMonths, startOfMonth } from '@cssl/financial-engine';
import { toDbDate } from '@cssl/database';
import { api, bootstrap, login, memberInput, setRules, staff, TestCtx } from './helpers';

let ctx: TestCtx;
let admin: ReturnType<typeof api>;
let manager: ReturnType<typeof api>;
let checker: ReturnType<typeof api>;
let accountant: ReturnType<typeof api>;
let cm: ReturnType<typeof api>;
let officer: ReturnType<typeof api>;
let agent1: ReturnType<typeof api>;
let agent2: ReturnType<typeof api>;
let agent1UserId: string;
let agent2UserId: string;
let memberId: string;
let rdId: string;
let savingsId: string;
let bankId: string;
let planId: string;
let areaId: string;
let a1: string; // agent ids
let a2: string;
let L0: string; // first day of last month: every collection here is dated in last month
let firstReceipt: { id: string; token: string };

const CASH = { paymentMode: 'CASH' };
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
const SB_TERMS = {
  interestRate: '4', interestMethod: 'DAILY_PRODUCT', dayCountBasis: 'ACT_365F', minBalanceFromDay: 10, postingFrequency: 'MONTHLY',
  minInterestPosting: '0', roundingMode: 'HALF_UP', roundingUnit: '0.01', minOpeningBalance: '500', minBalance: '100', maxBalance: null,
  maxDepositPerTxn: '200000', maxWithdrawalPerTxn: null, maxWithdrawalsPerMonth: null, withdrawalApprovalAbove: '5000', interestOnClosure: true,
};

async function approve(approvalId: string, decision: 'APPROVE' | 'REJECT' = 'APPROVE') {
  const res = await checker.post(`/approvals/${approvalId}/decision`, { decision, remarks: decision === 'REJECT' ? 'Cash not counted' : undefined });
  expect(res.status).toBe(200);
  return res;
}

let settingYear = 2001;
async function setFeatures(digitalCollectionsEnabled: boolean) {
  await ctx.prisma.systemSetting.create({
    data: { key: 'agent.features', scope_key: '*', effective_from: toDbDate(`${settingYear++}-01-01`), value: { digitalCollectionsEnabled } },
  });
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

async function subLedger(type: string, id: string) {
  const [r] = await ctx.prisma.$queryRaw<{ bal: string | null }[]>`
    SELECT SUM(debit - credit)::text AS bal FROM cssl_ledger_entries WHERE sub_ledger_type = ${type} AND sub_ledger_id = ${id}::uuid`;
  return r.bal ?? '0';
}

async function mismatches() {
  const [c] = await ctx.prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM cssl_vw_agent_clearing_mismatches`;
  const [m] = await ctx.prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM cssl_vw_agent_commission_mismatches`;
  return Number(c.n) + Number(m.n);
}

const collect = (who: ReturnType<typeof api>, body: Record<string, unknown>, key?: string) =>
  who.post('/agents/collections', { clientTxnId: randomUUID(), paymentMode: 'CASH', ...body }, key);

beforeAll(async () => {
  ctx = await bootstrap();
  L0 = addMonths(startOfMonth(ctx.today), -1);
  await setRules(ctx);
  await staff(ctx, 'admin', 'SOCIETY_ADMIN');
  await staff(ctx, 'manager', 'BRANCH_MANAGER', ctx.hoId);
  await staff(ctx, 'checker', 'BRANCH_MANAGER', ctx.hoId);
  await staff(ctx, 'accountant', 'ACCOUNTANT');
  await staff(ctx, 'cm', 'COLLECTION_MANAGER', ctx.hoId);
  await staff(ctx, 'officer', 'DEPOSIT_OFFICER', ctx.hoId);
  agent1UserId = (await staff(ctx, 'agent1', 'FIELD_AGENT', ctx.hoId)).id;
  agent2UserId = (await staff(ctx, 'agent2', 'FIELD_AGENT', ctx.hoId)).id;
  admin = api(ctx, (await login(ctx, 'admin')).accessToken);
  manager = api(ctx, (await login(ctx, 'manager')).accessToken);
  checker = api(ctx, (await login(ctx, 'checker')).accessToken);
  accountant = api(ctx, (await login(ctx, 'accountant')).accessToken);
  cm = api(ctx, (await login(ctx, 'cm')).accessToken);
  officer = api(ctx, (await login(ctx, 'officer')).accessToken);
  agent1 = api(ctx, (await login(ctx, 'agent1')).accessToken);
  agent2 = api(ctx, (await login(ctx, 'agent2')).accessToken);

  const created = await manager.post('/members', memberInput(ctx.hoId, ctx.today));
  await approve(created.body.approval.approvalId);
  memberId = created.body.id;
  await ctx.prisma.member.update({ where: { id: memberId }, data: { admission_date: toDbDate('2020-01-01') } });

  // An RD already assigned to agent1 in the RD screens (before agent1 has an agent record), and a savings account.
  const rdScheme = await admin.post('/rd/schemes', { code: 'RDA', name: 'RD Agent', terms: RD_TERMS }, false);
  const rd = await officer.post('/rd/accounts', {
    memberId, schemeId: rdScheme.body.id, openingDate: L0, installmentAmount: '1000', installmentCount: 12, agentUserId: agent1UserId,
    initialDeposit: '0', payment: CASH,
  });
  expect(rd.status).toBe(201);
  await approve(rd.body.approval.approvalId);
  rdId = rd.body.id;
  const sbScheme = await admin.post('/savings/schemes', { code: 'SBA', name: 'Savings Agent', terms: SB_TERMS }, false);
  const sb = await officer.post('/savings/accounts', { memberId, schemeId: sbScheme.body.id, openingDate: L0, openingDeposit: '1000', payment: CASH });
  expect(sb.status).toBe(201);
  await approve(sb.body.approval.approvalId);
  savingsId = sb.body.id;

  const group = await ctx.prisma.accountGroup.findUniqueOrThrow({ where: { code: 'AS_BANK' } });
  const gl = await ctx.prisma.ledgerAccount.create({ data: { code: '1101', name: 'Bank of Test', group_id: group.id, nature: 'ASSET' } });
  bankId = (await ctx.prisma.bankAccount.create({ data: { branch_id: ctx.hoId, gl_account_id: gl.id, bank_name: 'Bank of Test', account_no: '1234567890' } })).id;
}, 180_000);

afterAll(async () => {
  await ctx?.close();
});

describe('masters and allocation', () => {
  it('every agent event has an accounting mapping', async () => {
    const res = await admin.get('/accounting/mappings');
    expect(res.body.missing).toEqual([]);
  });

  it('areas and commission plans validate their input', async () => {
    const area = await cm.post('/agents/areas', { branchId: ctx.hoId, code: 'north', name: 'North ward', nameGu: 'ઉત્તર વોર્ડ' }, false);
    expect(area.status).toBe(201);
    expect(area.body.code).toBe('NORTH');
    areaId = area.body.id;
    const dup = await cm.post('/agents/areas', { branchId: ctx.hoId, code: 'NORTH', name: 'Again' }, false);
    expect(dup.body.code).toBe('AGENT_AREA_CODE_EXISTS');

    const badSlabs = await accountant.post('/agents/plans', {
      code: 'SLAB', name: 'Slab', roundingMode: 'HALF_UP', roundingUnit: '0.01',
      rule: { type: 'SLAB', mode: 'INCREMENTAL', slabs: [{ upTo: '5000', ratePercent: '1' }, { upTo: '4000', ratePercent: '2' }, { ratePercent: '3' }] },
    }, false);
    expect(badSlabs.status).toBe(422);
    expect(badSlabs.body.details).toEqual(expect.arrayContaining([expect.objectContaining({ field: 'rule.slabs.1.upTo', code: 'validation:slabsAscending' })]));
    const over = await accountant.post('/agents/plans', { code: 'OVER', name: 'Over', roundingMode: 'HALF_UP', roundingUnit: '0.01', rule: { type: 'PERCENT_OF_COLLECTION', ratePercent: '101' } }, false);
    expect(over.status).toBe(422);

    const plan = await accountant.post('/agents/plans', {
      code: 'STD', name: 'Standard 2%', roundingMode: 'HALF_UP', roundingUnit: '0.01', rule: { type: 'PERCENT_OF_COLLECTION', ratePercent: '2' },
    }, false);
    expect(plan.status).toBe(201);
    planId = plan.body.id;
  });

  it('creates agents only for field agent users, and takes over their RD assignments', async () => {
    const eligible = await cm.get(`/agents/eligible-users?branchId=${ctx.hoId}`);
    expect(eligible.body.map((u: { username: string }) => u.username).sort()).toEqual(['agent1', 'agent2']);
    const officerId = (await ctx.prisma.user.findUniqueOrThrow({ where: { username: 'officer' } })).id;
    const notAgent = await cm.post('/agents', { userId: officerId, branchId: ctx.hoId, joiningDate: L0 }, false);
    expect(notAgent.body.code).toBe('AGENT_USER_INVALID');

    const created = await cm.post('/agents', { userId: agent1UserId, branchId: ctx.hoId, areaId, commissionPlanId: planId, cashLimit: '5000', joiningDate: L0 }, false);
    expect(created.status).toBe(201);
    expect(created.body.agentCode).toBe('HO/AG/0001');
    expect(created.body.importedAllocations).toBe(1);
    a1 = created.body.id;
    const again = await cm.post('/agents', { userId: agent1UserId, branchId: ctx.hoId, joiningDate: L0 }, false);
    expect(again.body.code).toBe('AGENT_USER_INVALID');
    a2 = (await cm.post('/agents', { userId: agent2UserId, branchId: ctx.hoId, joiningDate: L0 }, false)).body.id;

    const rdAlloc = await ctx.prisma.agentAllocation.findFirstOrThrow({ where: { account_id: rdId, active_slot: 1 } });
    expect(rdAlloc.agent_id).toBe(a1);
  });

  it('allocates accounts, one current agent per account', async () => {
    const search = await cm.get(`/agents/${a1}/allocatable?accountType=SAVINGS`);
    expect(search.body.find((r: { id: string }) => r.id === savingsId)).toMatchObject({ currentAgent: null });
    const res = await cm.post(`/agents/${a1}/allocations`, { accountType: 'SAVINGS', accountId: savingsId, fromDate: L0 }, false);
    expect(res.status).toBe(201);
    const again = await cm.post(`/agents/${a1}/allocations`, { accountType: 'SAVINGS', accountId: savingsId }, false);
    expect(again.body).toMatchObject({ code: 'AGENT_ALLOCATION_INVALID', params: { reason: 'ALREADY_ALLOCATED' } });
    const list = await cm.get(`/agents/${a1}/allocations`);
    expect(list.body).toHaveLength(2);
    expect(list.body.map((r: { account: { accountNo: string } }) => r.account.accountNo).every(Boolean)).toBe(true);
  });

  it('targets and attendance', async () => {
    const t = await cm.put(`/agents/${a1}/targets`, { month: L0.slice(0, 7), collectionTarget: '5000', accountTarget: 2 });
    expect(t.status).toBe(200);
    expect((await cm.put(`/agents/${a1}/targets`, { month: L0.slice(0, 7), collectionTarget: '6000', accountTarget: 2 })).status).toBe(200);
    expect(await ctx.prisma.agentTarget.count({ where: { agent_id: a1 } })).toBe(1);
    const future = await cm.post(`/agents/${a1}/attendance`, { date: addDays(ctx.today, 1), status: 'PRESENT' }, false);
    expect(future.status).toBe(422);
    expect((await cm.post(`/agents/${a1}/attendance`, { date: L0, status: 'LEAVE' }, false)).status).toBe(201);
    expect((await agent1.post('/agents/me/check-out', {}, false)).status).toBe(422);
    const checkIn = await agent1.post('/agents/me/check-in', {}, false);
    expect(checkIn.status).toBe(201);
    expect(checkIn.body.status).toBe('PRESENT');
    expect((await agent1.post('/agents/me/check-out', {}, false)).status).toBe(201);
    const register = await cm.get('/agents/attendance');
    expect(register.body.rows.find((r: { agentId: string }) => r.agentId === a1).attendance.status).toBe('PRESENT');
    const month = await cm.get(`/agents/${a1}/attendance?month=${L0.slice(0, 7)}`);
    expect(month.body.summary.LEAVE).toBe(1);
  });
});

describe('collections', () => {
  it('a cash collection posts to agent clearing with a receipt', async () => {
    const res = await collect(agent1, { accountType: 'RD', accountId: rdId, amount: '1000', valueDate: addDays(L0, 2) });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ status: 'POSTED', duplicate: false, agentId: a1, paymentMode: 'CASH' });
    expect(res.body.receiptNo).toMatch(/AR\d{7}$/);
    firstReceipt = { id: res.body.id, token: res.body.verifyToken };
    const lines = await voucherLines({ source_type: 'RD_TXN', source_id: res.body.sourceTxnId });
    expect(lines['1301']).toEqual({ dr: '1000.00', cr: '0.00' });
    expect(await subLedger('AGENT_CLR', a1)).toBe('1000.00');
    const txn = await ctx.prisma.rdTransaction.findUniqueOrThrow({ where: { id: res.body.sourceTxnId } });
    expect(txn.payment_ref).toBe(res.body.receiptNo);
    expect(await mismatches()).toBe(0);
  });

  it('a duplicate client transaction id never posts twice', async () => {
    const clientTxnId = randomUUID();
    const body = { clientTxnId, accountType: 'SAVINGS', accountId: savingsId, amount: '500', valueDate: addDays(L0, 3) };
    const before = await ctx.prisma.savingsTransaction.count({ where: { account_id: savingsId } });
    // Concurrent submissions with different idempotency keys.
    const results = await Promise.all([collect(agent1, body), collect(agent1, body), collect(agent1, body)]);
    for (const r of results) expect(r.status).toBe(201);
    expect(new Set(results.map((r) => r.body.id)).size).toBe(1);
    expect(results.filter((r) => r.body.duplicate === false)).toHaveLength(1);
    // A later retry with a new key, and a replay with the same key.
    const retry = await collect(agent1, body);
    expect(retry.body).toMatchObject({ id: results[0].body.id, duplicate: true });
    const key = randomUUID();
    const first = await collect(agent1, { ...body }, key);
    const replay = await collect(agent1, { ...body }, key);
    expect(replay.body.id).toBe(first.body.id);
    expect(await ctx.prisma.savingsTransaction.count({ where: { account_id: savingsId } })).toBe(before + 1);
    expect(await ctx.prisma.agentCollection.count({ where: { client_txn_id: clientTxnId } })).toBe(1);
    // The same id with different facts is refused.
    const reused = await collect(agent1, { ...body, amount: '600' });
    expect(reused.status).toBe(409);
    expect(reused.body).toMatchObject({ code: 'IDEMPOTENCY_KEY_MISMATCH', params: { reason: 'CLIENT_TXN_ID_REUSED' } });
    expect(await subLedger('AGENT_CLR', a1)).toBe('1500.00');
  });

  it('enforces allocation, cash limit, agent identity and the late fee rule', async () => {
    const limit = await collect(agent1, { accountType: 'SAVINGS', accountId: savingsId, amount: '4000', valueDate: addDays(L0, 3) });
    expect(limit.body).toMatchObject({ code: 'AGENT_CASH_LIMIT_EXCEEDED', params: { limit: '5000.00', held: '1500.00' } });
    const notMine = await collect(agent2, { accountType: 'RD', accountId: rdId, amount: '1000', valueDate: addDays(L0, 3) });
    expect(notMine.body.code).toBe('AGENT_ACCOUNT_NOT_ALLOCATED');
    const beforeAllocation = await collect(agent1, { accountType: 'SAVINGS', accountId: savingsId, amount: '100', valueDate: addDays(L0, -1) });
    expect(beforeAllocation.body.code).toBe('AGENT_ACCOUNT_NOT_ALLOCATED');
    const other = await collect(agent1, { agentId: a2, accountType: 'RD', accountId: rdId, amount: '1000' });
    expect(other.status).toBe(403);
    const lateFee = await collect(agent1, { accountType: 'SAVINGS', accountId: savingsId, amount: '100', lateFee: '10' });
    expect(lateFee.body.details).toEqual(expect.arrayContaining([expect.objectContaining({ field: 'lateFee', code: 'validation:lateFeeRdOnly' })]));
    const staffNoAgent = await collect(cm, { accountType: 'RD', accountId: rdId, amount: '1000' });
    expect(staffNoAgent.body.details).toEqual(expect.arrayContaining([expect.objectContaining({ field: 'agentId' })]));
  });

  it('digital collections are off by default, then verified by someone else before posting', async () => {
    const off = await collect(agent1, { accountType: 'SAVINGS', accountId: savingsId, amount: '300', paymentMode: 'UPI', paymentRef: 'UPI001', valueDate: addDays(L0, 4) });
    expect(off.body.code).toBe('AGENT_DIGITAL_DISABLED');
    await setFeatures(true);
    const noRef = await collect(agent1, { accountType: 'SAVINGS', accountId: savingsId, amount: '300', paymentMode: 'UPI' });
    expect(noRef.status).toBe(422);

    const upi = await collect(agent1, { accountType: 'SAVINGS', accountId: savingsId, amount: '300', paymentMode: 'UPI', paymentRef: 'UPI001', valueDate: addDays(L0, 4) });
    expect(upi.body).toMatchObject({ status: 'PENDING_VERIFICATION', receiptNo: null, voucherId: null });
    expect((await agent1.post(`/agents/collections/${upi.body.id}/verify`, { decision: 'VERIFY', bankAccountId: bankId })).status).toBe(403);
    const noBank = await accountant.post(`/agents/collections/${upi.body.id}/verify`, { decision: 'VERIFY' });
    expect(noBank.status).toBe(422);
    const verified = await accountant.post(`/agents/collections/${upi.body.id}/verify`, { decision: 'VERIFY', bankAccountId: bankId });
    expect(verified.status).toBe(201);
    expect(verified.body).toMatchObject({ status: 'POSTED', bankAccountId: bankId });
    expect(verified.body.receiptNo).toBeTruthy();
    const lines = await voucherLines({ source_type: 'SAVINGS_TXN', source_id: verified.body.sourceTxnId });
    expect(lines['1101']).toEqual({ dr: '300.00', cr: '0.00' });
    expect(lines['1301']).toBeUndefined();
    const twice = await accountant.post(`/agents/collections/${upi.body.id}/verify`, { decision: 'VERIFY', bankAccountId: bankId });
    expect(twice.body.code).toBe('AGENT_COLLECTION_NOT_PENDING');

    // Recorded by the collection manager for agent1: the recorder cannot verify it.
    const onBehalf = await collect(cm, { agentId: a1, accountType: 'SAVINGS', accountId: savingsId, amount: '250', paymentMode: 'BANK_TRANSFER', paymentRef: 'NEFT9', valueDate: addDays(L0, 4) });
    expect(onBehalf.body.status).toBe('PENDING_VERIFICATION');
    const self = await cm.post(`/agents/collections/${onBehalf.body.id}/verify`, { decision: 'VERIFY', bankAccountId: bankId });
    expect(self.body.code).toBe('MAKER_CANNOT_CHECK');
    const noReason = await accountant.post(`/agents/collections/${onBehalf.body.id}/verify`, { decision: 'REJECT' });
    expect(noReason.status).toBe(422);
    const rejected = await accountant.post(`/agents/collections/${onBehalf.body.id}/verify`, { decision: 'REJECT', reason: 'Not in bank statement' });
    expect(rejected.body).toMatchObject({ status: 'REJECTED', rejectionReason: 'Not in bank statement' });
    // Digital money never touches agent clearing.
    expect(await subLedger('AGENT_CLR', a1)).toBe('1500.00');
    await setFeatures(false);
    expect(await mismatches()).toBe(0);
  });

  it('collection rows are append-only and their money facts never change', async () => {
    await expect(ctx.prisma.agentCollection.update({ where: { id: firstReceipt.id }, data: { amount: '1' } })).rejects.toThrow(/CSSL_IMMUTABLE_RECORD/);
    await expect(ctx.prisma.agentCollection.update({ where: { id: firstReceipt.id }, data: { receipt_no: 'X' } })).rejects.toThrow(/CSSL_IMMUTABLE_RECORD/);
    await expect(ctx.prisma.agentCollection.delete({ where: { id: firstReceipt.id } })).rejects.toThrow();
  });
});

describe('settlement', () => {
  it('an exact settlement clears agent clearing with zero residue', async () => {
    const preview = await cm.get(`/agents/${a1}/settlement-preview`);
    expect(preview.body).toMatchObject({ expected: '1500.00', count: 2 });
    const req = await cm.post(`/agents/${a1}/settlements`, { receivedAmount: '1500' });
    expect(req.status).toBe(201);
    expect(req.body.approval.status).toBe('PENDING');
    const second = await cm.post(`/agents/${a1}/settlements`, { receivedAmount: '1500' });
    expect(second.body.code).toBe('AGENT_SETTLEMENT_PENDING');
    // Cash in a pending settlement is still held by the agent (and still in agent clearing).
    expect(await subLedger('AGENT_CLR', a1)).toBe('1500.00');
    await approve(req.body.approval.approvalId);
    const s = await ctx.prisma.agentSettlement.findUniqueOrThrow({ where: { id: req.body.id } });
    expect(s).toMatchObject({ status: 'SETTLED', pending_slot: null });
    expect(await voucherLines({ source_type: 'AGENT_SETTLEMENT', source_id: s.id })).toEqual({ '1001': { dr: '1500.00', cr: '0.00' }, '1301': { dr: '0.00', cr: '1500.00' } });
    expect(await subLedger('AGENT_CLR', a1)).toBe('0.00');
    expect((await cm.get(`/agents/${a1}`)).body.cashHeld).toBe('0.00');
    const nothing = await cm.post(`/agents/${a1}/settlements`, { receivedAmount: '0' });
    expect(nothing.body.code).toBe('AGENT_NOTHING_TO_SETTLE');
    expect(await mismatches()).toBe(0);
  });

  it('a short settlement records the shortage against the agent', async () => {
    expect((await collect(agent1, { accountType: 'RD', accountId: rdId, amount: '1000', valueDate: addDays(L0, 5) })).status).toBe(201);
    const req = await cm.post(`/agents/${a1}/settlements`, { receivedAmount: '900', remarks: 'Short by 100' });
    await approve(req.body.approval.approvalId);
    const lines = await voucherLines({ source_type: 'AGENT_SETTLEMENT', source_id: req.body.id });
    expect(lines).toEqual({ '1001': { dr: '900.00', cr: '0.00' }, '1301': { dr: '0.00', cr: '1000.00' }, '1302': { dr: '100.00', cr: '0.00' } });
    expect(await subLedger('AGENT_CLR', a1)).toBe('0.00');
    expect(await subLedger('AGENT_SHT', a1)).toBe('100.00');
    expect((await cm.get(`/agents/${a1}`)).body.shortageOutstanding).toBe('100.00');
  });

  it('an excess settlement records the excess payable to the agent', async () => {
    expect((await collect(agent1, { accountType: 'SAVINGS', accountId: savingsId, amount: '200', valueDate: addDays(L0, 6) })).status).toBe(201);
    const req = await cm.post(`/agents/${a1}/settlements`, { receivedAmount: '250' });
    await approve(req.body.approval.approvalId);
    const lines = await voucherLines({ source_type: 'AGENT_SETTLEMENT', source_id: req.body.id });
    expect(lines).toEqual({ '1001': { dr: '250.00', cr: '0.00' }, '1301': { dr: '0.00', cr: '200.00' }, '2301': { dr: '0.00', cr: '50.00' } });
    expect(await subLedger('AGENT_CLR', a1)).toBe('0.00');
    expect(await subLedger('AGENT_EXC', a1)).toBe('-50.00');
  });

  it('a rejected settlement releases its collections', async () => {
    expect((await collect(agent1, { accountType: 'SAVINGS', accountId: savingsId, amount: '100', valueDate: addDays(L0, 7) })).status).toBe(201);
    const req = await cm.post(`/agents/${a1}/settlements`, { receivedAmount: '100' });
    await approve(req.body.approval.approvalId, 'REJECT');
    const s = await ctx.prisma.agentSettlement.findUniqueOrThrow({ where: { id: req.body.id } });
    expect(s).toMatchObject({ status: 'REJECTED', pending_slot: null, voucher_id: null });
    expect(await ctx.prisma.agentCollection.count({ where: { settlement_id: s.id } })).toBe(0);
    const preview = await cm.get(`/agents/${a1}/settlement-preview`);
    expect(preview.body).toMatchObject({ expected: '100.00', count: 1, pendingSettlement: null });
    expect(await subLedger('AGENT_CLR', a1)).toBe('100.00');
    const report = await cm.get('/agents/reports/clearing');
    expect(report.body.rows.find((r: { agentId: string }) => r.agentId === a1)).toMatchObject({ cashHeld: '100.00', toSettle: '100.00', shortageOutstanding: '100.00' });
    expect(report.body.mismatches).toEqual({ clearing: [], commission: [] });
    expect(await mismatches()).toBe(0);
  });
});

describe('commission', () => {
  let commissionId: string;

  it('computes a finished month only, once per agent, and submits it for approval', async () => {
    const open = await accountant.post('/agents/commissions/compute', { month: ctx.today.slice(0, 7) });
    expect(open.body.code).toBe('AGENT_COMMISSION_PERIOD_OPEN');
    const run = await accountant.post('/agents/commissions/compute', { month: L0.slice(0, 7) });
    expect(run.status).toBe(201);
    // Posted collections of agent1: RD 1000 + 1000, savings 500 + 300 (UPI) + 200 + 100; the rejected one is excluded.
    expect(run.body.created).toHaveLength(1);
    expect(run.body.created[0]).toMatchObject({ commission: '62.00' });
    commissionId = run.body.created[0].id;
    const c = await ctx.prisma.agentCommission.findUniqueOrThrow({ where: { id: commissionId } });
    expect(c.total_collection.toFixed(2)).toBe('3100.00');
    expect(c.transaction_count).toBe(6);
    expect(await ctx.prisma.agentCollection.count({ where: { commission_id: commissionId } })).toBe(6);
    const again = await accountant.post('/agents/commissions/compute', { month: L0.slice(0, 7) });
    expect(again.body.created).toHaveLength(0);
    expect(again.body.skipped).toEqual(expect.arrayContaining([{ agentCode: 'HO/AG/0001', reason: 'ALREADY_COMPUTED' }]));

    const pay = await accountant.post(`/agents/commissions/${commissionId}/pay`, { paymentDate: ctx.today, payment: CASH });
    expect(pay.body.code).toBe('AGENT_COMMISSION_NOT_PAYABLE');
    await approve(c.approval_id!);
    expect(await voucherLines({ source_type: 'AGENT_COMMISSION', source_id: commissionId, source_purpose: 'ACCRUAL' })).toEqual({
      '2302': { dr: '0.00', cr: '62.00' }, '5201': { dr: '62.00', cr: '0.00' },
    });
    expect(await mismatches()).toBe(0);
  });

  it('pays the commission, recovering part of the shortage', async () => {
    const tooMuch = await accountant.post(`/agents/commissions/${commissionId}/pay`, { paymentDate: ctx.today, payment: CASH, recoverShortage: '150' });
    expect(tooMuch.body).toMatchObject({ code: 'AGENT_RECOVERY_EXCEEDS_SHORTAGE', params: { max: '62.00' } });
    const paid = await accountant.post(`/agents/commissions/${commissionId}/pay`, { paymentDate: ctx.today, payment: CASH, recoverShortage: '40' });
    expect(paid.status).toBe(201);
    expect(paid.body).toMatchObject({ status: 'PAID', paidAmount: '22', shortageRecovered: '40' });
    expect(await voucherLines({ source_type: 'AGENT_COMMISSION', source_id: commissionId, source_purpose: 'PAYMENT' })).toEqual({
      '1001': { dr: '0.00', cr: '22.00' }, '1302': { dr: '0.00', cr: '40.00' }, '2302': { dr: '62.00', cr: '0.00' },
    });
    expect(await subLedger('AGENT_SHT', a1)).toBe('60.00');
    expect(await subLedger('AGENT_COM', a1)).toBe('0.00');
    const twice = await accountant.post(`/agents/commissions/${commissionId}/pay`, { paymentDate: ctx.today, payment: CASH });
    expect(twice.body.code).toBe('AGENT_COMMISSION_NOT_PAYABLE');
    const mine = await agent1.get('/agents/me/commissions');
    expect(mine.body).toHaveLength(1);
    expect(await mismatches()).toBe(0);
  });

  it('target report shows the achievement', async () => {
    const res = await cm.get(`/agents/reports/targets?month=${L0.slice(0, 7)}`);
    expect(res.body.rows.find((r: { agentId: string }) => r.agentId === a1)).toMatchObject({ collectionTarget: '6000.00', collected: '3100.00', accountsCollected: 2 });
  });
});

describe('receipts, sync and permissions', () => {
  it('receipt PDF and public verification', async () => {
    const pdf = await cm.get(`/agents/collections/${firstReceipt.id}/receipt?lang=en%2Bgu`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect((await agent1.get(`/agents/me/collections/${firstReceipt.id}/receipt`)).status).toBe(200);
    expect((await agent2.get(`/agents/me/collections/${firstReceipt.id}/receipt`)).status).toBe(403);

    const pub = await ctx.http.get(`/api/v1/public/receipts/${firstReceipt.token}`);
    expect(pub.status).toBe(200);
    expect(pub.body).toMatchObject({ valid: true, amount: '1000.00', accountType: 'RD', agentCode: 'HO/AG/0001' });
    expect(pub.body.accountNo).toMatch(/^••••/);
    expect(pub.body.memberName).toMatch(/^Ramesh\d+ P\.$/);
    expect((await ctx.http.get('/api/v1/public/receipts/not-a-real-token-xyz')).body).toEqual({ valid: false });
  });

  it('the agent sees only its own records', async () => {
    expect((await agent1.get('/agents')).status).toBe(403);
    expect((await agent1.get('/agents/collections')).status).toBe(403);
    const me = await agent1.get('/agents/me');
    expect(me.body).toMatchObject({ id: a1, cashHeld: '100.00', shortageOutstanding: '60.00' });
    const mine = await agent1.get('/agents/me/collections');
    expect(mine.body.data.every((c: { agentId: string }) => c.agentId === a1)).toBe(true);
    expect((await agent2.get('/agents/me/collections')).body.total).toBe(0);
    const accounts = await agent1.get('/agents/me/accounts');
    expect(accounts.body).toHaveLength(2);
    const summary = await cm.get(`/agents/reports/collections?from=${L0}&to=${ctx.today}`);
    expect(summary.body.rows.find((r: { agentId: string }) => r.agentId === a1)).toMatchObject({ cash: { count: 5, amount: '2800.00' }, digital: { count: 1 }, rejected: { count: 1 } });
  });

  it('reassigning an RD in the RD screens moves its allocation', async () => {
    const res = await cm.put(`/rd/accounts/${rdId}/agent`, { agentUserId: agent2UserId, reason: 'Area change' });
    expect(res.status).toBe(200);
    const current = await ctx.prisma.agentAllocation.findFirstOrThrow({ where: { account_id: rdId, active_slot: 1 } });
    expect(current.agent_id).toBe(a2);
    const ended = await ctx.prisma.agentAllocation.findFirstOrThrow({ where: { account_id: rdId, agent_id: a1 } });
    expect(ended.active_slot).toBeNull();
    const old = await collect(agent1, { accountType: 'RD', accountId: rdId, amount: '1000' });
    expect(old.body.code).toBe('AGENT_ACCOUNT_NOT_ALLOCATED');
    // The agent's branch cannot change while it holds accounts or cash.
    const branch = await ctx.prisma.branch.findUniqueOrThrow({ where: { id: ctx.hoId } });
    const b2 = await ctx.prisma.branch.create({ data: { society_id: branch.society_id, code: 'B2', name: 'Second branch' } });
    const blocked = await admin.put(`/agents/${a1}`, { userId: agent1UserId, branchId: b2.id, joiningDate: L0 });
    expect(blocked.body).toMatchObject({ code: 'AGENT_ALLOCATION_INVALID', params: { reason: 'BRANCH_CHANGE_BLOCKED' } });
    const moved = await cm.put(`/agents/${a1}`, { userId: agent1UserId, branchId: ctx.hoId, areaId, commissionPlanId: planId, cashLimit: '6000', joiningDate: L0 });
    expect(moved.status).toBe(200);
    expect(moved.body.cashLimit).toBe('6000');
  });
});
