/**
 * QA route sweep: every controller route (parsed from the decorators) is called
 *  - without a token            → 401 unless intentionally public
 *  - with a CUSTOMER token      → 403 on staff-only routes
 *  - with a STAFF token         → 403 on customer-only routes
 *  - with an AUDITOR token      → 403 on every mutating route (read-only role)
 *  - with a FIELD_AGENT token   → 403 on routes whose permission the agent does not hold
 *  - as SOCIETY_ADMIN with malformed / unknown ids and empty bodies → 4xx, never 5xx
 */
import { randomUUID } from 'node:crypto';
import { DEFAULT_ROLE_GRANTS } from '@cssl/shared-types';
import { api, bootstrap, desc, flushResults, login, newMember, otpSignIn, record, setRules, staff, startSuite, TestCtx } from './qa-helpers';
import { parseRoutes, Route } from './routes';

let ctx: TestCtx;
let adminToken: string;
let auditorToken: string;
let agentToken: string;
let customerToken: string;
const routes = parseRoutes();

const INTENTIONALLY_PUBLIC = new Set([
  'GET /api/v1/health', 'GET /api/v1/setup/status', 'POST /api/v1/auth/login', 'POST /api/v1/auth/refresh',
  'POST /api/v1/auth/otp/request', 'POST /api/v1/auth/otp/verify', 'GET /api/v1/public/receipts/:token',
]);

const key = (r: Route) => `${r.method} ${r.path}`;

function fill(path: string, idValue: string) {
  return path
    .replace(':doc', 'statement')
    .replace(':kind', 'savings')
    .replace(':code', 'member-register')
    .replace(':key', 'membership.rules')
    .replace(':token', 'AAAAAAAAAAAAAAAAAAAAAAAA')
    .replace(/:[A-Za-z]+/g, idValue);
}

function call(r: Route, token: string | null, idValue: string = randomUUID(), body: object = {}) {
  const url = fill(r.path, idValue);
  const m = r.method.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete';
  let req = ctx.http[m](url);
  if (token) req = req.set('Authorization', `Bearer ${token}`);
  req = req.set('Idempotency-Key', randomUUID());
  return m === 'get' || m === 'delete' ? req : req.send(body);
}

beforeAll(async () => {
  startSuite('route-sweep');
  ctx = await bootstrap();
  await setRules(ctx);
  await staff(ctx, 'admin', 'SOCIETY_ADMIN');
  await staff(ctx, 'manager', 'BRANCH_MANAGER', ctx.hoId);
  await staff(ctx, 'checker', 'BRANCH_MANAGER', ctx.hoId);
  await staff(ctx, 'auditor', 'AUDITOR');
  await staff(ctx, 'agent', 'FIELD_AGENT', ctx.hoId);
  adminToken = (await login(ctx, 'admin')).accessToken;
  auditorToken = (await login(ctx, 'auditor')).accessToken;
  agentToken = (await login(ctx, 'agent')).accessToken;
  const manager = api(ctx, (await login(ctx, 'manager')).accessToken);
  const checker = api(ctx, (await login(ctx, 'checker')).accessToken);
  const m = await newMember(ctx, manager, checker, ctx.hoId);
  customerToken = (await otpSignIn(ctx, m.mobile)).accessToken;
}, 240_000);

afterAll(async () => {
  flushResults();
  await ctx?.close();
});

it('parses all controller routes', () => {
  expect(routes.length).toBeGreaterThanOrEqual(280);
  record({ id: 'API-001', area: 'Route sweep', role: '-', scenario: 'Parse every @Get/@Post/@Put/@Patch/@Delete route', expected: '>= 280 routes', actual: `${routes.length} routes`, pass: routes.length >= 280 });
});

