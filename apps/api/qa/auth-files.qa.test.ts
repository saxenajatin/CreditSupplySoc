/**
 * QA: authentication (lockout incl. concurrent guesses, refresh rotation / reuse, logout, disabled users, role
 * removal, password reset, CSRF header on cookie refresh, OTP brute force incl. concurrent guesses, OTP reuse)
 * and the files module (MIME / magic bytes / size / purpose / ownership).
 */
import { randomUUID } from 'node:crypto';
import {
  Api, api, bootstrap, desc, flushResults, login, newMember, PASSWORD, record, setRules, sha256, staff, startSuite, TestCtx,
} from './qa-helpers';

let ctx: TestCtx;
let admin: Api;
let manager: Api;
let checker: Api;
let member: { id: string; mobile: string };
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
const loginRaw = (username: string, password: string, clientApp = 'agent-mobile') =>
  ctx.http.post('/api/v1/auth/login').send({ username, password, clientApp });

beforeAll(async () => {
  startSuite('auth-files');
  ctx = await bootstrap();
  await setRules(ctx);
  await staff(ctx, 'admin', 'SOCIETY_ADMIN');
  await staff(ctx, 'manager', 'BRANCH_MANAGER', ctx.hoId);
  await staff(ctx, 'checker', 'BRANCH_MANAGER', ctx.hoId);
  admin = api(ctx, (await login(ctx, 'admin')).accessToken);
  manager = api(ctx, (await login(ctx, 'manager')).accessToken);
  checker = api(ctx, (await login(ctx, 'checker')).accessToken);
  member = await newMember(ctx, manager, checker, ctx.hoId);
}, 240_000);

afterAll(async () => {
  flushResults();
  await ctx?.close();
});

