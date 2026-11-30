import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { catchError, Observable, tap, throwError } from 'rxjs';
import { AUDIT } from '../../common/decorators';
import { AppError } from '../../common/errors';
import { AuditService } from './audit.service';

/** Records every mutating request (success or failure) in the audit trail. */
@Injectable()
export class AuditInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly audit: AuditService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest<Request>();
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next.handle();
    const action =
      this.reflector.get<string>(AUDIT, context.getHandler()) ?? `${req.method} ${req.route?.path ?? req.path}`;
    const entityId = (req.params?.id as string | undefined) ?? null;
    const body = req.is('multipart/form-data') ? { multipart: true } : req.body;

    return next.handle().pipe(
      tap((result) => {
        const id = (result as { id?: string } | null)?.id ?? entityId;
        void this.audit.record({ action, entityId: id, after: body });
      }),
      catchError((err) => {
        const code = err instanceof AppError ? err.code : 'ERROR';
        void this.audit.record({ action, entityId, after: body, success: false, errorCode: code });
        return throwError(() => err);
      }),
    );
  }
}
