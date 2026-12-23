import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { hash, verify } from '@node-rs/argon2';
import { createHash, randomBytes, randomInt } from 'node:crypto';
import type { User } from '@prisma/client';
import { CUSTOMER_APP_DEFAULTS, type SecurityPolicy } from '@cssl/shared-validation';
import { ENV, Env } from '../../config/env';
import { PrismaService } from '../../prisma/prisma.service';
import { AppError } from '../../common/errors';
import { ctx } from '../../common/request-context';
import { SettingsService } from '../settings/settings.service';
import { SocietyClock } from '../society/society-clock.service';
import { AuditService } from '../audit/audit.service';
import type { AccessTokenClaims } from '../../common/auth.guard';

/** The customer mobile app's client id (OTP sign-in; its session limits come from the `customer.app` setting). */
export const CUSTOMER_CLIENT = 'customer-mobile';

const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
/** Codes that may be tried against one OTP challenge. */
const OTP_MAX_ATTEMPTS = 5;

/** Fallback used only before any security policy is configured (seeded by the base seed). */
const FALLBACK_POLICY: SecurityPolicy = {
  passwordMinLength: 10,
  passwordRequireMixed: true,
  passwordHistory: 0,
  passwordExpiryDays: 0,
  maxFailedLogins: 5,
  lockMinutes: 30,
  sessionIdleMinutes: 30,
};

export interface TokenPair {
  accessToken: string;
  accessTokenExpiresIn: number;
  refreshToken: string;
  sessionId: string;
}