describe('password login', () => {
  it('API-301 sequential wrong passwords lock the account; the right password is then refused', async () => {
    await staff(ctx, 'seq', 'ACCOUNTANT');
    const codes: string[] = [];
    for (let i = 0; i < 5; i++) codes.push((await loginRaw('seq', 'bad')).body.code);
    const right = await loginRaw('seq', PASSWORD);
    const ok = codes[4] === 'ACCOUNT_LOCKED' && right.body.code === 'ACCOUNT_LOCKED';
    record({ id: 'API-301', area: 'Auth', role: 'ACCOUNTANT', scenario: '5 sequential wrong passwords, then the right one', expected: 'ACCOUNT_LOCKED', actual: `${codes.join(',')}; right → ${desc(right)}`, pass: ok });
    expect(ok).toBe(true);
  });

  it('API-302 concurrent wrong passwords still lock the account (no lost updates)', async () => {
    await staff(ctx, 'par', 'ACCOUNTANT');
    const rs = await Promise.all(Array.from({ length: 20 }, () => loginRaw('par', 'bad-guess')));
    const user = await ctx.prisma.user.findUniqueOrThrow({ where: { username: 'par' } });
    const right = await loginRaw('par', PASSWORD);
    const locked = !!user.locked_until && user.locked_until > new Date();
    const ok = locked && right.body.code === 'ACCOUNT_LOCKED';
    record({ id: 'API-302', area: 'Auth/Concurrency', role: 'ACCOUNTANT', scenario: '20 parallel wrong passwords (policy: lock after 5), then the right password', expected: 'account locked; right password refused with ACCOUNT_LOCKED', actual: `codes ${[...new Set(rs.map((r) => r.body.code))].join('/')}; failed_login_count=${user.failed_login_count}; locked_until=${user.locked_until?.toISOString() ?? null}; right → ${desc(right)}`, pass: ok });
    expect(ok).toBe(true);
  });

  it('API-303 unknown user and wrong password give the same answer (no enumeration)', async () => {
    await staff(ctx, 'enum1', 'ACCOUNTANT');
    const a = await loginRaw('enum1', 'wrong');
    const b = await loginRaw('nobody-here', 'wrong');
    const ok = a.status === b.status && a.body.code === b.body.code;
    record({ id: 'API-303', area: 'Auth', role: 'anonymous', scenario: 'Wrong password vs unknown username', expected: 'identical 401 INVALID_CREDENTIALS', actual: `${desc(a)} vs ${desc(b)}`, pass: ok });
    expect(ok).toBe(true);
  });

  it('API-304 a disabled user\'s live access token and refresh token stop working', async () => {
    const u = await staff(ctx, 'dis', 'ACCOUNTANT');
    const s = await login(ctx, 'dis');
    await ctx.prisma.user.update({ where: { id: u.id }, data: { status: 'DISABLED' } });
    const me = await api(ctx, s.accessToken).get('/auth/me');
    const ref = await ctx.http.post('/api/v1/auth/refresh').send({ refreshToken: s.refreshToken });
    const ok = me.status === 401 && ref.status === 401;
    record({ id: 'API-304', area: 'Auth', role: 'ACCOUNTANT (disabled)', scenario: 'Disable user, then use existing access and refresh tokens', expected: '401 / 401', actual: `${desc(me)}, ${desc(ref)}`, pass: ok });
    expect(ok).toBe(true);
  });

  it('API-305 removing a role takes effect on the existing token immediately', async () => {
    const u = await staff(ctx, 'rolex', 'ACCOUNTANT');
    const s = await login(ctx, 'rolex');
    const before = await api(ctx, s.accessToken).get('/accounting/vouchers');
    await ctx.prisma.userRole.deleteMany({ where: { user_id: u.id } });
    const after = await api(ctx, s.accessToken).get('/accounting/vouchers');
    const ok = before.status === 200 && after.status === 403;
    record({ id: 'API-305', area: 'Auth', role: 'ACCOUNTANT', scenario: 'Remove role, reuse access token on GET /accounting/vouchers', expected: '200 then 403', actual: `${desc(before)} → ${desc(after)}`, pass: ok });
    expect(ok).toBe(true);
  });

  it('API-306 admin password reset revokes the user\'s existing sessions', async () => {
    const u = await staff(ctx, 'resetme', 'ACCOUNTANT');
    const s = await login(ctx, 'resetme');
    const reset = await admin.post(`/users/${u.id}/reset-password`, {}, false);
    const me = await api(ctx, s.accessToken).get('/auth/me');
    const ref = await ctx.http.post('/api/v1/auth/refresh').send({ refreshToken: s.refreshToken });
    const ok = reset.status < 300 && me.status === 401 && ref.status === 401;
    record({ id: 'API-306', area: 'Auth', role: 'SOCIETY_ADMIN → ACCOUNTANT', scenario: 'Reset password, then old access/refresh tokens', expected: '401 / 401', actual: `reset ${desc(reset)}; ${desc(me)}, ${desc(ref)}`, pass: ok });
    expect(ok).toBe(true);
  });

  it('API-307 change-password with a wrong current password is refused', async () => {
    await staff(ctx, 'chg', 'ACCOUNTANT');
    const s = await login(ctx, 'chg');
    const res = await api(ctx, s.accessToken).post('/auth/change-password', { currentPassword: 'nope', newPassword: 'N3w#Secure-Pass' }, false);
    const ok = res.status === 401 || res.status === 422 || res.status === 403;
    record({ id: 'API-307', area: 'Auth', role: 'ACCOUNTANT', scenario: 'POST /auth/change-password with wrong currentPassword', expected: '4xx', actual: desc(res), pass: ok });
    expect(ok).toBe(true);
  });
});

