/**
 * QA: invalid status transitions and double-execution races outside plain deposits/withdrawals:
 * pending accounts, double closure requests, freeze/unfreeze, approval cancel after decision,
 * service request state machine, agent settlement submitted concurrently.
 */
import { randomUUID } from 'node:crypto';
import {
  Api, api, approveWith, bootstrap, CASH, desc, flushResults, login, newMember, openSavings, otpSignIn, RD_TERMS, record, SB_TERMS,
  setRules, staff, startSuite, TestCtx, unbalancedVoucherCount,
} from './qa-helpers';

let ctx: TestCtx;
let admin: Api;
let manager: Api;
let checker: Api;
let checker2: Api;
let officer: Api;
let cm: Api;
let memberId: string;
let memberMobile: string;
let scheme: string;
let rdScheme: string;
const dep = (amount: string) => ({ amount, valueDate: ctx.today, payment: CASH });

beforeAll(async () => {
  startSuite('transitions');
  ctx = await bootstrap();
  await setRules(ctx);
  await staff(ctx, 'admin', 'SOCIETY_ADMIN');
  await staff(ctx, 'manager', 'BRANCH_MANAGER', ctx.hoId);
  await staff(ctx, 'checker', 'BRANCH_MANAGER', ctx.hoId);
  await staff(ctx, 'checker2', 'BRANCH_MANAGER', ctx.hoId);
  await staff(ctx, 'officer', 'DEPOSIT_OFFICER', ctx.hoId);
  await staff(ctx, 'cm', 'COLLECTION_MANAGER', ctx.hoId);
  admin = api(ctx, (await login(ctx, 'admin')).accessToken);
  manager = api(ctx, (await login(ctx, 'manager')).accessToken);
  checker = api(ctx, (await login(ctx, 'checker')).accessToken);
  checker2 = api(ctx, (await login(ctx, 'checker2')).accessToken);
  officer = api(ctx, (await login(ctx, 'officer')).accessToken);
  cm = api(ctx, (await login(ctx, 'cm')).accessToken);
  const m = await newMember(ctx, manager, checker, ctx.hoId);
  memberId = m.id;
  memberMobile = m.mobile;
  scheme = (await admin.post('/savings/schemes', { code: 'SBT', name: 'Savings', terms: SB_TERMS }, false)).body.id;
  rdScheme = (await admin.post('/rd/schemes', { code: 'RDT', name: 'RD', terms: RD_TERMS }, false)).body.id;
}, 240_000);

afterAll(async () => {
  flushResults();
  await ctx?.close();
});

it('API-401 a savings / RD account still awaiting approval accepts no money', async () => {
  const sb = await officer.post('/savings/accounts', { memberId, schemeId: scheme, openingDate: ctx.today, openingDeposit: '1000', payment: CASH });
  const rd = await officer.post('/rd/accounts', { memberId, schemeId: rdScheme, openingDate: ctx.today, installmentAmount: '1000', installmentCount: 12, initialDeposit: '0', payment: CASH });
  const d = await officer.post(`/savings/accounts/${sb.body.id}/deposits`, dep('10'));
  const w = await officer.post(`/savings/accounts/${sb.body.id}/withdrawals`, dep('10'));
  const r = await officer.post(`/rd/accounts/${rd.body.id}/collections`, dep('1000'));
  const c = await manager.post('/counter/collections', { memberId, valueDate: ctx.today, payment: CASH, lines: [{ accountType: 'SAVINGS', accountId: sb.body.id, amount: '10' }] });
  const ok = [d, w, r, c].every((x) => x.status >= 400 && x.status < 500);
  record({ id: 'API-401', area: 'Status transitions', role: 'DEPOSIT_OFFICER / BRANCH_MANAGER', scenario: 'Deposit / withdraw / RD collect / counter on PENDING accounts', expected: '4xx', actual: `${desc(d)}, ${desc(w)}, ${desc(r)}, ${desc(c)}`, pass: ok });
  expect(ok).toBe(true);
});

it('API-402 two closure requests for one account cannot both pay out', async () => {
  const sb = await openSavings(ctx, officer, checker, memberId, scheme, '1000');
  const a = await manager.post(`/savings/accounts/${sb}/closure`, { closureDate: ctx.today, reason: 'one', payment: CASH });
  const b = await manager.post(`/savings/accounts/${sb}/closure`, { closureDate: ctx.today, reason: 'two', payment: CASH });
  const decisions = [];
  for (const r of [a, b]) if (r.body.approvalId) decisions.push(await checker.post(`/approvals/${r.body.approvalId}/decision`, { decision: 'APPROVE' }));
  const closures = await ctx.prisma.savingsTransaction.count({ where: { account_id: sb, txn_type: 'CLOSURE' } });
  const ok = closures === 1 && decisions.every((d) => d.status < 500);
  record({ id: 'API-402', area: 'Status transitions', role: 'BRANCH_MANAGER', scenario: 'Two closure requests (second while first pending), both approved', expected: 'second refused at request or approval; one CLOSURE txn', actual: `requests ${desc(a)}, ${desc(b)}; decisions ${decisions.map(desc).join(',')}; closures ${closures}`, pass: ok });
  expect(ok).toBe(true);
});

it('API-403 unfreeze an active account / freeze a closed account are refused', async () => {
  const sb = await openSavings(ctx, officer, checker, memberId, scheme, '1000');
  const un = await manager.post(`/savings/accounts/${sb}/status-change`, { action: 'UNFREEZE', reason: 'none' });
  const close = await manager.post(`/savings/accounts/${sb}/closure`, { closureDate: ctx.today, reason: 'x', payment: CASH });
  await approveWith(checker, close.body.approvalId);
  const fr = await manager.post(`/savings/accounts/${sb}/status-change`, { action: 'FREEZE', freezeType: 'TOTAL', reason: 'late' });
  const ok = un.status >= 400 && un.status < 500 && fr.status >= 400 && fr.status < 500;
  record({ id: 'API-403', area: 'Status transitions', role: 'BRANCH_MANAGER', scenario: 'UNFREEZE an ACTIVE account; FREEZE a CLOSED account', expected: '4xx / 4xx', actual: `${desc(un)}, ${desc(fr)}`, pass: ok });
  expect(ok).toBe(true);
});

