/**
 * Phase 14 exit criteria (server side of the agent mobile app):
 *  - "Airplane mode": collections queued offline on the device, then synced, post exactly once — including when an
 *    answer is lost, the app dies mid-request, or the agent retries — using the real sync engine (@cssl/agent-sync)
 *    against this API and database.
 *  - Unverified digital payments stay "pending" on the device and in the books.
 *  - The member's signature and the device's recording time are stored; lists stay small; the receipt draws it.
 *  - The agent's accounts carry what is due today; the agent sees the cash to hand in.
 */
import { randomUUID } from 'node:crypto';
import Decimal from 'decimal.js';
import { MemoryQueueStore, SyncEngine, type CollectionPayload, type Transport } from '@cssl/agent-sync';
import { addMonths, startOfMonth } from '@cssl/financial-engine';
import { toDbDate } from '@cssl/database';
import { api, bootstrap, login, memberInput, setRules, staff, TestCtx } from './helpers';

let ctx: TestCtx;
let checker: ReturnType<typeof api>;
let agent: ReturnType<typeof api>;
let agentToken: string;
let agentId: string;
let rdId: string;
let savingsId: string;
let otherSavingsId: string;
let L0: string;

const SIGNATURE = 'M 120 300 L 180 220 L 260 260 L 340 140 L 420 240';
const display = { memberName: 'Test Member', accountNo: 'X' };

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

async function approve(approvalId: string) {
  const res = await checker.post(`/approvals/${approvalId}/decision`, { decision: 'APPROVE' });
  expect(res.status).toBe(200);
}

/**
 * The device's network: `mode` switches between offline (no answer), online, and "answer lost" (the request reaches
 * the server and is processed, but the reply never arrives — the worst case for duplicates).
 */
function deviceNetwork(token: () => string) {
  const state = { mode: 'offline' as 'offline' | 'online' | 'lose-answer', sent: 0 };
  const transport: Transport = {
    async postCollection(payload, key) {
      if (state.mode === 'offline') throw new TypeError('Network request failed');
      state.sent++;
      const res = await ctx.http.post('/api/v1/agents/collections')
        .set('Authorization', `Bearer ${token()}`).set('Idempotency-Key', key).send(payload);
      if (state.mode === 'lose-answer') throw new TypeError('Network request failed');
      return { status: res.status, body: res.body };
    },
  };
  return { state, transport };
}

const rdPayload = (over: Partial<CollectionPayload> = {}): CollectionPayload => ({
  clientTxnId: randomUUID(), accountType: 'RD', accountId: rdId, amount: '1000', lateFee: '0', paymentMode: 'CASH', valueDate: ctx.today, ...over,
});
const sbPayload = (over: Partial<CollectionPayload> = {}): CollectionPayload => ({
  clientTxnId: randomUUID(), accountType: 'SAVINGS', accountId: savingsId, amount: '300', lateFee: '0', paymentMode: 'CASH', valueDate: ctx.today, ...over,
});

async function collectionsFor(ids: string[]) {
  return ctx.prisma.agentCollection.findMany({ where: { client_txn_id: { in: ids } } });
}
/** Ledger lines posted for the given collections (each POSTED collection has exactly one voucher). */
async function voucherCount(ids: string[]) {
  const rows = await collectionsFor(ids);
  const vouchers = rows.map((r) => r.voucher_id).filter((v): v is string => !!v);
  return ctx.prisma.voucher.count({ where: { id: { in: vouchers } } });
}

