import { CallHandler, ExecutionContext, Injectable, NestInterceptor, StreamableFile } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { map, Observable } from 'rxjs';

/** snake_case → camelCase. A leading underscore is kept: Prisma's `_count` stays `_count` (not `Count`). */
const toCamel = (k: string) => k.replace(/(?<!^)_([a-z0-9])/g, (_, c: string) => c.toUpperCase());

/** Keys whose Date values are business dates (DATE columns): rendered as YYYY-MM-DD, never shifted. */
const isDateKey = (k: string) => /(date|Date|_on|dob|effective_from|effectiveFrom)$/.test(k);

/**
 * Deep response serialiser (rules §3, §4, §11):
 *  - snake_case keys → camelCase
 *  - Prisma Decimal → string (never a JSON number)
 *  - DATE columns → 'YYYY-MM-DD'; timestamps → ISO-8601 UTC
 *  - BigInt → string
 */
export function serialize(value: unknown, key = ''): unknown {
  if (value === null || value === undefined) return value;
  if (Prisma.Decimal.isDecimal(value)) return (value as Prisma.Decimal).toFixed();
  if (value instanceof Date) return isDateKey(key) ? value.toISOString().slice(0, 10) : value.toISOString();
  if (typeof value === 'bigint') return value.toString();
  if (Buffer.isBuffer(value)) return value;
  if (Array.isArray(value)) return value.map((v) => serialize(v, key));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === 'password_hash' || k === 'pin_hash' || k === 'aadhaar_encrypted' || k === 'document_no_encrypted' || k === 'code_hash' || k === 'token_hash') continue;
      out[toCamel(k)] = serialize(v, k);
    }
    return out;
  }
  return value;
}

@Injectable()
export class SerializeInterceptor implements NestInterceptor {
  intercept(_context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(map((data) => (data instanceof StreamableFile ? data : serialize(data))));
  }
}