it('API-404 an approval cannot be cancelled or re-decided after it was decided; maker cannot approve own request', async () => {
  const sb = await officer.post('/savings/accounts', { memberId, schemeId: scheme, openingDate: ctx.today, openingDeposit: '1000', payment: CASH });
  const id = sb.body.approval.approvalId;
  const self = await officer.post(`/approvals/${id}/decision`, { decision: 'APPROVE' });
  await approveWith(checker, id);
  const cancel = await officer.post(`/approvals/${id}/cancel`, {}, false);
  const reject = await checker2.post(`/approvals/${id}/decision`, { decision: 'REJECT', remarks: 'late' });
  const ok = self.status === 403 && cancel.status === 409 && reject.status === 409;
  record({ id: 'API-404', area: 'Maker-checker', role: 'DEPOSIT_OFFICER / BRANCH_MANAGER', scenario: 'Maker decides own; cancel after approval; reject after approval', expected: '403 / 409 / 409', actual: `${desc(self)}, ${desc(cancel)}, ${desc(reject)}`, pass: ok });
  expect(ok).toBe(true);
});

it('API-405 service request state machine: resolved requests cannot be reopened by staff', async () => {
  const me = api(ctx, (await otpSignIn(ctx, memberMobile)).accessToken);
  const created = await me.post('/customers/me/service-requests', { requestType: 'SUPPORT', subject: 'Help', description: 'Please call' });
  const id = created.body.id;
  const done = await manager.post(`/service-requests/${id}/status`, { status: 'RESOLVED', message: 'Done' });
  const reopen = await manager.post(`/service-requests/${id}/status`, { status: 'IN_PROGRESS' });
  const again = await manager.post(`/service-requests/${id}/status`, { status: 'REJECTED', message: 'no' });
  const ok = done.status === 200 && reopen.status >= 400 && reopen.status < 500 && again.status >= 400 && again.status < 500;
  record({ id: 'API-405', area: 'Status transitions', role: 'BRANCH_MANAGER', scenario: 'RESOLVED → IN_PROGRESS; RESOLVED → REJECTED', expected: '4xx / 4xx', actual: `resolve ${desc(done)}; ${desc(reopen)}, ${desc(again)}`, pass: ok });
  expect(ok).toBe(true);
});

it('API-406 agent settlement submitted concurrently creates one settlement', async () => {
  const agentUser = await staff(ctx, 'agentx', 'FIELD_AGENT', ctx.hoId);
  const agent = api(ctx, (await login(ctx, 'agentx')).accessToken);
  const a = await cm.post('/agents', { userId: agentUser.id, branchId: ctx.hoId, cashLimit: '50000', joiningDate: ctx.today }, false);
  const sb = await openSavings(ctx, officer, checker, memberId, scheme, '1000');
  await cm.post(`/agents/${a.body.id}/allocations`, { accountType: 'SAVINGS', accountId: sb, fromDate: ctx.today }, false);
  const col = await agent.post('/agents/collections', { clientTxnId: randomUUID(), paymentMode: 'CASH', accountType: 'SAVINGS', accountId: sb, amount: '700', valueDate: ctx.today });
  const rs = await Promise.all(Array.from({ length: 4 }, () => cm.post(`/agents/${a.body.id}/settlements`, { receivedAmount: '700' })));
  const n = await ctx.prisma.agentSettlement.count({ where: { agent_id: a.body.id } });
  const ok = col.status === 201 && n === 1 && rs.every((r) => r.status < 500);
  record({ id: 'API-406', area: 'Concurrency/Agents', role: 'COLLECTION_MANAGER', scenario: '4 parallel settlement submissions for one agent', expected: 'one settlement; others 4xx; no 5xx', actual: `collection ${desc(col)}; ${rs.map(desc).join(',')}; settlements ${n}`, pass: ok });
  expect(ok).toBe(true);
});

it('API-407 member closure with live accounts is refused', async () => {
  const m = await newMember(ctx, manager, checker, ctx.hoId);
  await openSavings(ctx, officer, checker, m.id, scheme, '1000');
  const res = await manager.post(`/members/${m.id}/status-change`, { action: 'CLOSE', effectiveDate: ctx.today, reason: 'Leaving', refund: CASH });
  let final = res;
  if (res.body.approvalId) final = await checker.post(`/approvals/${res.body.approvalId}/decision`, { decision: 'APPROVE' });
  const status = (await ctx.prisma.member.findUniqueOrThrow({ where: { id: m.id } })).status;
  const ok = status !== 'CLOSED';
  record({ id: 'API-407', area: 'Status transitions', role: 'BRANCH_MANAGER', scenario: 'Close a member who has an ACTIVE savings account', expected: 'refused (member stays ACTIVE)', actual: `request ${desc(res)}; final ${desc(final)}; status ${status}`, pass: ok });
  expect(ok).toBe(true);
});

it('API-408 vouchers still balance', async () => {
  const n = await unbalancedVoucherCount(ctx);
  record({ id: 'API-408', area: 'Accounting invariants', role: '-', scenario: 'SUM(Dr)=SUM(Cr) after the transition tests', expected: '0 unbalanced', actual: `${n}`, pass: n === 0 });
  expect(n).toBe(0);
});