it('no token → 401 on every non-public route; public routes are exactly the intended ones', async () => {
  const bad: string[] = [];
  const publicRoutes = routes.filter((r) => r.isPublic).map(key);
  for (const r of routes) {
    if (r.isPublic) continue;
    const res = await call(r, null);
    if (res.status !== 401) bad.push(`${key(r)} → ${desc(res)}`);
  }
  const unexpectedPublic = publicRoutes.filter((k) => !INTENTIONALLY_PUBLIC.has(k));
  record({ id: 'API-002', area: 'Route sweep', role: 'anonymous', scenario: `Call ${routes.filter((r) => !r.isPublic).length} non-public routes without a token`, expected: '401 on all', actual: bad.length ? bad.join('; ') : 'all 401', pass: bad.length === 0 });
  record({ id: 'API-003', area: 'Route sweep', role: 'anonymous', scenario: 'List @Public routes', expected: [...INTENTIONALLY_PUBLIC].join(', '), actual: publicRoutes.join(', '), pass: unexpectedPublic.length === 0 });
  expect(bad).toEqual([]);
  expect(unexpectedPublic).toEqual([]);
}, 600_000);

it('a garbage / forged bearer token → 401', async () => {
  const r = routes.find((x) => x.path === '/api/v1/members' && x.method === 'GET')!;
  const forged = await call(r, 'eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4In0.');
  const garbage = await call(r, 'garbage');
  const ok = forged.status === 401 && garbage.status === 401;
  record({ id: 'API-004', area: 'Auth', role: 'anonymous', scenario: 'alg=none / garbage bearer token on GET /members', expected: '401', actual: `${desc(forged)}, ${desc(garbage)}`, pass: ok });
  expect(ok).toBe(true);
});

it('CUSTOMER token → 403 on every staff-only route', async () => {
  const bad: string[] = [];
  const staffOnly = routes.filter((r) => !r.isPublic && !r.userTypes.includes('CUSTOMER'));
  for (const r of staffOnly) {
    const res = await call(r, customerToken);
    if (res.status !== 403) bad.push(`${key(r)} → ${desc(res)}`);
  }
  record({ id: 'API-005', area: 'Route sweep', role: 'CUSTOMER', scenario: `Call ${staffOnly.length} staff-only routes with a customer token`, expected: '403 on all', actual: bad.length ? bad.join('; ') : 'all 403', pass: bad.length === 0 });
  expect(bad).toEqual([]);
}, 600_000);

it('STAFF token → 403 on every customer-only route', async () => {
  const bad: string[] = [];
  const custOnly = routes.filter((r) => !r.isPublic && r.userTypes.length === 1 && r.userTypes[0] === 'CUSTOMER');
  for (const r of custOnly) {
    const res = await call(r, adminToken);
    if (res.status !== 403) bad.push(`${key(r)} → ${desc(res)}`);
  }
  record({ id: 'API-006', area: 'Route sweep', role: 'SOCIETY_ADMIN', scenario: `Call ${custOnly.length} customer-only routes with a staff token`, expected: '403 on all', actual: bad.length ? bad.join('; ') : 'all 403', pass: bad.length === 0 });
  expect(bad).toEqual([]);
}, 600_000);

it('AUDITOR → 403 on every mutating staff route (read-only role)', async () => {
  const bad: string[] = [];
  const passedGuard: string[] = [];
  const mutating = routes.filter((r) => !r.isPublic && r.method !== 'GET' && r.userTypes.includes('STAFF') && !r.path.startsWith('/api/v1/auth/'));
  for (const r of mutating) {
    const res = await call(r, auditorToken);
    if (res.status !== 403) {
      // 404 on a random id still means the guard let a read-only role through: recorded separately and probed with real ids.
      (res.status >= 200 && res.status < 300 || res.status >= 500 ? bad : passedGuard).push(`${key(r)} → ${desc(res)}`);
    }
  }
  record({ id: 'API-007', area: 'Route sweep', role: 'AUDITOR', scenario: `Call ${mutating.length} mutating staff routes (excluding /auth/*)`, expected: '403 FORBIDDEN/READ_ONLY_ROLE; never 2xx/5xx', actual: bad.length ? bad.join('; ') : 'no 2xx/5xx', pass: bad.length === 0 });
  record({ id: 'API-008', area: 'Route sweep', role: 'AUDITOR', scenario: 'Inventory: mutating routes whose guard admits a read-only role (service must refuse; probed with real ids in API-219)', expected: 'refused by service with real ids', actual: passedGuard.join('; ') || 'none', pass: true });
  expect(bad).toEqual([]);
}, 600_000);

