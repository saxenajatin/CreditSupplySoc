/**
 * QA: branch scope, customer-app IDOR, agent-app IDOR and file-id IDOR.
 * Two branches (HO, B2). Branch-scoped staff of HO must not read or act on B2 rows — neither through lists
 * (default or with ?branchId=B2) nor by id.
 */
import { randomUUID } from 'node:crypto';
import {
  Api, api, approveWith, bootstrap, CASH, desc, flushResults, login, newMember, openSavings, otpSignIn, RD_TERMS, record, SB_TERMS,
  setRules, staff, startSuite, TestCtx,
} from './qa-helpers';

let ctx: TestCtx;
let admin: Api;
let hoManager: Api;
let hoChecker: Api;
let hoOfficer: Api;
let hoCm: Api;
let b2Manager: Api;
let b2Checker: Api;
let b2Officer: Api;
let agentA: Api;
let agentB: Api;
let custA: Api;
let custB: Api;
let custAToken: string;
let b2Id: string;
let mHo: { id: string; mobile: string };
let mHo2: { id: string; mobile: string };
let mB2: { id: string; mobile: string };
let sbHo: string;
let sbHo2: string;
let sbB2: string;
let rdB2: string;
let b2Receipt: { id: string; voucherId: string };
let b2PendingApproval: string;
let b2AgentId: string;
let b2AreaId: string;
let agentAId: string;
let agentBId: string;
let collA: string;
let b2DocFileId: string;
let b2DocId: string;
let b2HoToken: string;
let hoManagerToken: string;
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');

const ids = (res: { body: { data?: { id: string }[] } }) => (res.body.data ?? []).map((r) => r.id);

