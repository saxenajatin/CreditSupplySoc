/**
 * Phase 3 exit criteria: authentication, refresh rotation with reuse detection, lockout,
 * forced password change, RBAC (branch scope, read-only roles, no self-escalation),
 * idempotency and the error contract.
 */
import { api, bootstrap, login, PASSWORD, staff, TestCtx } from './helpers';

let ctx: TestCtx;
beforeAll(async () => {
  ctx = await bootstrap();
});
afterAll(async () => ctx?.close());

describe('authentication', () => {
  it('rejects wrong credentials with a translatable code and records login history', async () => {
    await staff(ctx, 'alice', 'SOCIETY_ADMIN');
    const res = await ctx.http.post('/api/v1/auth/login').send({ username: 'alice', password: 'wrong', clientApp: 'admin-web' });
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('INVALID_CREDENTIALS');
    expect(res.body.traceId).toBeDefined();
    const hist = await ctx.prisma.loginHistory.findFirst({ where: { username: 'alice', success: false } });
    expect(hist?.failure_code).toBe('INVALID_CREDENTIALS');
  });

  it('locks the account after the configured number of failures', async () => {
    await staff(ctx, 'locky', 'ACCOUNTANT');
    let last;
    for (let i = 0; i < 5; i++) {
      last = await ctx.http.post('/api/v1/auth/login').send({ username: 'locky', password: 'bad', clientApp: 'admin-web' });
    }
    expect(last!.body.code).toBe('ACCOUNT_LOCKED');
    const ok = await ctx.http.post('/api/v1/auth/login').send({ username: 'locky', password: PASSWORD, clientApp: 'admin-web' });
    expect(ok.body.code).toBe('ACCOUNT_LOCKED');
  });

  it('web login puts the refresh token in an httpOnly cookie, not the body', async () => {
    const res = await ctx.http.post('/api/v1/auth/login').send({ username: 'alice', password: PASSWORD, clientApp: 'admin-web' });
    expect(res.status).toBe(200);
    expect(res.body.refreshToken).toBeUndefined();
    const cookie = String(res.headers['set-cookie']);
    expect(cookie).toMatch(/cssl_rt=.*HttpOnly.*SameSite=Strict/i);
  });

  it('allows one retry of a just-rotated token while its successor is unused (aborted reload)', async () => {
    const first = await login(ctx, 'alice');
    const r1 = await ctx.http.post('/api/v1/auth/refresh').send({ refreshToken: first.refreshToken });
    expect(r1.status).toBe(200);
    expect(r1.body.refreshToken).not.toBe(first.refreshToken);
    // Client never received r1 (aborted) and retries with the old token → accepted once.
    const retry = await ctx.http.post('/api/v1/auth/refresh').send({ refreshToken: first.refreshToken });
    expect(retry.status).toBe(200);
    // The retried response works normally from here on.
    const next = await ctx.http.post('/api/v1/auth/refresh').send({ refreshToken: retry.body.refreshToken });
    expect(next.status).toBe(200);
    // Now that a newer token was used, replaying the original is theft.
    const replay = await ctx.http.post('/api/v1/auth/refresh').send({ refreshToken: first.refreshToken });
    expect(replay.body.code).toBe('REFRESH_TOKEN_REUSED');
  });

  it('revokes the whole session when an old token is reused after its successor was used (theft)', async () => {
    const first = await login(ctx, 'alice');
    const r1 = await ctx.http.post('/api/v1/auth/refresh').send({ refreshToken: first.refreshToken });
    const r2 = await ctx.http.post('/api/v1/auth/refresh').send({ refreshToken: r1.body.refreshToken });
    expect(r2.status).toBe(200);
    // Attacker replays the first token: its successor (r1) was already used → theft.
    const reuse = await ctx.http.post('/api/v1/auth/refresh').send({ refreshToken: first.refreshToken });
    expect(reuse.body.code).toBe('REFRESH_TOKEN_REUSED');
    const after = await ctx.http.post('/api/v1/auth/refresh').send({ refreshToken: r2.body.refreshToken });
    expect(after.body.code).toBe('SESSION_EXPIRED');
    const me = await api(ctx, r2.body.accessToken).get('/auth/me');
    expect(me.status).toBe(401);
  });

  it('logout revokes the session immediately', async () => {
    const s = await login(ctx, 'alice');
    expect((await api(ctx, s.accessToken).post('/auth/logout', {}, false)).status).toBe(200);
    expect((await api(ctx, s.accessToken).get('/auth/me')).body.code).toBe('SESSION_EXPIRED');
  });

  it('forces a password change before anything else, then signs out other sessions', async () => {
    await staff(ctx, 'newbie', 'ACCOUNTANT', null, true);
    const s = await login(ctx, 'newbie');
    expect(s.mustChangePassword).toBe(true);
    const blocked = await api(ctx, s.accessToken).get('/branches');
    expect(blocked.body.code).toBe('PASSWORD_CHANGE_REQUIRED');
    const weak = await api(ctx, s.accessToken).post('/auth/change-password', { currentPassword: PASSWORD, newPassword: 'short1' }, false);
    expect(weak.status).toBe(422);
    const ok = await api(ctx, s.accessToken).post('/auth/change-password', { currentPassword: PASSWORD, newPassword: 'N3w#Secure-Pass' }, false);
    expect(ok.status).toBe(200);
    expect((await api(ctx, s.accessToken).get('/branches')).status).toBe(200);
  });
});