describe('refresh tokens', () => {
  it('API-308 rotation: an old token replayed after its successor was used revokes the session', async () => {
    await staff(ctx, 'rot', 'ACCOUNTANT');
    const s = await login(ctx, 'rot');
    const r1 = await ctx.http.post('/api/v1/auth/refresh').send({ refreshToken: s.refreshToken });
    const r2 = await ctx.http.post('/api/v1/auth/refresh').send({ refreshToken: r1.body.refreshToken });
    const reuse = await ctx.http.post('/api/v1/auth/refresh').send({ refreshToken: s.refreshToken });
    const after = await ctx.http.post('/api/v1/auth/refresh').send({ refreshToken: r2.body.refreshToken });
    const ok = reuse.body.code === 'REFRESH_TOKEN_REUSED' && after.status === 401;
    record({ id: 'API-308', area: 'Auth', role: 'ACCOUNTANT', scenario: 'refresh → refresh → replay first token → use newest', expected: 'REFRESH_TOKEN_REUSED, then newest refused', actual: `${desc(reuse)}, ${desc(after)}`, pass: ok });
    expect(ok).toBe(true);
  });

  it('API-309 concurrent refreshes with one token issue at most one live successor', async () => {
    await staff(ctx, 'rotpar', 'ACCOUNTANT');
    const s = await login(ctx, 'rotpar');
    const rs = await Promise.all(Array.from({ length: 5 }, () => ctx.http.post('/api/v1/auth/refresh').send({ refreshToken: s.refreshToken })));
    const okTokens = rs.filter((r) => r.status === 200).map((r) => r.body.refreshToken as string);
    // Every issued token beyond the first must be unusable (session revoked) — or only one was issued.
    let usable = 0;
    for (const t of okTokens) if ((await ctx.http.post('/api/v1/auth/refresh').send({ refreshToken: t })).status === 200) usable++;
    const ok = usable <= 1 && rs.every((r) => r.status < 500);
    record({ id: 'API-309', area: 'Auth/Concurrency', role: 'ACCOUNTANT', scenario: '5 parallel refreshes with one refresh token', expected: '<= 1 usable successor, no 5xx', actual: `statuses ${rs.map((r) => r.status).join(',')}; usable successors ${usable}`, pass: ok });
    expect(ok).toBe(true);
  });

  it('API-310 logout invalidates the refresh token', async () => {
    await staff(ctx, 'out', 'ACCOUNTANT');
    const s = await login(ctx, 'out');
    await api(ctx, s.accessToken).post('/auth/logout', {}, false);
    const ref = await ctx.http.post('/api/v1/auth/refresh').send({ refreshToken: s.refreshToken });
    const ok = ref.status === 401;
    record({ id: 'API-310', area: 'Auth', role: 'ACCOUNTANT', scenario: 'Logout, then refresh with the old refresh token', expected: '401', actual: desc(ref), pass: ok });
    expect(ok).toBe(true);
  });

  it('API-311 cookie refresh requires the X-Requested-With header (CSRF)', async () => {
    await staff(ctx, 'web', 'ACCOUNTANT');
    const l = await loginRaw('web', PASSWORD, 'admin-web');
    const cookie = String(l.headers['set-cookie']).split(';')[0];
    const noHeader = await ctx.http.post('/api/v1/auth/refresh').set('Cookie', cookie).send({});
    const withHeader = await ctx.http.post('/api/v1/auth/refresh').set('Cookie', cookie).set('X-Requested-With', 'cssl-admin').send({});
    const ok = noHeader.status === 403 && withHeader.status === 200;
    record({ id: 'API-311', area: 'Auth', role: 'ACCOUNTANT (web)', scenario: 'Cookie refresh without / with X-Requested-With: cssl-admin', expected: '403 / 200', actual: `${desc(noHeader)}, ${desc(withHeader)}`, pass: ok });
    expect(ok).toBe(true);
  });

  it('API-312 garbage / empty refresh token → 401 (not 500)', async () => {
    const a = await ctx.http.post('/api/v1/auth/refresh').send({ refreshToken: 'x'.repeat(50) });
    const b = await ctx.http.post('/api/v1/auth/refresh').send({});
    const c = await ctx.http.post('/api/v1/auth/refresh').send({ refreshToken: 12345 });
    const ok = a.status === 401 && b.status === 401 && c.status >= 400 && c.status < 500;
    record({ id: 'API-312', area: 'Auth', role: 'anonymous', scenario: 'refresh with random / missing / numeric token', expected: '401 / 401 / 4xx', actual: `${desc(a)}, ${desc(b)}, ${desc(c)}`, pass: ok });
    expect(ok).toBe(true);
  });
});