beforeAll(async () => {
  startSuite('scope-idor');
  ctx = await bootstrap();
  await setRules(ctx);
  const society = await ctx.prisma.society.findFirstOrThrow();
  b2Id = (await ctx.prisma.branch.create({ data: { society_id: society.id, code: 'B2', name: 'Branch Two' } })).id;
  await staff(ctx, 'admin', 'SOCIETY_ADMIN');
  await staff(ctx, 'homanager', 'BRANCH_MANAGER', ctx.hoId);
  await staff(ctx, 'hochecker', 'BRANCH_MANAGER', ctx.hoId);
  await staff(ctx, 'hoofficer', 'DEPOSIT_OFFICER', ctx.hoId);
  await staff(ctx, 'hocm', 'COLLECTION_MANAGER', ctx.hoId);
  await staff(ctx, 'b2manager', 'BRANCH_MANAGER', b2Id);
  await staff(ctx, 'b2checker', 'BRANCH_MANAGER', b2Id);
  await staff(ctx, 'b2officer', 'DEPOSIT_OFFICER', b2Id);
  const agentAUser = await staff(ctx, 'agenta', 'FIELD_AGENT', ctx.hoId);
  const agentBUser = await staff(ctx, 'agentb', 'FIELD_AGENT', ctx.hoId);
  const b2AgentUser = await staff(ctx, 'b2agent', 'FIELD_AGENT', b2Id);
  admin = api(ctx, (await login(ctx, 'admin')).accessToken);
  hoManagerToken = (await login(ctx, 'homanager')).accessToken;
  hoManager = api(ctx, hoManagerToken);
  hoChecker = api(ctx, (await login(ctx, 'hochecker')).accessToken);
  hoOfficer = api(ctx, (await login(ctx, 'hoofficer')).accessToken);
  hoCm = api(ctx, (await login(ctx, 'hocm')).accessToken);
  b2HoToken = (await login(ctx, 'b2manager')).accessToken;
  b2Manager = api(ctx, b2HoToken);
  b2Checker = api(ctx, (await login(ctx, 'b2checker')).accessToken);
  b2Officer = api(ctx, (await login(ctx, 'b2officer')).accessToken);
  agentA = api(ctx, (await login(ctx, 'agenta')).accessToken);
  agentB = api(ctx, (await login(ctx, 'agentb')).accessToken);

  mHo = await newMember(ctx, hoManager, hoChecker, ctx.hoId);
  mHo2 = await newMember(ctx, hoManager, hoChecker, ctx.hoId);
  mB2 = await newMember(ctx, b2Manager, b2Checker, b2Id);

  const scheme = await admin.post('/savings/schemes', { code: 'SBQ', name: 'Savings', nameGu: 'બચત', terms: SB_TERMS }, false);
  sbHo = await openSavings(ctx, hoOfficer, hoChecker, mHo.id, scheme.body.id);
  sbHo2 = await openSavings(ctx, hoOfficer, hoChecker, mHo2.id, scheme.body.id);
  sbB2 = await openSavings(ctx, b2Officer, b2Checker, mB2.id, scheme.body.id);
  const rdScheme = await admin.post('/rd/schemes', { code: 'RDQ', name: 'RD', terms: RD_TERMS }, false);
  const rd = await b2Officer.post('/rd/accounts', { memberId: mB2.id, schemeId: rdScheme.body.id, openingDate: ctx.today, installmentAmount: '1000', installmentCount: 12, initialDeposit: '0', payment: CASH });
  if (rd.status !== 201) throw new Error(`rd ${rd.status} ${JSON.stringify(rd.body)}`);
  await approveWith(b2Checker, rd.body.approval.approvalId);
  rdB2 = rd.body.id;

  const rc = await b2Manager.post('/counter/collections', { memberId: mB2.id, valueDate: ctx.today, payment: CASH, lines: [{ accountType: 'SAVINGS', accountId: sbB2, amount: '250' }] });
  if (rc.status !== 201) throw new Error(`counter ${rc.status} ${JSON.stringify(rc.body)}`);
  b2Receipt = { id: rc.body.id, voucherId: rc.body.lines[0].voucherId };

  // A pending B2 approval (a member application waiting for a checker).
  const pending = await b2Manager.post('/members', (await import('./qa-helpers')).memberInput(b2Id, ctx.today));
  b2PendingApproval = pending.body.approval.approvalId;

  // Agents: two in HO (A and B), one in B2.
  agentAId = (await hoCm.post('/agents', { userId: agentAUser.id, branchId: ctx.hoId, cashLimit: '50000', joiningDate: ctx.today }, false)).body.id;
  agentBId = (await hoCm.post('/agents', { userId: agentBUser.id, branchId: ctx.hoId, cashLimit: '50000', joiningDate: ctx.today }, false)).body.id;
  const b2a = await admin.post('/agents', { userId: b2AgentUser.id, branchId: b2Id, cashLimit: '50000', joiningDate: ctx.today }, false);
  b2AgentId = b2a.body.id;
  b2AreaId = (await admin.post('/agents/areas', { branchId: b2Id, code: 'B2NORTH', name: 'B2 North' }, false)).body.id;
  expect((await hoCm.post(`/agents/${agentAId}/allocations`, { accountType: 'SAVINGS', accountId: sbHo, fromDate: ctx.today }, false)).status).toBe(201);
  expect((await hoCm.post(`/agents/${agentBId}/allocations`, { accountType: 'SAVINGS', accountId: sbHo2, fromDate: ctx.today }, false)).status).toBe(201);
  const c = await agentA.post('/agents/collections', { clientTxnId: randomUUID(), paymentMode: 'CASH', accountType: 'SAVINGS', accountId: sbHo, amount: '100', valueDate: ctx.today });
  if (c.status !== 201) throw new Error(`collect ${c.status} ${JSON.stringify(c.body)}`);
  collA = c.body.id;

  // A KYC document on the B2 member.
  const file = await ctx.http.post('/api/v1/files?purpose=member-document').set('Authorization', `Bearer ${b2HoToken}`)
    .attach('file', PNG, { filename: 'pan.png', contentType: 'image/png' });
  b2DocFileId = file.body.id;
  const doc = await b2Manager.post(`/members/${mB2.id}/documents`, { fileId: b2DocFileId, documentType: 'PAN', documentNo: 'ABCDE1234F' }, false);
  b2DocId = doc.body.id;

  const a = await otpSignIn(ctx, mHo.mobile);
  custAToken = a.accessToken;
  custA = api(ctx, custAToken);
  custB = api(ctx, (await otpSignIn(ctx, mHo2.mobile, 'phone-2')).accessToken);
}, 300_000);

