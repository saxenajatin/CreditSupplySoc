import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ThrottlerException } from '@nestjs/throttler';
import { ZodValidationException } from 'nestjs-zod';
import { ZodError } from 'zod';
import type { Response } from 'express';
import type { ApiErrorBody, ErrorCode } from '@cssl/shared-types';
import { issueToKey } from '@cssl/shared-validation';
import { FinancialEngineError } from '@cssl/financial-engine';
import { AppError, fromDatabaseMessage } from './errors';
import { ctx } from './request-context';

/**
 * Every error leaves the API as { code, message, params, details, traceId }. Clients translate `code`;
 * `message` is for developers only. Database CSSL_* exceptions and Prisma errors are mapped to codes.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Errors');

  catch(exception: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    const { status, body } = this.toBody(exception);
    body.traceId = ctx()?.traceId;
    if (status >= 500) this.logger.error(`${body.traceId} ${String((exception as Error)?.stack ?? exception)}`);
    res.status(status).json(body);
  }

  toBody(exception: unknown): { status: number; body: ApiErrorBody } {
    if (exception instanceof AppError) {
      return {
        status: exception.status,
        body: { code: exception.code, message: exception.code, params: exception.params, details: exception.details },
      };
    }
    if (exception instanceof ZodValidationException || exception instanceof ZodError) {
      const zerr = exception instanceof ZodError ? exception : (exception.getZodError() as ZodError);
      return {
        status: HttpStatus.UNPROCESSABLE_ENTITY,
        body: {
          code: 'VALIDATION_FAILED',
          message: 'Validation failed',
          details: zerr.issues.map((i) => ({ field: i.path.join('.'), ...issueToKey(i) })),
        },
      };
    }
    if (exception instanceof ThrottlerException) {
      return { status: HttpStatus.TOO_MANY_REQUESTS, body: { code: 'RATE_LIMITED', message: 'Too many requests' } };
    }
    if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      const db = fromDatabaseMessage(exception.message);
      if (db) return { status: db.status, body: { code: db.code, message: db.code } };
      if (exception.code === 'P2002') {
        return {
          status: HttpStatus.CONFLICT,
          body: { code: 'CONFLICT', message: 'Duplicate value', params: { target: exception.meta?.target } },
        };
      }
      if (exception.code === 'P2025') {
        return { status: HttpStatus.NOT_FOUND, body: { code: 'NOT_FOUND', message: 'Record not found' } };
      }
    }
    if (exception instanceof FinancialEngineError) {
      // Scheme terms are validated before they reach the engine, so this means a configuration the engine cannot
      // compute (for example no working day for a schedule). `engineCode` (e.g. SCHEDULE.NO_WORKING_DAY) is stable.
      return {
        status: HttpStatus.UNPROCESSABLE_ENTITY,
        body: { code: 'CALCULATION_FAILED', message: exception.code, params: { engineCode: exception.code } },
      };
    }
    if (exception instanceof Prisma.PrismaClientUnknownRequestError || exception instanceof Error) {
      const db = fromDatabaseMessage(exception.message);
      if (db) return { status: db.status, body: { code: db.code, message: db.code } };
    }
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const code: ErrorCode =
        status === 401 ? 'UNAUTHENTICATED' : status === 403 ? 'FORBIDDEN' : status === 404 ? 'NOT_FOUND' : status === 413 ? 'FILE_TOO_LARGE' : 'VALIDATION_FAILED';
      return { status, body: { code, message: exception.message } };
    }
    return { status: HttpStatus.INTERNAL_SERVER_ERROR, body: { code: 'INTERNAL', message: 'Internal error' } };
  }
}