describe('customer OTP', () => {
  const request = (mobile: string) => ctx.http.post('/api/v1/auth/otp/request').send({ mobile, purpose: 'CUSTOMER_LOGIN' });
  const verify = (mobile: string, code: string) => ctx.http.post('/api/v1/auth/otp/verify').send({ mobile, purpose: 'CUSTOMER_LOGIN', code, deviceId: 'qa', deviceName: 'QA' });
  const setCode = async (mobile: string) => {
    const c = await ctx.prisma.otpChallenge.findFirstOrThrow({ where: { mobile }, orderBy: { created_at: 'desc' } });
    await ctx.prisma.otpChallenge.update({ where: { id: c.id }, data: { code_hash: sha256(`${mobile}:123456`) } });
    return c.id;
  };

  it('API-313 five wrong codes exhaust the challenge; the right code is then refused', async () => {
    await request(member.mobile);
    await setCode(member.mobile);
    const codes: string[] = [];
    for (let i = 0; i < 5; i++) codes.push((await verify(member.mobile, '000000')).body.code);
    const right = await verify(member.mobile, '123456');
    const ok = codes.every((c) => c === 'OTP_INVALID') && right.body.code === 'OTP_TOO_MANY_ATTEMPTS';
    record({ id: 'API-313', area: 'Auth/OTP', role: 'CUSTOMER', scenario: '5 wrong OTPs then the right one', expected: 'OTP_INVALID x5, then OTP_TOO_MANY_ATTEMPTS', actual: `${codes.join(',')}; right → ${desc(right)}`, pass: ok });
    expect(ok).toBe(true);
  });

  it('API-314 concurrent wrong codes cannot exceed the 5-attempt budget', async () => {
    const m = await newMember(ctx, manager, checker, ctx.hoId);
    await request(m.mobile);
    const id = await setCode(m.mobile);
    const rs = await Promise.all(Array.from({ length: 30 }, (_, i) => verify(m.mobile, String(100000 + i))));
    const c = await ctx.prisma.otpChallenge.findUniqueOrThrow({ where: { id } });
    const evaluated = rs.filter((r) => r.body.code === 'OTP_INVALID').length;
    const ok = evaluated <= 5;
    record({ id: 'API-314', area: 'Auth/OTP/Concurrency', role: 'anonymous', scenario: '30 parallel wrong OTP guesses on one challenge (budget 5)', expected: '<= 5 guesses evaluated (rest OTP_TOO_MANY_ATTEMPTS)', actual: `${evaluated} evaluated as OTP_INVALID; attempts column=${c.attempts}`, pass: ok });
    expect(ok).toBe(true);
  });

  it('API-315 one OTP cannot be used twice concurrently', async () => {
    const m = await newMember(ctx, manager, checker, ctx.hoId);
    await request(m.mobile);
    await setCode(m.mobile);
    const rs = await Promise.all(Array.from({ length: 5 }, () => verify(m.mobile, '123456')));
    const wins = rs.filter((r) => r.status === 200).length;
    const ok = wins === 1;
    record({ id: 'API-315', area: 'Auth/OTP/Concurrency', role: 'CUSTOMER', scenario: '5 parallel verifies with the correct OTP', expected: 'exactly 1 session', actual: `${wins} sessions [${rs.map((r) => r.status).join(',')}]`, pass: ok });
    expect(ok).toBe(true);
  });

  it('API-316 OTP requests are rate limited per mobile and do not reveal membership', async () => {
    const m = await newMember(ctx, manager, checker, ctx.hoId);
    const rs = [];
    for (let i = 0; i < 6; i++) rs.push(await request(m.mobile));
    const nonMember = await request('9000000001');
    const ok = rs[5].status === 429 && nonMember.status === 200 && JSON.stringify(nonMember.body) === JSON.stringify(rs[0].body);
    record({ id: 'API-316', area: 'Auth/OTP', role: 'anonymous', scenario: '6 OTP requests for one mobile in 15 min; request for a non-member mobile', expected: '6th → 429; non-member gets the same 200 body', actual: `${rs.map((r) => r.status).join(',')}; non-member ${desc(nonMember)}`, pass: ok });
    expect(ok).toBe(true);
  });

  it('API-317 a non-member mobile with a correct OTP gets no session', async () => {
    const mobile = '9000000002';
    await request(mobile);
    await setCode(mobile);
    const res = await verify(mobile, '123456');
    const ok = res.status === 401 && !res.body.accessToken;
    record({ id: 'API-317', area: 'Auth/OTP', role: 'anonymous', scenario: 'Correct OTP for a mobile that is not an ACTIVE member', expected: '401 INVALID_CREDENTIALS', actual: desc(res), pass: ok });
    expect(ok).toBe(true);
  });

  it('API-318 a customer whose membership is closed loses app access', async () => {
    const m = await newMember(ctx, manager, checker, ctx.hoId);
    await request(m.mobile);
    await setCode(m.mobile);
    const s = await verify(m.mobile, '123456');
    const cust = api(ctx, s.body.accessToken);
    const before = await cust.get('/customers/me');
    const close = await manager.post(`/members/${m.id}/status-change`, { action: 'CLOSE', effectiveDate: ctx.today, reason: 'Leaving', refund: { paymentMode: 'CASH' } });
    if (close.body.approvalId) await checker.post(`/approvals/${close.body.approvalId}/decision`, { decision: 'APPROVE' });
    const after = await cust.get('/customers/me');
    const st = (await ctx.prisma.member.findUniqueOrThrow({ where: { id: m.id } })).status;
    const ref = await ctx.http.post('/api/v1/auth/refresh').send({ refreshToken: s.body.refreshToken });
    const ok = before.status === 200 && after.status >= 400 && ref.status === 401;
    record({ id: 'API-318', area: 'Auth/Customer', role: 'CUSTOMER', scenario: 'Member status set to CLOSED while the app session is live; then /customers/me and refresh', expected: '4xx and 401 (only ACTIVE members may use the app)', actual: `member status ${st}; before ${desc(before)}; after ${desc(after)}; refresh ${desc(ref)}`, pass: ok });
    expect(ok).toBe(true);
  });
});