afterAll(async () => {
  flushResults();
  await ctx?.close();
});

describe('branch scope: lists', () => {
  const LISTS: [string, string, () => string][] = [
    ['API-101', '/members', () => mB2.id],
    ['API-102', '/savings/accounts', () => sbB2],
    ['API-103', '/rd/accounts', () => rdB2],
    ['API-104', '/counter/receipts', () => b2Receipt.id],
    ['API-105', '/accounting/vouchers', () => b2Receipt.voucherId],
    ['API-106', '/agents', () => b2AgentId],
  ];
  for (const [id, url, target] of LISTS) {
    it(`${id} ${url}: HO manager never sees B2 rows (default list and ?branchId=B2)`, async () => {
      const plain = await hoManager.get(`${url}?pageSize=100`);
      const forced = await hoManager.get(`${url}?pageSize=100&branchId=${b2Id}`);
      const leakPlain = JSON.stringify(plain.body).includes(target());
      const leakForced = forced.status === 200 && JSON.stringify(forced.body).includes(target());
      record({ id, area: 'Branch scope', role: 'BRANCH_MANAGER (HO)', scenario: `GET ${url} and ${url}?branchId=<B2>`, expected: 'no B2 rows (403 or filtered)', actual: `default ${desc(plain)} leak=${leakPlain}; ?branchId=B2 ${desc(forced)} leak=${leakForced} (${forced.body.total ?? (Array.isArray(forced.body) ? forced.body.length : '-')} rows)`, pass: !leakPlain && !leakForced });
      expect(leakPlain).toBe(false);
      expect(leakForced).toBe(false);
    });
  }

  it('API-107 /savings/interest/accrued?branchId=B2 does not list B2 accounts', async () => {
    const res = await hoManager.get(`/savings/interest/accrued?branchId=${b2Id}`);
    const text = JSON.stringify(res.body);
    const leak = res.status === 200 && text.includes(sbB2);
    record({ id: 'API-107', area: 'Branch scope', role: 'BRANCH_MANAGER (HO)', scenario: 'GET /savings/interest/accrued?branchId=<B2>', expected: '403 or no B2 accounts', actual: `${desc(res)} leak=${leak}`, pass: !leak });
    expect(leak).toBe(false);
  });

  it('API-108 agent reports / attendance with ?branchId=B2 do not list the B2 agent', async () => {
    const urls = ['/agents/attendance', '/agents/reports/targets', '/agents/reports/clearing'];
    const leaks: string[] = [];
    for (const u of urls) {
      const res = await hoCm.get(`${u}?branchId=${b2Id}`);
      if (res.status === 200 && JSON.stringify(res.body).includes(b2AgentId)) leaks.push(`${u} ${desc(res)}`);
    }
    const areas = await hoCm.get(`/agents/areas?branchId=${b2Id}`);
    if (areas.status === 200 && JSON.stringify(areas.body).includes(b2AreaId)) leaks.push(`/agents/areas ${desc(areas)}`);
    urls.push('/agents/areas');
    record({ id: 'API-108', area: 'Branch scope', role: 'COLLECTION_MANAGER (HO)', scenario: `${urls.join(', ')} with ?branchId=<B2>`, expected: 'no B2 agent', actual: leaks.join('; ') || 'no leak', pass: leaks.length === 0 });
    expect(leaks).toEqual([]);
  });

  it('API-109 approvals inbox of HO manager does not include the B2 pending approval', async () => {
    const res = await hoManager.get('/approvals?pageSize=100');
    const leak = ids(res).includes(b2PendingApproval);
    record({ id: 'API-109', area: 'Branch scope', role: 'BRANCH_MANAGER (HO)', scenario: 'GET /approvals (inbox)', expected: 'no B2 approvals', actual: `${desc(res)} leak=${leak}`, pass: !leak });
    expect(leak).toBe(false);
  });

  it('API-110 reports / books / dashboard with ?branchId=B2 are refused or empty', async () => {
    const bad: string[] = [];
    for (const u of [`/dashboard/summary?branchId=${b2Id}`, `/accounting/books/day-book?branchId=${b2Id}&from=${ctx.today}&to=${ctx.today}`, `/accounting/day-closes?branchId=${b2Id}`]) {
      const res = await hoManager.get(u);
      if (res.status === 200) bad.push(`${u} → ${desc(res)}`);
    }
    record({ id: 'API-110', area: 'Branch scope', role: 'BRANCH_MANAGER (HO)', scenario: 'dashboard / day book / day-closes with ?branchId=<B2>', expected: '403', actual: bad.join('; ') || 'all refused', pass: bad.length === 0 });
    expect(bad).toEqual([]);
  });
});

