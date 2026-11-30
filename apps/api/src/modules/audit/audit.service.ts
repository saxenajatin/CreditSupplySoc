import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService, Tx } from '../../prisma/prisma.service';
import { ctx } from '../../common/request-context';

const SENSITIVE = /password|pin|otp|token|secret|aadhaar|code_hash|encrypted/i;

/** Remove secrets and sensitive identifiers before anything is written to the audit trail. */
export function redact(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined || depth > 6) return value;
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (typeof value === 'object' && !(value instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SENSITIVE.test(k) ? '[REDACTED]' : redact(v, depth + 1);
    }
    return out;
  }
  return value;
}

export interface AuditEntry {
  action: string;
  entityType?: string;
  entityId?: string | null;
  branchId?: string | null;
  before?: unknown;
  after?: unknown;
  success?: boolean;
  errorCode?: string;
  userId?: string | null;
}

/** Append-only audit trail (cssl_audit_logs; update/delete blocked by trigger). */
@Injectable()
export class AuditService {
  private readonly logger = new Logger('Audit');
  constructor(private readonly prisma: PrismaService) {}

  async record(entry: AuditEntry, tx?: Tx) {
    const c = ctx();
    const data: Prisma.AuditLogUncheckedCreateInput = {
      action: entry.action,
      entity_type: entry.entityType ?? null,
      entity_id: entry.entityId ?? null,
      branch_id: entry.branchId ?? null,
      before_data: entry.before === undefined ? Prisma.JsonNull : (JSON.parse(JSON.stringify(redact(entry.before))) as Prisma.InputJsonValue),
      after_data: entry.after === undefined ? Prisma.JsonNull : (JSON.parse(JSON.stringify(redact(entry.after))) as Prisma.InputJsonValue),
      success: entry.success ?? true,
      error_code: entry.errorCode ?? null,
      user_id: entry.userId ?? c?.principal?.userId ?? null,
      user_type: c?.principal?.userType ?? null,
      ip_address: c?.ip ?? null,
      user_agent: c?.userAgent ?? null,
      device_id: c?.deviceId ?? null,
      trace_id: c?.traceId ?? null,
    };
    try {
      await (tx ?? this.prisma).auditLog.create({ data });
    } catch (e) {
      // Audit failures inside a transaction must fail the transaction; outside, log loudly.
      if (tx) throw e;
      this.logger.error(`Failed to write audit log: ${(e as Error).message}`);
    }
  }
}