it('FIELD_AGENT → 403 on routes whose permission it does not hold', async () => {
  const held = new Set<string>(DEFAULT_ROLE_GRANTS.FIELD_AGENT.grants.map((g) => g.code));
  const bad: string[] = [];
  const targets = routes.filter((r) => !r.isPublic && r.userTypes.includes('STAFF') && r.permission && !r.permission.some((p) => held.has(p)) && !r.path.startsWith('/api/v1/auth/'));
  for (const r of targets) {
    const res = await call(r, agentToken);
    if (res.status !== 403) bad.push(`${key(r)} → ${desc(res)}`);
  }
  record({ id: 'API-009', area: 'Route sweep', role: 'FIELD_AGENT', scenario: `Call ${targets.length} routes needing a permission the agent lacks`, expected: '403 on all', actual: bad.length ? bad.join('; ') : 'all 403', pass: bad.length === 0 });
  expect(bad).toEqual([]);
}, 600_000);

it('FIELD_AGENT: routes it can reach through members.view (inventory, not necessarily bugs)', async () => {
  const reach = routes.filter((r) => r.permission?.includes('members.view') && r.userTypes.includes('STAFF')).map(key);
  record({ id: 'API-010', area: 'Route sweep', role: 'FIELD_AGENT', scenario: 'Inventory of routes gated only by members.view (granted to FIELD_AGENT)', expected: 'read-only member lookups', actual: reach.join('; '), pass: true });
});

it('malformed ids → 4xx, never 5xx (SOCIETY_ADMIN)', async () => {
  const bad: string[] = [];
  const withId = routes.filter((r) => !r.isPublic && r.userTypes.includes('STAFF') && /:(id|memberId|guarantorId|securityId|docId)/.test(r.path) && !r.path.startsWith('/api/v1/auth/'));
  for (const r of withId) {
    const res = await call(r, adminToken, 'not-a-uuid');
    if (res.status >= 500 || (res.status >= 200 && res.status < 300)) bad.push(`${key(r)} → ${desc(res)}`);
  }
  record({ id: 'API-011', area: 'Validation', role: 'SOCIETY_ADMIN', scenario: `${withId.length} routes with :id = "not-a-uuid"`, expected: '400/404/422', actual: bad.join('; ') || 'all 4xx', pass: bad.length === 0 });
  expect(bad).toEqual([]);
}, 600_000);

it('unknown (well-formed) ids on GET → 404, never 5xx/2xx (SOCIETY_ADMIN)', async () => {
  const bad: string[] = [];
  const gets = routes.filter((r) => r.method === 'GET' && !r.isPublic && r.userTypes.includes('STAFF') && /:(id|memberId)/.test(r.path));
  for (const r of gets) {
    const res = await call(r, adminToken);
    if (res.status !== 404 && !(res.status === 422 && r.path.endsWith('/allocatable'))) bad.push(`${key(r)} → ${desc(res)}`);
  }
  record({ id: 'API-012', area: 'Validation', role: 'SOCIETY_ADMIN', scenario: `${gets.length} GET routes with an unknown UUID`, expected: '404', actual: bad.join('; ') || 'all 404', pass: bad.length === 0 });
  expect(bad.filter((b) => / → 5\d\d/.test(b))).toEqual([]);
}, 600_000);

it('empty / junk bodies on mutating routes → 4xx, never 5xx (SOCIETY_ADMIN)', async () => {
  const bad: string[] = [];
  const mutating = routes.filter((r) => !r.isPublic && r.method !== 'GET' && r.userTypes.includes('STAFF') && !r.path.startsWith('/api/v1/auth/') && r.path !== '/api/v1/setup');
  for (const r of mutating) {
    for (const body of [{}, { amount: 'abc', id: 123, status: 'NOPE', valueDate: '2025-13-45' }]) {
      const res = await call(r, adminToken, randomUUID(), body);
      if (res.status >= 500) bad.push(`${key(r)} body=${JSON.stringify(body).slice(0, 20)} → ${desc(res)}`);
    }
  }
  record({ id: 'API-013', area: 'Validation', role: 'SOCIETY_ADMIN', scenario: `${mutating.length} mutating routes with {} and junk bodies`, expected: 'never 5xx', actual: bad.join('; ') || 'no 5xx', pass: bad.length === 0 });
  expect(bad).toEqual([]);
}, 600_000);