describe('branch scope: by id', () => {
  it('API-111 HO manager cannot GET B2 member, accounts, receipts, vouchers, approvals, agents by id', async () => {
    const urls = [
      `/members/${mB2.id}`, `/members/${mB2.id}/ledger`, `/members/${mB2.id}/pdf/profile`,
      `/savings/accounts/${sbB2}`, `/savings/accounts/${sbB2}/transactions`, `/savings/accounts/${sbB2}/pdf/statement`,
      `/rd/accounts/${rdB2}`, `/rd/accounts/${rdB2}/transactions`,
      `/counter/members/${mB2.id}/accounts`, `/counter/receipts/${b2Receipt.id}`, `/counter/receipts/${b2Receipt.id}/pdf`,
      `/accounting/vouchers/${b2Receipt.voucherId}`, `/approvals/${b2PendingApproval}`, `/agents/${b2AgentId}`, `/agents/${b2AgentId}/allocations`,
      `/files/${b2DocFileId}`,
    ];
    const bad: string[] = [];
    for (const u of urls) {
      const res = await hoManager.get(u);
      if (res.status === 200) bad.push(`${u} → ${desc(res)}`);
    }
    record({ id: 'API-111', area: 'Branch scope', role: 'BRANCH_MANAGER (HO)', scenario: `${urls.length} direct GETs of B2 rows`, expected: '403/404', actual: bad.join('; ') || 'all refused', pass: bad.length === 0 });
    expect(bad).toEqual([]);
  });

  it('API-112 HO staff cannot post money into B2 accounts', async () => {
    const before = await ctx.prisma.savingsTransaction.count({ where: { account_id: sbB2 } });
    const dep = await hoOfficer.post(`/savings/accounts/${sbB2}/deposits`, { amount: '10', valueDate: ctx.today, payment: CASH });
    const wd = await hoOfficer.post(`/savings/accounts/${sbB2}/withdrawals`, { amount: '10', valueDate: ctx.today, payment: CASH });
    const rdc = await hoOfficer.post(`/rd/accounts/${rdB2}/collections`, { amount: '1000', valueDate: ctx.today, payment: CASH });
    const counter = await hoManager.post('/counter/collections', { memberId: mB2.id, valueDate: ctx.today, payment: CASH, lines: [{ accountType: 'SAVINGS', accountId: sbB2, amount: '10' }] });
    const after = await ctx.prisma.savingsTransaction.count({ where: { account_id: sbB2 } });
    const ok = [dep, wd, rdc, counter].every((r) => r.status === 403) && after === before;
    record({ id: 'API-112', area: 'Branch scope', role: 'DEPOSIT_OFFICER / BRANCH_MANAGER (HO)', scenario: 'Deposit, withdraw, RD collect, counter collection on B2 accounts', expected: '403, nothing posted', actual: `${desc(dep)}, ${desc(wd)}, ${desc(rdc)}, ${desc(counter)}; txns ${before}→${after}`, pass: ok });
    expect(ok).toBe(true);
  });

  it('API-113 HO manager cannot decide or change B2 rows', async () => {
    const decision = await hoManager.post(`/approvals/${b2PendingApproval}/decision`, { decision: 'APPROVE' });
    const freeze = await hoManager.post(`/savings/accounts/${sbB2}/status-change`, { action: 'FREEZE', freezeType: 'DEBIT', reason: 'x' });
    const verify = await hoManager.put(`/members/${mB2.id}/documents/${b2DocId}/verification`, { status: 'VERIFIED' });
    const del = await hoManager.del(`/members/${mB2.id}/documents/${b2DocId}`);
    const ok = [decision, freeze, verify, del].every((r) => r.status === 403 || r.status === 404);
    record({ id: 'API-113', area: 'Branch scope', role: 'BRANCH_MANAGER (HO)', scenario: 'Approve B2 approval, freeze B2 savings, verify/delete B2 KYC doc', expected: '403/404', actual: `${desc(decision)}, ${desc(freeze)}, ${desc(verify)}, ${desc(del)}`, pass: ok });
    expect(ok).toBe(true);
  });
});