describe('files', () => {
  let token: string;
  beforeAll(async () => { token = (await login(ctx, 'manager')).accessToken; });
  const upload = (buf: Buffer, filename: string, contentType: string, purpose = 'member-document', tok = token) =>
    ctx.http.post(`/api/v1/files?purpose=${purpose}`).set('Authorization', `Bearer ${tok}`).attach('file', buf, { filename, contentType });

  it('API-319 disallowed MIME types and spoofed content are refused (415)', async () => {
    const html = await upload(Buffer.from('<html><script>alert(1)</script></html>'), 'x.html', 'text/html');
    const exe = await upload(Buffer.from('MZ\x90\x00'), 'x.exe', 'application/x-msdownload');
    const svg = await upload(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), 'x.svg', 'image/svg+xml');
    const spoof = await upload(Buffer.from('<html>not png</html>'), 'x.png', 'image/png');
    const ok = [html, exe, svg, spoof].every((r) => r.status === 415);
    record({ id: 'API-319', area: 'Files', role: 'BRANCH_MANAGER', scenario: 'Upload text/html, .exe, SVG with script, HTML declared image/png', expected: '415 FILE_TYPE_NOT_ALLOWED', actual: `${desc(html)}, ${desc(exe)}, ${desc(svg)}, ${desc(spoof)}`, pass: ok });
    expect(ok).toBe(true);
  });

  it('API-320 oversized files are refused with 413 (above UPLOAD_MAX_BYTES and above the multer cap)', async () => {
    const big = Buffer.concat([PNG, Buffer.alloc(6 * 1024 * 1024)]);
    const huge = Buffer.concat([PNG, Buffer.alloc(21 * 1024 * 1024)]);
    const a = await upload(big, 'big.png', 'image/png');
    const b = await upload(huge, 'huge.png', 'image/png');
    const ok = a.status === 413 && b.status === 413;
    record({ id: 'API-320', area: 'Files', role: 'BRANCH_MANAGER', scenario: 'Upload 6 MB PNG (limit 5 MB) and 21 MB PNG (multer cap 20 MB)', expected: '413 / 413', actual: `${desc(a)}, ${desc(b)}`, pass: ok });
    expect(ok).toBe(true);
  });

  it('API-321 unknown purpose / missing file / purpose without permission are refused', async () => {
    const purpose = await upload(PNG, 'a.png', 'image/png', '../../etc');
    const missing = await ctx.http.post('/api/v1/files?purpose=member-document').set('Authorization', `Bearer ${token}`);
    const logo = await upload(PNG, 'a.png', 'image/png', 'society-logo');
    const ok = purpose.status === 422 && missing.status === 422 && logo.status === 403;
    record({ id: 'API-321', area: 'Files', role: 'BRANCH_MANAGER', scenario: 'purpose=../../etc; no file part; purpose=society-logo without society.manage', expected: '422 / 422 / 403', actual: `${desc(purpose)}, ${desc(missing)}, ${desc(logo)}`, pass: ok });
    expect(ok).toBe(true);
  });

  it("API-322 another user's unattached upload cannot be downloaded; path-like filenames are neutralised", async () => {
    const up = await upload(PNG, '../../../evil".png', 'image/png');
    const otherTok = (await login(ctx, 'checker')).accessToken;
    const other = await ctx.http.get(`/api/v1/files/${up.body.id}`).set('Authorization', `Bearer ${otherTok}`);
    const own = await ctx.http.get(`/api/v1/files/${up.body.id}`).set('Authorization', `Bearer ${token}`);
    const cd = String(own.headers['content-disposition'] ?? '');
    const ok = up.status === 201 && other.status === 403 && own.status === 200 && !cd.includes('../') && !/filename="[^"]*"[^;]*"/.test(cd);
    record({ id: 'API-322', area: 'Files', role: 'BRANCH_MANAGER x2', scenario: 'Upload with filename ../../../evil".png; other user downloads; owner downloads', expected: '403 for other; owner 200 with encoded filename', actual: `upload ${desc(up)}; other ${desc(other)}; own ${desc(own)} cd=${cd}`, pass: ok });
    expect(ok).toBe(true);
  });

  it('API-323 unauthenticated / unknown / malformed file id', async () => {
    const anon = await ctx.http.get(`/api/v1/files/${randomUUID()}`);
    const unknown = await ctx.http.get(`/api/v1/files/${randomUUID()}`).set('Authorization', `Bearer ${token}`);
    const bad = await ctx.http.get('/api/v1/files/..%2F..%2Fetc%2Fpasswd').set('Authorization', `Bearer ${token}`);
    const ok = anon.status === 401 && unknown.status === 404 && bad.status === 400;
    record({ id: 'API-323', area: 'Files', role: 'BRANCH_MANAGER', scenario: 'GET /files/<uuid> anonymous; unknown uuid; ../../etc/passwd', expected: '401 / 404 / 400', actual: `${desc(anon)}, ${desc(unknown)}, ${desc(bad)}`, pass: ok });
    expect(ok).toBe(true);
  });
});
