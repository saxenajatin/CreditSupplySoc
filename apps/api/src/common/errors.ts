import { HttpStatus } from '@nestjs/common';
import type { ErrorCode } from '@cssl/shared-types';

/** Business error with a stable, translatable code (rules §10, §11). */
export class AppError extends Error {
  constructor(
    public readonly code: ErrorCode,
    public readonly status: number = HttpStatus.UNPROCESSABLE_ENTITY,
    public readonly params?: Record<string, unknown>,
    public readonly details?: { field: string; code: string; params?: Record<string, unknown> }[],
  ) {
    super(code);
  }
}

export const notFound = (entity: string) => new AppError('NOT_FOUND', HttpStatus.NOT_FOUND, { entity });
export const forbidden = (code: ErrorCode = 'FORBIDDEN', params?: Record<string, unknown>) =>
  new AppError(code, HttpStatus.FORBIDDEN, params);
export const conflict = (code: ErrorCode = 'CONFLICT', params?: Record<string, unknown>) =>
  new AppError(code, HttpStatus.CONFLICT, params);
export const invalid = (code: ErrorCode, params?: Record<string, unknown>) =>
  new AppError(code, HttpStatus.UNPROCESSABLE_ENTITY, params);

/** Database exceptions raised as CSSL_<CODE> and their HTTP status. */
const DB_STATUS: Partial<Record<string, number>> = {
  DUPLICATE_POSTING: HttpStatus.CONFLICT,
  ALREADY_REVERSED: HttpStatus.CONFLICT,
  MAKER_CANNOT_CHECK: HttpStatus.FORBIDDEN,
  IMMUTABLE_RECORD: HttpStatus.CONFLICT,
  VOUCHER_NOT_FOUND: HttpStatus.NOT_FOUND,
  ACCOUNT_NOT_FOUND: HttpStatus.NOT_FOUND,
  BRANCH_DAY_CLOSED: HttpStatus.CONFLICT,
  FINANCIAL_YEAR_CLOSED: HttpStatus.CONFLICT,
  PERIOD_CLOSED: HttpStatus.CONFLICT,
  SERVICE_REQUEST_NOT_OPEN: HttpStatus.CONFLICT,
};

export function fromDatabaseMessage(message: string): AppError | null {
  const m = /CSSL_([A-Z0-9_]+)/.exec(message);
  if (!m) return null;
  const code = m[1] as ErrorCode;
  return new AppError(code, DB_STATUS[code] ?? HttpStatus.UNPROCESSABLE_ENTITY);
}