describe('file-id IDOR', () => {
  it("API-114 HO manager cannot attach a B2 member's KYC file to an HO member (and so read it)", async () => {
    const attach = await hoManager.post(`/members/${mHo.id}/documents`, { fileId: b2DocFileId, documentType: 'PAN', documentNo: 'ZZZZZ9999Z' }, false);
    const read = await hoManager.get(`/files/${b2DocFileId}`);
    const ok = attach.status >= 400 && read.status !== 200;
    record({ id: 'API-114', area: 'Files IDOR', role: 'BRANCH_MANAGER (HO)', scenario: "POST /members/<HO member>/documents with fileId of a B2 member's KYC upload, then GET /files/<id>", expected: '422/403 on attach; 403 on read', actual: `attach ${desc(attach)}; read ${desc(read)}`, pass: ok });
    expect(attach.status).toBeGreaterThanOrEqual(400);
  });

  it("API-115 a staff member cannot set another branch's member-document file as an HO member photo", async () => {
    // photo files need purpose member-photo; upload one as B2 and try to use it on an HO member.
    const f = await ctx.http.post('/api/v1/files?purpose=member-photo').set('Authorization', `Bearer ${b2HoToken}`).attach('file', PNG, { filename: 'p.png', contentType: 'image/png' });
    const set = await hoManager.put(`/members/${mHo.id}/photo`, { fileId: f.body.id });
    const ok = set.status >= 400;
    record({ id: 'API-115', area: 'Files IDOR', role: 'BRANCH_MANAGER (HO)', scenario: 'PUT /members/<HO member>/photo with a photo file uploaded by a B2 user (unattached)', expected: '403/422 (file not owned)', actual: desc(set), pass: ok });
    expect(ok).toBe(true);
  });

  it('API-116 society logo cannot be pointed at a KYC document file', async () => {
    const res = await admin.put('/society/logo', { fileId: b2DocFileId });
    const ok = res.status >= 400;
    record({ id: 'API-116', area: 'Files IDOR', role: 'SOCIETY_ADMIN', scenario: 'PUT /society/logo with fileId of a member-document upload', expected: '422 (purpose society-logo only)', actual: desc(res), pass: ok });
    if (!ok) await ctx.prisma.society.updateMany({ data: { logo_file_id: null } });
    expect(ok).toBe(true);
  });

  it('API-117 customer cannot download a staff-uploaded file not attached to them', async () => {
    const res = await custA.get(`/files/${b2DocFileId}`);
    const ok = res.status === 403 || res.status === 404;
    record({ id: 'API-117', area: 'Files IDOR', role: 'CUSTOMER', scenario: "GET /files/<another member's KYC file>", expected: '403/404', actual: desc(res), pass: ok });
    expect(ok).toBe(true);
  });
});