export interface ClientInfo {
  clientApp: string;
  deviceId?: string | null;
  deviceName?: string | null;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger('Auth');

  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly settings: SettingsService,
    private readonly clock: SocietyClock,
    private readonly audit: AuditService,
  ) {}

  async policy(): Promise<SecurityPolicy> {
    return (await this.settings.find('security.policy', await this.clock.today())) ?? FALLBACK_POLICY;
  }

  /**
   * How long a session may sit unused, and its absolute lifetime. Customer phones (PIN / fingerprint on the device) follow
   * the society's `customer.app` setting; every other client follows the security policy and REFRESH_TTL_DAYS.
   */
  async sessionLimits(clientApp: string): Promise<{ idleMs: number; maxMs: number }> {
    if (clientApp === CUSTOMER_CLIENT) {
      const c = (await this.settings.find('customer.app', await this.clock.today())) ?? CUSTOMER_APP_DEFAULTS;
      return { idleMs: c.sessionIdleDays * 86_400_000, maxMs: c.sessionMaxDays * 86_400_000 };
    }
    return { idleMs: (await this.policy()).sessionIdleMinutes * 60_000, maxMs: this.env.REFRESH_TTL_DAYS * 86_400_000 };
  }

  async login(username: string, password: string, client: ClientInfo) {
    const uname = username.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({ where: { username: uname } });
    const policy = await this.policy();
    const fail = async (code: 'INVALID_CREDENTIALS' | 'ACCOUNT_LOCKED' | 'ACCOUNT_DISABLED', userId?: string) => {
      await this.history(uname, client, false, code, userId);
      throw new AppError(code, HttpStatus.UNAUTHORIZED, code === 'ACCOUNT_LOCKED' ? { minutes: policy.lockMinutes } : undefined);
    };

    if (!user || user.user_type !== 'STAFF' || !user.password_hash) {
      // Constant-ish time: still run a hash verification to avoid user enumeration by timing.
      await verify('$argon2id$v=19$m=19456,t=2,p=1$c29tZXNhbHRzb21lc2FsdA$ZmFrZWZha2VmYWtlZmFrZWZha2VmYWtlZmFrZWZha2U', password).catch(() => false);
      return fail('INVALID_CREDENTIALS');
    }
    if (user.status === 'DISABLED') return fail('ACCOUNT_DISABLED', user.id);
    if (user.locked_until && user.locked_until > new Date()) return fail('ACCOUNT_LOCKED', user.id);

    const ok = await verify(user.password_hash, password).catch(() => false);
    if (!ok) {
      // Count the failure in the database (failed_login_count + 1), not from the row read above: parallel guesses
      // would otherwise overwrite each other's count and never reach the lock.
      const { failed_login_count: failed } = await this.prisma.user.update({
        where: { id: user.id },
        data: { failed_login_count: { increment: 1 } },
        select: { failed_login_count: true },
      });
      const lock = failed >= policy.maxFailedLogins;
      if (lock) {
        await this.prisma.user.updateMany({
          where: { id: user.id, failed_login_count: { gte: policy.maxFailedLogins } },
          data: { failed_login_count: 0, locked_until: new Date(Date.now() + policy.lockMinutes * 60_000) },
        });
      }
      return fail(lock ? 'ACCOUNT_LOCKED' : 'INVALID_CREDENTIALS', user.id);
    }

    const expired =
      policy.passwordExpiryDays > 0 &&
      user.password_changed_at !== null &&
      Date.now() - user.password_changed_at.getTime() > policy.passwordExpiryDays * 86_400_000;
    // Succeeds only if no lock was set while the password was being checked (a parallel guess may have locked it).
    const now = new Date();
    const signedIn = await this.prisma.user.updateMany({
      where: { id: user.id, OR: [{ locked_until: null }, { locked_until: { lte: now } }] },
      data: {
        failed_login_count: 0,
        locked_until: null,
        last_login_at: now,
        must_change_password: user.must_change_password || expired,
      },
    });
    if (signedIn.count !== 1) return fail('ACCOUNT_LOCKED', user.id);
    await this.history(uname, client, true, null, user.id);
    const tokens = await this.createSession(user, client);
    return { ...tokens, mustChangePassword: user.must_change_password || expired };
  }

  /** Issue a new session with an access token and a rotating refresh token. */
  async createSession(user: Pick<User, 'id' | 'user_type'>, client: ClientInfo): Promise<TokenPair> {
    const c = ctx();
    const { maxMs } = await this.sessionLimits(client.clientApp);
    const session = await this.prisma.userSession.create({
      data: {
        user_id: user.id,
        client_app: client.clientApp,
        device_id: client.deviceId ?? c?.deviceId ?? null,
        device_name: client.deviceName ?? null,
        ip_address: c?.ip ?? null,
        user_agent: c?.userAgent ?? null,
        expires_at: new Date(Date.now() + maxMs),
      },
    });
    return this.issueTokens(user.id, user.user_type, session.id, session.expires_at);
  }

  /** A refresh token never outlives its session. */
  private async issueTokens(userId: string, userType: 'STAFF' | 'CUSTOMER', sessionId: string, sessionExpiresAt: Date): Promise<TokenPair> {
    const claims: AccessTokenClaims = { sub: userId, sid: sessionId, typ: userType };
    const accessToken = await this.jwt.signAsync(claims, { expiresIn: this.env.JWT_ACCESS_TTL_SECONDS });
    const refreshToken = randomBytes(48).toString('base64url');
    await this.prisma.refreshToken.create({
      data: {
        session_id: sessionId,
        token_hash: sha256(refreshToken),
        expires_at: new Date(Math.min(Date.now() + this.env.REFRESH_TTL_DAYS * 86_400_000, sessionExpiresAt.getTime())),
      },
    });
    return { accessToken, accessTokenExpiresIn: this.env.JWT_ACCESS_TTL_SECONDS, refreshToken, sessionId };
  }

  /**
   * Rotate a refresh token. A token can be used once; presenting an already-used token is treated as
   * theft and revokes the whole session (reuse detection).
   */
  async refresh(refreshToken: string): Promise<TokenPair> {
    const row = await this.prisma.refreshToken.findUnique({
      where: { token_hash: sha256(refreshToken) },
      include: { session: { include: { user: true } } },
    });
    if (!row) throw new AppError('SESSION_EXPIRED', HttpStatus.UNAUTHORIZED);
    const { session } = row;
    if (row.consumed_at) {
      // Grace window: a browser that reloads/aborts while a refresh is in flight never stores the new
      // cookie and presents the just-used token again. Accept that once, for a few seconds, only while
      // its replacement has not been used yet. Any other reuse is treated as theft.
      const graceMs = this.env.REFRESH_REUSE_GRACE_SECONDS * 1000;
      if (graceMs > 0 && !session.revoked_at && Date.now() - row.consumed_at.getTime() < graceMs && session.user.status === 'ACTIVE') {
        // Only the DIRECT successor (issued when this token was used) counts: if it has already been used,
        // a newer client is active and this replay is treated as theft.
        const successor = await this.prisma.refreshToken.findFirst({
          where: { session_id: session.id, issued_at: { gte: row.consumed_at } },
          orderBy: { issued_at: 'asc' },
        });
        if (successor && !successor.consumed_at && successor.expires_at > new Date()) {
          const claimed = await this.prisma.refreshToken.updateMany({ where: { id: successor.id, consumed_at: null }, data: { consumed_at: new Date() } });
          if (claimed.count === 1) {
            await this.prisma.userSession.update({ where: { id: session.id }, data: { last_seen_at: new Date() } });
            return this.issueTokens(session.user_id, session.user.user_type, session.id, session.expires_at);
          }
        }
      }
      await this.revokeSession(session.id, 'REFRESH_TOKEN_REUSED');
      await this.audit.record({ action: 'auth.refreshReuse', entityType: 'SESSION', entityId: session.id, userId: session.user_id, success: false, errorCode: 'REFRESH_TOKEN_REUSED' });
      throw new AppError('REFRESH_TOKEN_REUSED', HttpStatus.UNAUTHORIZED);
    }
    const { idleMs } = await this.sessionLimits(session.client_app);
    if (
      session.revoked_at ||
      row.expires_at < new Date() ||
      session.expires_at < new Date() ||
      Date.now() - session.last_seen_at.getTime() > idleMs ||
      session.user.status !== 'ACTIVE'
    ) {
      if (!session.revoked_at) await this.revokeSession(session.id, 'EXPIRED');
      throw new AppError('SESSION_EXPIRED', HttpStatus.UNAUTHORIZED);
    }
    const consumed = await this.prisma.refreshToken.updateMany({
      where: { id: row.id, consumed_at: null },
      data: { consumed_at: new Date() },
    });
    if (consumed.count !== 1) {
      // Lost a race with a concurrent refresh using the same token → treat as reuse.
      await this.revokeSession(session.id, 'REFRESH_TOKEN_REUSED');
      throw new AppError('REFRESH_TOKEN_REUSED', HttpStatus.UNAUTHORIZED);
    }
    await this.prisma.userSession.update({ where: { id: session.id }, data: { last_seen_at: new Date() } });
    return this.issueTokens(session.user_id, session.user.user_type, session.id, session.expires_at);
  }

  async revokeSession(sessionId: string, reason: string) {
    await this.prisma.userSession.updateMany({
      where: { id: sessionId, revoked_at: null },
      data: { revoked_at: new Date(), revoke_reason: reason },
    });
  }

  async revokeAllSessions(userId: string, reason: string, exceptSessionId?: string) {
    await this.prisma.userSession.updateMany({
      where: { user_id: userId, revoked_at: null, ...(exceptSessionId ? { id: { not: exceptSessionId } } : {}) },
      data: { revoked_at: new Date(), revoke_reason: reason },
    });
  }

  async validatePasswordPolicy(password: string, user?: Pick<User, 'username' | 'full_name'>) {
    const policy = await this.policy();
    const tooShort = password.length < policy.passwordMinLength;
    const mixed = /[a-z]/.test(password) && /[A-Z]/.test(password) && /\d/.test(password) && /[^A-Za-z0-9]/.test(password);
    const containsName = !!user && password.toLowerCase().includes(user.username.toLowerCase());
    if (tooShort || (policy.passwordRequireMixed && !mixed) || containsName) {
      throw new AppError('PASSWORD_POLICY', HttpStatus.UNPROCESSABLE_ENTITY, {
        minLength: policy.passwordMinLength,
        requireMixed: policy.passwordRequireMixed,
      });
    }
  }

  async changePassword(userId: string, sessionId: string, current: string, next: string) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (!user.password_hash || !(await verify(user.password_hash, current).catch(() => false))) {
      throw new AppError('INVALID_CREDENTIALS', HttpStatus.UNPROCESSABLE_ENTITY);
    }
    if (current === next) throw new AppError('PASSWORD_REUSED', HttpStatus.UNPROCESSABLE_ENTITY);
    await this.validatePasswordPolicy(next, user);
    await this.prisma.user.update({
      where: { id: userId },
      data: { password_hash: await hash(next), must_change_password: false, password_changed_at: new Date() },
    });
    await this.revokeAllSessions(userId, 'PASSWORD_CHANGED', sessionId);
  }

  /** Admin-initiated reset: random temporary password, must be changed at next login. */
  async resetPassword(userId: string): Promise<string> {
    const temp = `${randomBytes(9).toString('base64url')}#7a`;
    await this.prisma.user.update({
      where: { id: userId },
      data: { password_hash: await hash(temp), must_change_password: true, failed_login_count: 0, locked_until: null },
    });
    await this.revokeAllSessions(userId, 'PASSWORD_RESET');
    return temp;
  }

  // ── Customer OTP login ──────────────────────────────────────────────────────
  async requestOtp(mobile: string, purpose: string) {
    if (this.env.OTP_PROVIDER === 'none') {
      throw new AppError('INTERNAL', HttpStatus.SERVICE_UNAVAILABLE, { reason: 'OTP_PROVIDER_NOT_CONFIGURED' });
    }
    const recent = await this.prisma.otpChallenge.count({
      where: { mobile, created_at: { gt: new Date(Date.now() - 15 * 60_000) } },
    });
    if (recent >= 5) throw new AppError('RATE_LIMITED', HttpStatus.TOO_MANY_REQUESTS);
    // fixed: a known code for development and test devices only (refused in production by the env check).
    const code = this.env.OTP_PROVIDER === 'fixed' && this.env.OTP_FIXED_CODE ? this.env.OTP_FIXED_CODE : String(randomInt(0, 1_000_000)).padStart(6, '0');
    await this.prisma.otpChallenge.create({
      data: {
        mobile,
        purpose,
        code_hash: sha256(`${mobile}:${code}`),
        expires_at: new Date(Date.now() + this.env.OTP_TTL_SECONDS * 1000),
        ip_address: ctx()?.ip ?? null,
      },
    });
    // Phase 16 plugs the SMS/WhatsApp providers in here. 'log' is for development only (blocked in production).
    if (this.env.OTP_PROVIDER === 'log') this.logger.warn(`[DEV ONLY] OTP for ${mobile.slice(0, 2)}******${mobile.slice(-2)}: ${code}`);
    // Always respond the same way whether or not the mobile belongs to a member (no enumeration).
    return { sent: true, expiresInSeconds: this.env.OTP_TTL_SECONDS };
  }

  async verifyOtp(mobile: string, purpose: string, code: string, client: ClientInfo) {
    const challenge = await this.prisma.otpChallenge.findFirst({
      where: { mobile, purpose, consumed_at: null },
      orderBy: { created_at: 'desc' },
    });
    if (!challenge || challenge.expires_at < new Date()) throw new AppError('OTP_EXPIRED', HttpStatus.UNAUTHORIZED);
    // Claim one of the 5 attempts before comparing, in one conditional update, so parallel guesses cannot all
    // pass a check made before any of them was counted.
    const claimed = await this.prisma.otpChallenge.updateMany({
      where: { id: challenge.id, consumed_at: null, attempts: { lt: OTP_MAX_ATTEMPTS } },
      data: { attempts: { increment: 1 } },
    });
    if (claimed.count !== 1) throw new AppError('OTP_TOO_MANY_ATTEMPTS', HttpStatus.UNAUTHORIZED);
    if (challenge.code_hash !== sha256(`${mobile}:${code}`)) throw new AppError('OTP_INVALID', HttpStatus.UNAUTHORIZED);
    // Only one caller can consume the code: a parallel request with the same code gets OTP_EXPIRED.
    const consumed = await this.prisma.otpChallenge.updateMany({
      where: { id: challenge.id, consumed_at: null },
      data: { consumed_at: new Date() },
    });
    if (consumed.count !== 1) throw new AppError('OTP_EXPIRED', HttpStatus.UNAUTHORIZED);

    // Only ACTIVE members may use the customer app. A customer user is provisioned on first login.
    const member = await this.prisma.member.findFirst({ where: { mobile, status: 'ACTIVE' }, orderBy: { admission_date: 'asc' } });
    if (!member) {
      await this.history(`mobile:${mobile}`, client, false, 'INVALID_CREDENTIALS');
      throw new AppError('INVALID_CREDENTIALS', HttpStatus.UNAUTHORIZED);
    }
    const username = `member:${member.member_no}`;
    const user =
      (await this.prisma.user.findUnique({ where: { username } })) ??
      (await this.prisma.user.create({
        data: {
          user_type: 'CUSTOMER',
          username,
          full_name: member.full_name,
          full_name_gu: member.full_name_gu,
          mobile,
          member_id: member.id,
          preferred_language: member.preferred_language,
          must_change_password: false,
        },
      }));
    if (user.status !== 'ACTIVE') throw new AppError('ACCOUNT_DISABLED', HttpStatus.UNAUTHORIZED);
    await this.prisma.user.update({ where: { id: user.id }, data: { last_login_at: new Date() } });
    await this.history(username, client, true, null, user.id);
    return this.createSession(user, client);
  }

  private async history(username: string, client: ClientInfo, success: boolean, failureCode: string | null, userId?: string) {
    const c = ctx();
    await this.prisma.loginHistory.create({
      data: {
        user_id: userId ?? null,
        username: username.slice(0, 80),
        client_app: client.clientApp,
        success,
        failure_code: failureCode,
        ip_address: c?.ip ?? null,
        user_agent: c?.userAgent ?? null,
        device_id: client.deviceId ?? c?.deviceId ?? null,
      },
    });
  }
}
