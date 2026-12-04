import { CanActivate, ExecutionContext, HttpStatus, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import { PrismaService } from '../prisma/prisma.service';
import { AccessService } from '../modules/rbac/access.service';
import { AppError } from './errors';
import { ALLOW_PASSWORD_CHANGE, IS_PUBLIC, PERMISSION, USER_TYPES } from './decorators';
import { ctx } from './request-context';

export interface AccessTokenClaims {
  sub: string;
  sid: string;
  typ: 'STAFF' | 'CUSTOMER';
}

/**
 * Global guard: authenticates the bearer token, checks the session is live, loads grants,
 * blocks everything except password change while a change is pending, enforces user type
 * and the endpoint's @RequirePermission (rules §8).
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;

    const req = context.switchToHttp().getRequest<Request & { principal?: unknown }>();
    const header = req.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) throw new AppError('UNAUTHENTICATED', HttpStatus.UNAUTHORIZED);

    let claims: AccessTokenClaims;
    try {
      claims = await this.jwt.verifyAsync<AccessTokenClaims>(token);
    } catch {
      throw new AppError('SESSION_EXPIRED', HttpStatus.UNAUTHORIZED);
    }
    const session = await this.prisma.userSession.findUnique({
      where: { id: claims.sid },
      select: { revoked_at: true, expires_at: true, user_id: true },
    });
    if (!session || session.revoked_at || session.expires_at < new Date() || session.user_id !== claims.sub) {
      throw new AppError('SESSION_EXPIRED', HttpStatus.UNAUTHORIZED);
    }
    const principal = await this.access.loadPrincipal(claims.sub, claims.sid);
    if (!principal) throw new AppError('ACCOUNT_DISABLED', HttpStatus.UNAUTHORIZED);
    req.principal = principal;
    const store = ctx();
    if (store) store.principal = principal;

    if (principal.mustChangePassword && !this.reflector.getAllAndOverride<boolean>(ALLOW_PASSWORD_CHANGE, targets)) {
      throw new AppError('PASSWORD_CHANGE_REQUIRED', HttpStatus.FORBIDDEN);
    }

    const userTypes = this.reflector.getAllAndOverride<string[]>(USER_TYPES, targets) ?? ['STAFF'];
    if (!userTypes.includes(principal.userType)) throw new AppError('FORBIDDEN', HttpStatus.FORBIDDEN);

    const permission = this.reflector.getAllAndOverride<string | string[]>(PERMISSION, targets);
    if (Array.isArray(permission)) {
      // Any one is enough; when none is held, report the first (FORBIDDEN or READ_ONLY_ROLE as usual).
      if (!permission.some((code) => principal.hasAny(code))) this.access.assert(principal, permission[0]);
    } else if (permission) this.access.assert(principal, permission);
    return true;
  }
}