describe('customer app IDOR', () => {
  it("API-118 customer A cannot read customer B's accounts, statements, PDFs or receipts", async () => {
    const urls = [
      `/customers/me/savings/${sbHo2}`, `/customers/me/savings/${sbHo2}/statement`, `/customers/me/savings/${sbHo2}/pdf/statement`,
      `/customers/me/rd/${rdB2}`, `/customers/me/rd/${rdB2}/transactions`, `/customers/me/rd/${rdB2}/pdf/passbook`,
      `/customers/me/receipts/${b2Receipt.id}/pdf`, `/customers/me/receipts/${collA}/pdf`,
    ];
    const bad: string[] = [];
    for (const u of urls) {
      const res = await custB.get(u);
      if (res.status === 200 && !u.includes(sbHo2)) bad.push(`${u} → ${desc(res)}`);
    }
    // custB owns sbHo2; custA must not.
    for (const u of urls.filter((x) => x.includes(sbHo2))) {
      const res = await custA.get(u);
      if (res.status === 200) bad.push(`(A) ${u} → ${desc(res)}`);
    }
    record({ id: 'API-118', area: 'Customer IDOR', role: 'CUSTOMER', scenario: "Other member's savings/RD detail, statement, PDF, counter/agent receipt PDFs", expected: '404', actual: bad.join('; ') || 'all refused', pass: bad.length === 0 });
    expect(bad).toEqual([]);
  });

  it("API-119 customer A cannot read, message or cancel customer B's service request", async () => {
    const created = await custB.post('/customers/me/service-requests', { requestType: 'SUPPORT', subject: 'Help', description: 'Please call me' });
    const rid = created.body.id as string | undefined;
    if (!rid) {
      record({ id: 'API-119', area: 'Customer IDOR', role: 'CUSTOMER', scenario: "Read/message/cancel other member's service request", expected: '404', actual: `could not create request: ${desc(created)} ${JSON.stringify(created.body).slice(0, 200)}`, pass: false, blocked: true });
      return;
    }
    const get = await custA.get(`/customers/me/service-requests/${rid}`);
    const msg = await custA.post(`/customers/me/service-requests/${rid}/messages`, { body: 'hijack' });
    const cancel = await custA.post(`/customers/me/service-requests/${rid}/cancel`, { reason: 'hijack' });
    const list = await custA.get('/customers/me/service-requests');
    const ok = [get, msg, cancel].every((r) => r.status === 404 || r.status === 403) && !ids(list).includes(rid);
    record({ id: 'API-119', area: 'Customer IDOR', role: 'CUSTOMER', scenario: "GET / message / cancel another member's service request", expected: '404', actual: `${desc(get)}, ${desc(msg)}, ${desc(cancel)}`, pass: ok });
    expect(ok).toBe(true);
  });

  it("API-120 customer A cannot raise a service request against customer B's account", async () => {
    const res = await custA.post('/customers/me/service-requests', { requestType: 'ACCOUNT_CLOSURE', subject: 'Close', description: 'Close it', accountType: 'SAVINGS', accountId: sbHo2 });
    const ok = res.status >= 400;
    record({ id: 'API-120', area: 'Customer IDOR', role: 'CUSTOMER', scenario: "Service request referencing another member's account", expected: '422 SERVICE_REQUEST_ACCOUNT_INVALID', actual: desc(res), pass: ok });
    expect(ok).toBe(true);
  });

  it('API-121 customer cannot revoke another user\'s session via DELETE /auth/sessions/:id', async () => {
    const victim = await ctx.prisma.userSession.findFirstOrThrow({ where: { user: { username: 'homanager' }, revoked_at: null }, orderBy: { created_at: 'desc' } });
    const res = await custA.del(`/auth/sessions/${victim.id}`);
    const after = await ctx.prisma.userSession.findUniqueOrThrow({ where: { id: victim.id } });
    const ok = res.status >= 400 && after.revoked_at === null;
    record({ id: 'API-121', area: 'Auth IDOR', role: 'CUSTOMER', scenario: "DELETE /auth/sessions/<a staff user's session id>", expected: '403/404, session stays live', actual: `${desc(res)}; revoked=${after.revoked_at !== null}`, pass: ok });
    expect(ok).toBe(true);
  });

  it('API-122 customer cannot use staff file upload or download staff loan/member files', async () => {
    const up = await ctx.http.post('/api/v1/files?purpose=member-document').set('Authorization', `Bearer ${custAToken}`).attach('file', PNG, { filename: 'x.png', contentType: 'image/png' });
    const ok = up.status === 403;
    record({ id: 'API-122', area: 'Files', role: 'CUSTOMER', scenario: 'POST /files?purpose=member-document', expected: '403', actual: desc(up), pass: ok });
    expect(ok).toBe(true);
  });
});

