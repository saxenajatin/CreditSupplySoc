import { CallHandler, ExecutionContext, HttpStatus, Injectable, NestInterceptor } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import type { Request, Response } from 'express';
import { from, Observable, of, switchMap, tap, catchError, throwError } from 'rxjs';
import { PrismaService } from '../prisma/prisma.service';
import { IDEMPOTENT } from './decorators';
import { AppError } from './errors';
import { serialize } from './serialize';
import type { Principal } from '../modules/rbac/principal';

/**
 * Idempotency for money-moving endpoints (rules §6). The first request with a key is executed and its
 * response stored; a retry with the same key and body returns the stored response without re-executing;
 * the same key with a different body is rejected.
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (!this.reflector.get<boolean>(IDEMPOTENT, context.getHandler())) return next.handle();
    const req = context.switchToHttp().getRequest<Request & { principal?: Principal }>();
    const res = context.switchToHttp().getResponse<Response>();
    const key = req.headers['idempotency-key'];
    if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/.test(key)) {
      throw new AppError('IDEMPOTENCY_KEY_REQUIRED', HttpStatus.BAD_REQUEST);
    }
    const userId = req.principal!.userId;
    const path = (req.originalUrl ?? req.url).split('?')[0];
    const hash = createHash('sha256').update(`${req.method}|${path}|${JSON.stringify(req.body ?? {})}`).digest('hex');

    return from(this.claim(userId, key, req.method, path, hash)).pipe(
      switchMap((existing) => {
        if (existing) {
          res.status(existing.status);
          res.setHeader('Idempotent-Replay', 'true');
          return of(existing.body);
        }
        return next.handle().pipe(
          switchMap((body) =>
            from(
              this.prisma.idempotencyKey.update({
                where: { user_id_key: { user_id: userId, key } },
                data: {
                  response_status: res.statusCode,
                  response_body: (serialize(body) ?? Prisma.JsonNull) as Prisma.InputJsonValue,
                  completed_at: new Date(),
                },
              }),
            ).pipe(switchMap(() => of(body))),
          ),
          catchError((err) =>
            from(this.prisma.idempotencyKey.delete({ where: { user_id_key: { user_id: userId, key } } }).catch(() => undefined)).pipe(
              switchMap(() => throwError(() => err)),
            ),
          ),
          tap(() => undefined),
        );
      }),
    );
  }

  private async claim(userId: string, key: string, method: string, path: string, hash: string) {
    try {
      await this.prisma.idempotencyKey.create({ data: { user_id: userId, key, method, path, request_hash: hash } });
      return null;
    } catch (e) {
      if (!(e instanceof Prisma.PrismaClientKnownRequestError) || e.code !== 'P2002') throw e;
      const row = await this.prisma.idempotencyKey.findUniqueOrThrow({ where: { user_id_key: { user_id: userId, key } } });
      if (row.request_hash !== hash || row.path !== path) throw new AppError('IDEMPOTENCY_KEY_MISMATCH', HttpStatus.UNPROCESSABLE_ENTITY);
      if (!row.completed_at) throw new AppError('IDEMPOTENCY_IN_PROGRESS', HttpStatus.CONFLICT);
      return { status: row.response_status ?? 200, body: row.response_body };
    }
  }
}