beforeAll(async () => {
  ctx = await bootstrap();
  L0 = addMonths(startOfMonth(ctx.today), -1);
  await setRules(ctx);
  await staff(ctx, 'admin', 'SOCIETY_ADMIN');
  await staff(ctx, 'manager', 'BRANCH_MANAGER', ctx.hoId);
  await staff(ctx, 'checker', 'BRANCH_MANAGER', ctx.hoId);
  await staff(ctx, 'cm', 'COLLECTION_MANAGER', ctx.hoId);
  await staff(ctx, 'officer', 'DEPOSIT_OFFICER', ctx.hoId);
  const agentUser = await staff(ctx, 'agent', 'FIELD_AGENT', ctx.hoId);
  const admin = api(ctx, (await login(ctx, 'admin')).accessToken);
  const manager = api(ctx, (await login(ctx, 'manager')).accessToken);
  checker = api(ctx, (await login(ctx, 'checker')).accessToken);
  const cm = api(ctx, (await login(ctx, 'cm')).accessToken);
  const officer = api(ctx, (await login(ctx, 'officer')).accessToken);
  agentToken = (await login(ctx, 'agent')).accessToken;
  agent = api(ctx, agentToken);

  const created = await manager.post('/members', memberInput(ctx.hoId, ctx.today));
  await approve(created.body.approval.approvalId);
  const memberId = created.body.id;
  await ctx.prisma.member.update({ where: { id: memberId }, data: { admission_date: toDbDate('2020-01-01') } });

  const rdScheme = await admin.post('/rd/schemes', { code: 'RDM', name: 'RD Mobile', terms: RD_TERMS }, false);
  const rd = await officer.post('/rd/accounts', {
    memberId, schemeId: rdScheme.body.id, openingDate: L0, installmentAmount: '1000', installmentCount: 12, initialDeposit: '0', payment: { paymentMode: 'CASH' },
  });
  await approve(rd.body.approval.approvalId);
  rdId = rd.body.id;
  const sbScheme = await admin.post('/savings/schemes', { code: 'SBM', name: 'Savings Mobile', terms: SB_TERMS }, false);
  for (const which of ['mine', 'other'] as const) {
    const sb = await officer.post('/savings/accounts', { memberId, schemeId: sbScheme.body.id, openingDate: L0, openingDeposit: '1000', payment: { paymentMode: 'CASH' } });
    await approve(sb.body.approval.approvalId);
    if (which === 'mine') savingsId = sb.body.id;
    else otherSavingsId = sb.body.id;
  }

  const a = await cm.post('/agents', { userId: agentUser.id, branchId: ctx.hoId, cashLimit: '5000', joiningDate: L0 }, false);
  expect(a.status).toBe(201);
  agentId = a.body.id;
  for (const [accountType, accountId] of [['RD', rdId], ['SAVINGS', savingsId]] as const) {
    expect((await cm.post(`/agents/${agentId}/allocations`, { accountType, accountId, fromDate: L0 }, false)).status).toBe(201);
  }
  // Digital collections are allowed in this test (off in the base seed).
  await ctx.prisma.systemSetting.create({
    data: { key: 'agent.features', scope_key: '*', effective_from: toDbDate('2001-01-01'), value: { digitalCollectionsEnabled: true } },
  });
}, 180_000);

afterAll(async () => {
  await ctx?.close();
});

describe('agent accounts for the device', () => {
  it("carry what is due today, computed from the schedule", async () => {
    const res = await agent.get('/agents/me/accounts');
    expect(res.status).toBe(200);
    const rd = res.body.find((r: { accountId: string }) => r.accountId === rdId);
    // Opened on the first of last month with monthly dues on the 1st: last month's and this month's installments are due.
    expect(rd.due).toMatchObject({ dueAmount: '2000.00', dueCount: 2, nextDueAmount: '1000.00' });
    expect(rd.due.nextDueDate > ctx.today).toBe(true);
    const sb = res.body.find((r: { accountId: string }) => r.accountId === savingsId);
    expect(sb.due).toBeNull();
  });
});