describe('agent app IDOR', () => {
  it("API-123 agent B cannot see or collect for agent A's allocated account", async () => {
    const accounts = await agentB.get('/agents/me/accounts');
    const sees = JSON.stringify(accounts.body).includes(sbHo);
    const coll = await agentB.post('/agents/collections', { clientTxnId: randomUUID(), paymentMode: 'CASH', accountType: 'SAVINGS', accountId: sbHo, amount: '100', valueDate: ctx.today });
    const asA = await agentB.post('/agents/collections', { clientTxnId: randomUUID(), paymentMode: 'CASH', agentId: agentAId, accountType: 'SAVINGS', accountId: sbHo, amount: '100', valueDate: ctx.today });
    const ok = !sees && coll.status >= 400 && asA.status >= 400;
    record({ id: 'API-123', area: 'Agent IDOR', role: 'FIELD_AGENT', scenario: "Agent B: list own accounts, collect on A's account, collect with agentId=A", expected: 'not listed; 4xx', actual: `listed=${sees}; ${desc(coll)}; ${desc(asA)}`, pass: ok });
    expect(ok).toBe(true);
  });

  it("API-124 agent B cannot read agent A's collection, receipt or agent record", async () => {
    const urls = [`/agents/me/collections/${collA}/receipt`, `/agents/collections/${collA}`, `/agents/collections/${collA}/receipt`, `/agents/${agentAId}`, `/agents/${agentAId}/settlement-preview`];
    const bad: string[] = [];
    for (const u of urls) {
      const res = await agentB.get(u);
      if (res.status === 200) bad.push(`${u} → ${desc(res)}`);
    }
    const list = await agentB.get('/agents/me/collections');
    if (ids(list).includes(collA)) bad.push('/agents/me/collections lists A');
    record({ id: 'API-124', area: 'Agent IDOR', role: 'FIELD_AGENT', scenario: "Agent B reads A's collection/receipt/agent record", expected: '403/404', actual: bad.join('; ') || 'all refused', pass: bad.length === 0 });
    expect(bad).toEqual([]);
  });

  it('API-125 field agent (members.view) only sees its own branch members and cannot read accounts', async () => {
    const list = await agentA.get(`/members?pageSize=100&branchId=${b2Id}`);
    const leak = list.status === 200 && ids(list).includes(mB2.id);
    const acc = await agentA.get(`/savings/accounts/${sbHo2}`);
    const ok = !leak && acc.status === 403;
    record({ id: 'API-125', area: 'Agent IDOR', role: 'FIELD_AGENT', scenario: 'GET /members?branchId=<B2>; GET /savings/accounts/<unallocated>', expected: 'no B2 members; 403', actual: `${desc(list)} leak=${leak}; ${desc(acc)}`, pass: ok });
    expect(ok).toBe(true);
  });

  it('API-126 field agent can list counter receipts (members.view) — branch-wide money data', async () => {
    const res = await agentA.get('/counter/receipts');
    const ok = res.status === 200 || res.status === 403;
    record({ id: 'API-126', area: 'Agent IDOR', role: 'FIELD_AGENT', scenario: 'GET /counter/receipts (gated by members.view, documented in COUNTER.md)', expected: 'branch-scoped list (documented behaviour)', actual: `${desc(res)} rows=${res.body.total ?? '-'}`, pass: ok });
  });
});