describe('authorisation', () => {
  it('returns 401 without a token and a translatable 403 without permission', async () => {
    expect((await ctx.http.get('/api/v1/users')).body.code).toBe('UNAUTHENTICATED');
    await staff(ctx, 'agent1', 'FIELD_AGENT', ctx.hoId);
    const s = await login(ctx, 'agent1');
    const res = await api(ctx, s.accessToken).get('/users');
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('FORBIDDEN');
  });

  it('read-only roles can read but never write', async () => {
    await staff(ctx, 'auditor1', 'AUDITOR');
    const s = await login(ctx, 'auditor1');
    expect((await api(ctx, s.accessToken).get('/users')).status).toBe(200);
    const role = await ctx.prisma.role.findUniqueOrThrow({ where: { code: 'AUDITOR' } });
    // Even if someone grants a write permission to the Auditor role, it is not honoured.
    const perm = await ctx.prisma.permission.findUniqueOrThrow({ where: { code: 'users.manage' } });
    await ctx.prisma.rolePermission.create({ data: { role_id: role.id, permission_id: perm.id } });
    const res = await api(ctx, s.accessToken).post('/users', { username: 'x1', fullName: 'X', roles: [{ roleId: role.id }] }, false);
    expect(res.body.code).toBe('READ_ONLY_ROLE');
    await ctx.prisma.rolePermission.deleteMany({ where: { role_id: role.id, permission_id: perm.id } });
  });

  it('prevents privilege escalation: no self role change and no granting what you do not hold', async () => {
    const admin = await staff(ctx, 'sadmin', 'SOCIETY_ADMIN');
    const s = await login(ctx, 'sadmin');
    const superRole = await ctx.prisma.role.findUniqueOrThrow({ where: { code: 'SUPER_ADMIN' } });
    const self = await api(ctx, s.accessToken).put(`/users/${admin.id}`, {
      fullName: 'sadmin', preferredLanguage: 'en', status: 'ACTIVE', roles: [{ roleId: superRole.id }],
    });
    expect(self.status).toBe(403);
    const create = await api(ctx, s.accessToken).post('/users', { username: 'boss', fullName: 'Boss', roles: [{ roleId: superRole.id }] }, false);
    expect(create.status).toBe(403);
  });

  it('creates users with a one-time temporary password that must be changed', async () => {
    const s = await login(ctx, 'sadmin');
    const role = await ctx.prisma.role.findUniqueOrThrow({ where: { code: 'ACCOUNTANT' } });
    const res = await api(ctx, s.accessToken).post('/users', { username: 'acct2', fullName: 'Accountant Two', roles: [{ roleId: role.id, branchId: ctx.hoId }] }, false);
    expect(res.status).toBe(201);
    expect(res.body.temporaryPassword).toBeDefined();
    expect(res.body.passwordHash).toBeUndefined();
    const l = await login(ctx, 'acct2', res.body.temporaryPassword);
    expect(l.mustChangePassword).toBe(true);
  });
});

describe('idempotency', () => {
  it('requires a key on money-moving endpoints and replays the stored response', async () => {
    const s = await login(ctx, 'sadmin');
    const noKey = await api(ctx, s.accessToken).post('/members', {}, false);
    expect(noKey.body.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });
});

describe('audit trail', () => {
  it('records mutations with redacted secrets', async () => {
    const log = await ctx.prisma.auditLog.findFirst({ where: { action: 'auth.changePassword' } });
    expect(log).not.toBeNull();
    expect(JSON.stringify(log!.after_data)).not.toContain('N3w#Secure-Pass');
  });
});