describe('airplane mode: collect offline, then sync', () => {
  it('nothing reaches the server while offline; once online everything posts exactly once, in order', async () => {
    const net = deviceNetwork(() => agentToken);
    const engine = new SyncEngine({ store: new MemoryQueueStore(), transport: net.transport });
    const recordedAt = new Date(Date.now() - 60 * 60_000).toISOString();
    const items = [
      await engine.enqueue(rdPayload({ signature: SIGNATURE, deviceRecordedAt: recordedAt, deviceId: 'test-device' }), display),
      await engine.enqueue(sbPayload(), display),
      await engine.enqueue(sbPayload({ amount: '250', paymentMode: 'UPI', paymentRef: 'UTR-123456' }), display),
    ];
    const ids = items.map((i) => i.id);

    // Offline: several attempts (as the app retries) leave no trace on the server.
    expect(await engine.sync()).toMatchObject({ offline: true, synced: 0 });
    expect(await engine.sync({ force: true })).toMatchObject({ offline: true });
    expect(await collectionsFor(ids)).toHaveLength(0);
    expect((await engine.counts()).pending).toBe(3);

    net.state.mode = 'online';
    expect(await engine.sync({ force: true })).toMatchObject({ synced: 3, failed: 0, offline: false });
    const rows = await collectionsFor(ids);
    expect(rows).toHaveLength(3);
    const byId = new Map(rows.map((r) => [r.client_txn_id, r]));
    // Server order follows the device order.
    expect(rows.sort((x, y) => x.created_at.getTime() - y.created_at.getTime()).map((r) => r.client_txn_id)).toEqual(ids);

    const rd = byId.get(ids[0])!;
    expect(rd).toMatchObject({ status: 'POSTED', signature: SIGNATURE, device_id: 'test-device' });
    expect(rd.device_recorded_at?.toISOString()).toBe(recordedAt);
    expect(byId.get(ids[1])!.status).toBe('POSTED');
    // The digital one is stored, not posted, and the device shows it as pending verification.
    expect(byId.get(ids[2])!).toMatchObject({ status: 'PENDING_VERIFICATION', voucher_id: null, receipt_no: null });
    expect(await voucherCount(ids)).toBe(2);

    const list = await engine.list();
    const state = Object.fromEntries(list.map((i) => [i.id, i.result?.status]));
    expect(state).toEqual({ [ids[0]]: 'POSTED', [ids[1]]: 'POSTED', [ids[2]]: 'PENDING_VERIFICATION' });
    expect(list.find((i) => i.id === ids[0])!.result!.receiptNo).toMatch(/AR\d{7}$/);
    expect(await engine.counts()).toMatchObject({ synced: 3, awaitingVerification: 1 });
  });

  it('an answer lost on the way back: the retry is answered with the original, never a second posting', async () => {
    const net = deviceNetwork(() => agentToken);
    net.state.mode = 'lose-answer';
    const engine = new SyncEngine({ store: new MemoryQueueStore(), transport: net.transport });
    const item = await engine.enqueue(sbPayload({ amount: '120' }), display);

    expect(await engine.sync()).toMatchObject({ offline: true });
    expect(await collectionsFor([item.id])).toHaveLength(1); // the server did post it
    expect((await engine.list())[0]).toMatchObject({ status: 'PENDING', result: null }); // the device does not know yet

    net.state.mode = 'online';
    await engine.sync({ force: true });
    expect((await engine.list())[0]).toMatchObject({ status: 'SYNCED', result: { status: 'POSTED' } });
    expect(await collectionsFor([item.id])).toHaveLength(1);
    expect(await voucherCount([item.id])).toBe(1);
    expect(net.state.sent).toBe(2);
  });

  it('the app dies mid-request: after restart the item is resent and acknowledged once', async () => {
    const store = new MemoryQueueStore();
    const net = deviceNetwork(() => agentToken);
    net.state.mode = 'online';
    const engine = new SyncEngine({ store, transport: net.transport });
    const item = await engine.enqueue(sbPayload({ amount: '130' }), display);
    // Simulate: request sent and processed, then the process was killed while the item was SYNCING.
    await ctx.http.post('/api/v1/agents/collections').set('Authorization', `Bearer ${agentToken}`).set('Idempotency-Key', item.id).send(item.payload);
    await store.put({ ...(await store.get(item.id))!, status: 'SYNCING' });

    const restarted = new SyncEngine({ store, transport: net.transport });
    expect(await restarted.recover()).toBe(1);
    await restarted.sync();
    expect((await restarted.list())[0].status).toBe('SYNCED');
    expect(await collectionsFor([item.id])).toHaveLength(1);
    expect(await voucherCount([item.id])).toBe(1);
  });

  it('two devices sending the same queued item (restored backup) still post once', async () => {
    const p = sbPayload({ amount: '140' });
    const mk = () => {
      const net = deviceNetwork(() => agentToken);
      net.state.mode = 'online';
      return new SyncEngine({ store: new MemoryQueueStore(), transport: net.transport });
    };
    const [d1, d2] = [mk(), mk()];
    await d1.enqueue(p, display);
    await d2.enqueue(p, display);
    await Promise.all([d1.sync(), d2.sync()]);
    const acks = [...(await d1.list()), ...(await d2.list())];
    expect(acks.every((i) => i.status === 'SYNCED' || (i.status === 'PENDING' && i.lastError?.code === 'IDEMPOTENCY_IN_PROGRESS'))).toBe(true);
    await Promise.all([d1.sync({ force: true }), d2.sync({ force: true })]);
    expect([...(await d1.list()), ...(await d2.list())].map((i) => i.status)).toEqual(['SYNCED', 'SYNCED']);
    expect(await collectionsFor([p.clientTxnId])).toHaveLength(1);
    expect(await voucherCount([p.clientTxnId])).toBe(1);
  });

  it('a refused collection is marked for the agent; correcting it sends a new id and the refused one never posts', async () => {
    const net = deviceNetwork(() => agentToken);
    net.state.mode = 'online';
    const engine = new SyncEngine({ store: new MemoryQueueStore(), transport: net.transport });
    // Not allocated to this agent.
    const bad = await engine.enqueue(sbPayload({ accountId: otherSavingsId }), display);
    const ok = await engine.enqueue(sbPayload({ amount: '110' }), display);
    expect(await engine.sync()).toMatchObject({ failed: 1, synced: 1 });
    const failed = (await engine.list()).find((i) => i.id === bad.id)!;
    expect(failed).toMatchObject({ status: 'FAILED', lastError: { kind: 'REJECTED', code: 'AGENT_ACCOUNT_NOT_ALLOCATED' } });

    const fixed = await engine.replace(bad.id, { ...failed.payload, clientTxnId: randomUUID(), accountId: savingsId });
    await engine.sync();
    expect((await engine.list()).find((i) => i.id === fixed.id)!.status).toBe('SYNCED');
    expect(await collectionsFor([bad.id])).toHaveLength(0);
    expect(await collectionsFor([ok.id, fixed.id])).toHaveLength(2);
  });

  it('an expired session pauses syncing without failing anything; after a new sign-in it continues', async () => {
    let token = 'expired.token.value';
    const net = deviceNetwork(() => token);
    net.state.mode = 'online';
    const engine = new SyncEngine({ store: new MemoryQueueStore(), transport: net.transport });
    const item = await engine.enqueue(sbPayload({ amount: '105' }), display);
    expect(await engine.sync()).toMatchObject({ authRequired: true, failed: 0 });
    expect((await engine.list())[0]).toMatchObject({ status: 'PENDING', attempts: 0 });
    token = (await login(ctx, 'agent')).accessToken;
    expect(await engine.sync()).toMatchObject({ synced: 1 });
    expect(await collectionsFor([item.id])).toHaveLength(1);
  });
});