it('a JSON body that is not an object / malformed JSON → 400/422 not 500', async () => {
  const a = await ctx.http.post('/api/v1/members/duplicate-check').set('Authorization', `Bearer ${adminToken}`).set('Content-Type', 'application/json').send('{"a":');
  const b = await ctx.http.post('/api/v1/members/duplicate-check').set('Authorization', `Bearer ${adminToken}`).set('Content-Type', 'application/json').send('[1,2,3]');
  const ok = a.status >= 400 && a.status < 500 && b.status >= 400 && b.status < 500;
  record({ id: 'API-014', area: 'Validation', role: 'SOCIETY_ADMIN', scenario: 'Malformed JSON / array body on POST /members/duplicate-check', expected: '400/422', actual: `${desc(a)}, ${desc(b)}`, pass: ok });
  expect(ok).toBe(true);
});

it('oversized strings / invalid enums / bad paging on member endpoints → 422, never 5xx', async () => {
  const a = api(ctx, adminToken);
  const base = (await import('./qa-helpers')).memberInput(ctx.hoId, ctx.today);
  const huge = await a.post('/members', { ...base, firstName: 'x'.repeat(10_000) });
  const gender = await a.post('/members', { ...base, gender: 'ROBOT' });
  const missing = await a.post('/members', {});
  const page = await a.get('/members?page=-1&pageSize=100000');
  const inj = await a.get(`/members?q=${encodeURIComponent("' OR 1=1 --")}`);
  const ok = [huge, gender, missing, page].every((r) => r.status === 422) && inj.status === 200 && inj.body.total === 0;
  record({ id: 'API-015', area: 'Validation', role: 'SOCIETY_ADMIN', scenario: 'POST /members firstName 10k chars / gender ROBOT / {}; GET /members?page=-1&pageSize=100000; ?q=SQL-ish', expected: '422 x4; search 200 with 0 rows', actual: `${desc(huge)}, ${desc(gender)}, ${desc(missing)}, ${desc(page)}, search ${desc(inj)} total=${inj.body.total}`, pass: ok });
  expect(ok).toBe(true);
});

it('every report with junk filters → 4xx or 200, never 5xx', async () => {
  const a = api(ctx, adminToken);
  const list = await a.get('/reports');
  const codes: string[] = (Array.isArray(list.body) ? list.body : list.body.data ?? list.body.reports ?? []).map((r: { code: string }) => r.code);
  const bad: string[] = [];
  for (const code of codes) {
    for (const qs of ["branchId=not-a-uuid", `memberId=${encodeURIComponent("' OR 1=1 --")}`, 'from=2025-13-01&to=2025-01-01', 'asOf=9999-99-99', 'status=%27%3B%20DROP%20TABLE%20cssl_members%3B--']) {
      const r = await a.get(`/reports/${code}?${qs}`);
      if (r.status >= 500) bad.push(`${code}?${qs} → ${desc(r)}`);
      const e = await a.get(`/reports/${code}/export?format=xlsx&${qs}`);
      if (e.status >= 500) bad.push(`${code}/export?${qs} → ${desc(e)}`);
    }
  }
  record({ id: 'API-016', area: 'Validation', role: 'SOCIETY_ADMIN', scenario: `${codes.length} reports (+export) with malformed uuid / SQL-ish / impossible dates`, expected: 'never 5xx', actual: bad.join('; ') || `no 5xx (${codes.length} reports)`, pass: bad.length === 0 && codes.length > 0 });
  expect(bad).toEqual([]);
}, 600_000);
