import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Inject, Param, ParseUUIDPipe, Post, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { createZodDto } from 'nestjs-zod';
import type { Request, Response } from 'express';
import { changePasswordSchema, loginSchema, otpRequestSchema, otpVerifySchema, preferenceSchema, refreshSchema } from '@cssl/shared-validation';
import { ENV, Env } from '../../config/env';
import { AllowDuringPasswordChange, Audit, CurrentUser, Public, UserTypes } from '../../common/decorators';
import { AppError } from '../../common/errors';
import { PrismaService } from '../../prisma/prisma.service';
import { Principal } from '../rbac/principal';
import { AuthService, CUSTOMER_CLIENT, TokenPair } from './auth.service';

class LoginDto extends createZodDto(loginSchema) {}
class RefreshDto extends createZodDto(refreshSchema.partial()) {}
class ChangePasswordDto extends createZodDto(changePasswordSchema) {}
class OtpRequestDto extends createZodDto(otpRequestSchema) {}
class OtpVerifyDto extends createZodDto(otpVerifySchema) {}
class PreferenceDto extends createZodDto(preferenceSchema) {}

const REFRESH_COOKIE = 'cssl_rt';
/** Per-route limits; RATE_LIMIT_SCALE (default 1) lets automated test suites raise them. */
const scaled = (n: number) => () => n * Number(process.env.RATE_LIMIT_SCALE ?? 1);

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly auth: AuthService,
    private readonly prisma: PrismaService,
  ) {}

  /** Web: refresh token goes into an httpOnly SameSite=Strict cookie and is not returned in the body. */
  private respond(res: Response, clientApp: string, tokens: TokenPair, extra: Record<string, unknown> = {}) {
    const { refreshToken, ...rest } = tokens;
    if (clientApp === 'admin-web') {
      res.cookie(REFRESH_COOKIE, refreshToken, {
        httpOnly: true,
        secure: this.env.NODE_ENV === 'production',
        sameSite: 'strict',
        path: '/api/v1/auth',
        maxAge: this.env.REFRESH_TTL_DAYS * 86_400_000,
      });
      return { ...rest, ...extra };
    }
    return { ...tokens, ...extra };
  }

  @Public()
  @Throttle({ default: { limit: scaled(10), ttl: 60_000 } })
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @Audit('auth.login')
  async login(@Body() dto: LoginDto, @Res({ passthrough: true }) res: Response) {
    const result = await this.auth.login(dto.username, dto.password, {
      clientApp: dto.clientApp,
      deviceId: dto.deviceId,
      deviceName: dto.deviceName,
    });
    const { mustChangePassword, ...tokens } = result;
    return this.respond(res, dto.clientApp, tokens, { mustChangePassword });
  }

  @Public()
  @Throttle({ default: { limit: scaled(30), ttl: 60_000 } })
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  async refresh(@Body() dto: RefreshDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const fromCookie = (req.cookies as Record<string, string> | undefined)?.[REFRESH_COOKIE];
    const token = dto.refreshToken ?? fromCookie;
    if (!token) throw new AppError('SESSION_EXPIRED', HttpStatus.UNAUTHORIZED);
    // CSRF defence for the cookie flow: require a custom header that browsers never add cross-site.
    if (!dto.refreshToken && req.headers['x-requested-with'] !== 'cssl-admin') {
      throw new AppError('FORBIDDEN', HttpStatus.FORBIDDEN);
    }
    const tokens = await this.auth.refresh(token);
    return this.respond(res, dto.refreshToken ? 'mobile' : 'admin-web', tokens);
  }

  @ApiBearerAuth()
  @AllowDuringPasswordChange()
  @UserTypes('STAFF', 'CUSTOMER')
  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @Audit('auth.logout')
  async logout(@CurrentUser() p: Principal, @Res({ passthrough: true }) res: Response) {
    await this.auth.revokeSession(p.sessionId, 'LOGOUT');
    res.clearCookie(REFRESH_COOKIE, { path: '/api/v1/auth' });
    return { ok: true };
  }

  @ApiBearerAuth()
  @AllowDuringPasswordChange()
  @UserTypes('STAFF', 'CUSTOMER')
  @Get('me')
  async me(@CurrentUser() p: Principal) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: p.userId },
      select: { id: true, username: true, full_name: true, full_name_gu: true, email: true, mobile: true, user_type: true,
        preferred_language: true, home_branch_id: true, member_id: true, must_change_password: true, last_login_at: true },
    });
    const branchIds = new Set(p.grants.map((g) => g.branchId));
    const branches = branchIds.has('*')
      ? await this.prisma.branch.findMany({ where: { status: 'ACTIVE' }, orderBy: { code: 'asc' } })
      : await this.prisma.branch.findMany({ where: { id: { in: [...branchIds] } }, orderBy: { code: 'asc' } });
    const roleNames = await this.prisma.role.findMany({
      where: { code: { in: p.roleCodes } }, select: { code: true, name: true, name_gu: true }, orderBy: { name: 'asc' },
    });
    return {
      user,
      roles: p.roleCodes,
      /** The same roles with display names, for screens (codes stay in `roles` for permission logic). */
      roleNames,
      permissions: p.permissionCodes(),
      allBranches: branchIds.has('*'),
      branches: branches.map((b) => ({ id: b.id, code: b.code, name: b.name, name_gu: b.name_gu })),
    };
  }

  @ApiBearerAuth()
  @AllowDuringPasswordChange()
  @UserTypes('STAFF', 'CUSTOMER')
  @Post('preferences')
  @HttpCode(HttpStatus.OK)
  async preferences(@CurrentUser() p: Principal, @Body() dto: PreferenceDto) {
    await this.prisma.user.update({ where: { id: p.userId }, data: { preferred_language: dto.preferredLanguage } });
    return { preferredLanguage: dto.preferredLanguage };
  }

  @ApiBearerAuth()
  @AllowDuringPasswordChange()
  @Throttle({ default: { limit: scaled(5), ttl: 60_000 } })
  @Post('change-password')
  @HttpCode(HttpStatus.OK)
  @Audit('auth.changePassword')
  async changePassword(@CurrentUser() p: Principal, @Body() dto: ChangePasswordDto) {
    await this.auth.changePassword(p.userId, p.sessionId, dto.currentPassword, dto.newPassword);
    return { ok: true };
  }

  @ApiBearerAuth()
  @UserTypes('STAFF', 'CUSTOMER')
  @Get('sessions')
  async sessions(@CurrentUser() p: Principal) {
    const rows = await this.prisma.userSession.findMany({
      where: { user_id: p.userId, revoked_at: null, expires_at: { gt: new Date() } },
      orderBy: { last_seen_at: 'desc' },
      select: { id: true, client_app: true, device_name: true, ip_address: true, user_agent: true, created_at: true, last_seen_at: true },
    });
    return rows.map((r) => ({ ...r, current: r.id === p.sessionId }));
  }

  @ApiBearerAuth()
  @UserTypes('STAFF', 'CUSTOMER')
  @Delete('sessions/:id')
  @Audit('auth.revokeSession')
  async revoke(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    const s = await this.prisma.userSession.findFirst({ where: { id, user_id: p.userId } });
    if (!s) throw new AppError('NOT_FOUND', HttpStatus.NOT_FOUND);
    await this.auth.revokeSession(id, 'USER_REVOKED');
    return { ok: true };
  }

  @Public()
  @Throttle({ default: { limit: scaled(3), ttl: 60_000 } })
  @Post('otp/request')
  @HttpCode(HttpStatus.OK)
  otpRequest(@Body() dto: OtpRequestDto) {
    return this.auth.requestOtp(dto.mobile, dto.purpose);
  }

  @Public()
  @Throttle({ default: { limit: scaled(10), ttl: 60_000 } })
  @Post('otp/verify')
  @HttpCode(HttpStatus.OK)
  @Audit('auth.otpLogin')
  otpVerify(@Body() dto: OtpVerifyDto) {
    return this.auth.verifyOtp(dto.mobile, dto.purpose, dto.code, {
      clientApp: CUSTOMER_CLIENT,
      deviceId: dto.deviceId,
      deviceName: dto.deviceName,
    });
  }
}