describe('signature, device time and lists', () => {
  it('rejects a signature that is not plain path data, and a device time in the future', async () => {
    const svg = await agent.post('/agents/collections', sbPayload({ signature: '<svg onload="x()">' }));
    expect(svg.status).toBe(422);
    expect(svg.body.details).toEqual(expect.arrayContaining([expect.objectContaining({ field: 'signature', code: 'validation:signatureInvalid' })]));
    const future = await agent.post('/agents/collections', sbPayload({ deviceRecordedAt: new Date(Date.now() + 3_600_000).toISOString() }));
    expect(future.status).toBe(422);
    expect(future.body.details).toEqual([expect.objectContaining({ field: 'deviceRecordedAt', code: 'validation:futureDate' })]);
    // The database refuses markup too, whatever the API does.
    const c = await ctx.prisma.agentCollection.findFirstOrThrow({ where: { status: 'POSTED' } });
    await expect(ctx.prisma.$executeRawUnsafe(`UPDATE cssl_agent_collections SET signature = '<svg/>' WHERE id = '${c.id}'`)).rejects.toThrow();
  });

  it('lists say whether a signature was captured without carrying it; the receipt PDF is produced', async () => {
    const list = await agent.get(`/agents/me/collections?from=${ctx.today}&to=${ctx.today}&pageSize=200`);
    expect(list.status).toBe(200);
    const signed = list.body.data.find((r: { hasSignature: boolean }) => r.hasSignature);
    expect(signed).toBeDefined();
    expect(list.body.data.every((r: Record<string, unknown>) => !('signature' in r))).toBe(true);
    const pdf = await agent.get(`/agents/me/collections/${signed.id}/receipt?lang=en`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');
    // Thermal-roll receipts: one page, exactly the roll width, as tall as the receipt.
    for (const [paper, mm] of [['58mm', 58], ['80mm', 80]] as const) {
      const roll = await agent.get(`/agents/me/collections/${signed.id}/receipt?lang=en%2Bgu&paper=${paper}`).buffer(true).parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
      expect(roll.status).toBe(200);
      const text = (roll.body as Buffer).toString('latin1');
      const boxes = [...text.matchAll(/\/MediaBox\s*\[\s*0 0 ([\d.]+) ([\d.]+)\s*\]/g)];
      expect(boxes).toHaveLength(1);
      const [w, h] = [Number(boxes[0][1]), Number(boxes[0][2])];
      expect(Math.abs(w - (mm * 72) / 25.4)).toBeLessThan(1);
      expect(h).toBeGreaterThan(w);
    }
    expect((await agent.get(`/agents/me/collections/${signed.id}/receipt?paper=A4`)).status).toBe(422);
  }, 90_000);

  it('the agent sees the cash to hand in', async () => {
    const res = await agent.get('/agents/me/settlement-preview');
    expect(res.status).toBe(200);
    const posted = await ctx.prisma.agentCollection.findMany({ where: { agent_id: agentId, status: 'POSTED', payment_mode: 'CASH', settlement_id: null } });
    const total = posted.reduce((s, r) => s.plus(r.amount.toString()).plus(r.late_fee.toString()), new Decimal(0));
    expect(res.body.expected).toBe(total.toFixed(2));
    expect(res.body.collections.every((r: Record<string, unknown>) => !('signature' in r))).toBe(true);
    expect(res.body.collections).toHaveLength(posted.length);
  });
});
