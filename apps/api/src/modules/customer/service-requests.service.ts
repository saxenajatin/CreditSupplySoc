import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma, type ServiceRequest, type ServiceRequestStatus } from '@prisma/client';
import type {
  ServiceRequestCreateInput,
  ServiceRequestListQuery,
  ServiceRequestStatusInput,
} from '@cssl/shared-validation';
import { toDbDate } from '@cssl/database';
import { PrismaService, Tx } from '../../prisma/prisma.service';
import { AppError, notFound } from '../../common/errors';
import { Principal } from '../rbac/principal';
import { AccessService } from '../rbac/access.service';
import { AuditService } from '../audit/audit.service';
import { SocietyClock } from '../society/society-clock.service';
import { CustomerService } from './customer.service';

const CLOSED: ServiceRequestStatus[] = ['RESOLVED', 'REJECTED', 'CANCELLED'];
/** Accounts the branch can still close at the member's request. */
const CLOSABLE_STATUSES = ['ACTIVE', 'FROZEN', 'MATURED'];

/**
 * Service requests (Phase 15): raised by a member in the customer app, answered by staff in the admin web.
 * Nothing here moves money or changes a member's records; staff do the actual work through the normal screens
 * (closures through maker-checker) and reply in the request's conversation, which is append-only.
 */
@Injectable()
export class ServiceRequestsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly clock: SocietyClock,
    private readonly customer: CustomerService,
  ) {}

  /** Lock the request row so a member's cancel and a staff answer cannot cross. */
  private async lock(tx: Tx, id: string): Promise<ServiceRequest> {
    await tx.$queryRaw`SELECT id FROM cssl_service_requests WHERE id = ${id}::uuid FOR UPDATE`;
    const r = await tx.serviceRequest.findUnique({ where: { id } });
    if (!r) throw notFound('serviceRequest');
    return r;
  }

  private assertOpen(r: ServiceRequest) {
    if (CLOSED.includes(r.status)) throw new AppError('SERVICE_REQUEST_NOT_OPEN', HttpStatus.CONFLICT, { status: r.status });
  }

  private async withMessages(id: string, audience: 'CUSTOMER' | 'STAFF') {
    const r = await this.prisma.serviceRequest.findUniqueOrThrow({
      where: { id },
      include: {
        messages: { orderBy: { created_at: 'asc' } },
        member: { select: { id: true, member_no: true, full_name: true, full_name_gu: true, mobile: true } },
        branch: { select: { id: true, code: true, name: true, name_gu: true } },
      },
    });
    const staffIds = [...new Set([...r.messages.filter((m) => m.author_type === 'STAFF').map((m) => m.author_id), r.closed_by].filter(Boolean) as string[])];
    const staff = new Map(
      (await this.prisma.user.findMany({ where: { id: { in: staffIds }, user_type: 'STAFF' }, select: { id: true, full_name: true, full_name_gu: true } })).map((u) => [u.id, u]),
    );
    const { member, ...rest } = r;
    return {
      ...rest,
      // The member sees who answered by name only; staff also see the member's number and mobile.
      member: audience === 'STAFF' ? member : undefined,
      messages: r.messages.map((m) => ({
        id: m.id, author_type: m.author_type, body: m.body, status_to: m.status_to, created_at: m.created_at,
        author_name: m.author_type === 'STAFF' ? staff.get(m.author_id)?.full_name ?? null : null,
        author_name_gu: m.author_type === 'STAFF' ? staff.get(m.author_id)?.full_name_gu ?? null : null,
      })),
    };
  }

  // ── Customer side ─────────────────────────────────────────────────────────
  async listOwn(p: Principal) {
    const memberId = this.customer.memberId(p);
    return this.prisma.serviceRequest.findMany({
      where: { member_id: memberId },
      orderBy: { created_at: 'desc' },
      take: 200,
      select: {
        id: true, request_no: true, request_type: true, account_type: true, account_no: true, subject: true, status: true,
        created_at: true, updated_at: true, closed_at: true, _count: { select: { messages: true } },
      },
    });
  }

  async getOwn(p: Principal, id: string) {
    const memberId = this.customer.memberId(p);
    const r = await this.prisma.serviceRequest.findFirst({ where: { id, member_id: memberId }, select: { id: true } });
    if (!r) throw notFound('serviceRequest');
    return this.withMessages(id, 'CUSTOMER');
  }

  async create(p: Principal, dto: ServiceRequestCreateInput) {
    const memberId = this.customer.memberId(p);
    const member = await this.prisma.member.findUniqueOrThrow({ where: { id: memberId }, select: { status: true, branch_id: true } });
    if (member.status !== 'ACTIVE') throw new AppError('MEMBER_NOT_ACTIVE', HttpStatus.CONFLICT);
    let account: { accountNo: string | null } | null = null;
    if (dto.accountType && dto.accountId) {
      const own = await this.customer.own(p, dto.accountType, dto.accountId).catch(() => {
        throw new AppError('SERVICE_REQUEST_ACCOUNT_INVALID', HttpStatus.UNPROCESSABLE_ENTITY);
      });
      if (dto.requestType === 'ACCOUNT_CLOSURE' && !CLOSABLE_STATUSES.includes(own.status)) {
        throw new AppError('SERVICE_REQUEST_ACCOUNT_INVALID', HttpStatus.UNPROCESSABLE_ENTITY, { status: own.status });
      }
      account = own;
    }
    const today = await this.clock.today();
    return this.prisma.tx(async (tx) => {
      // One open request of a kind per account: a second closure request for the same account adds nothing.
      if (dto.accountId) {
        await tx.$queryRaw`SELECT id FROM cssl_members WHERE id = ${memberId}::uuid FOR UPDATE`;
        const open = await tx.serviceRequest.findFirst({
          where: { member_id: memberId, request_type: dto.requestType, account_id: dto.accountId, status: { in: ['OPEN', 'IN_PROGRESS'] } },
          select: { request_no: true },
        });
        if (open) throw new AppError('SERVICE_REQUEST_DUPLICATE', HttpStatus.CONFLICT, { requestNo: open.request_no });
      }
      const [{ n }] = await tx.$queryRaw<{ n: string }[]>`SELECT cssl_fn_next_number('SERVICE_REQUEST', ${member.branch_id}::uuid, ${today}::date) AS n`;
      const row = await tx.serviceRequest.create({
        data: {
          request_no: n, member_id: memberId, branch_id: member.branch_id, request_type: dto.requestType,
          account_type: dto.accountType ?? null, account_id: dto.accountId ?? null, account_no: account?.accountNo ?? null,
          from_date: dto.fromDate ? toDbDate(dto.fromDate) : null, to_date: dto.toDate ? toDbDate(dto.toDate) : null,
          subject: dto.subject, description: dto.description, created_by: p.userId,
        },
      });
      await this.audit.record({ action: 'customer.serviceRequest', entityType: 'SERVICE_REQUEST', entityId: row.id, branchId: row.branch_id, after: row }, tx);
      return row;
    });
  }

  async addOwnMessage(p: Principal, id: string, body: string) {
    const memberId = this.customer.memberId(p);
    await this.prisma.tx(async (tx) => {
      const r = await this.lock(tx, id);
      if (r.member_id !== memberId) throw notFound('serviceRequest');
      this.assertOpen(r);
      await tx.serviceRequestMessage.create({ data: { request_id: id, author_type: 'CUSTOMER', author_id: p.userId, body } });
      await tx.serviceRequest.update({ where: { id }, data: { updated_at: new Date() } });
    });
    return this.withMessages(id, 'CUSTOMER');
  }

  async cancelOwn(p: Principal, id: string, reason?: string | null) {
    const memberId = this.customer.memberId(p);
    await this.prisma.tx(async (tx) => {
      const r = await this.lock(tx, id);
      if (r.member_id !== memberId) throw notFound('serviceRequest');
      this.assertOpen(r);
      await tx.serviceRequestMessage.create({ data: { request_id: id, author_type: 'CUSTOMER', author_id: p.userId, body: reason ?? null, status_to: 'CANCELLED' } });
      await tx.serviceRequest.update({ where: { id }, data: { status: 'CANCELLED', closed_at: new Date(), closed_by: p.userId } });
      await this.audit.record({ action: 'customer.serviceRequestCancel', entityType: 'SERVICE_REQUEST', entityId: id, branchId: r.branch_id, before: { status: r.status }, after: { status: 'CANCELLED' } }, tx);
    });
    return this.withMessages(id, 'CUSTOMER');
  }

  // ── Staff side ────────────────────────────────────────────────────────────
  async list(p: Principal, q: ServiceRequestListQuery) {
    if (q.branchId) this.access.assert(p, 'serviceRequests.view', { branchId: q.branchId });
    const search = q.q?.trim();
    const where: Prisma.ServiceRequestWhereInput = {
      ...this.access.branchFilter(p, 'serviceRequests.view'),
      ...(q.branchId ? { branch_id: q.branchId } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.requestType ? { request_type: q.requestType } : {}),
      ...(search
        ? {
          OR: [
            { request_no: { contains: search, mode: 'insensitive' } },
            { member: { member_no: { contains: search, mode: 'insensitive' } } },
            { member: { full_name: { contains: search, mode: 'insensitive' } } },
          ],
        }
        : {}),
    };
    const [data, total] = await Promise.all([
      this.prisma.serviceRequest.findMany({
        where,
        // Open work first (oldest waiting first), then the rest newest first.
        orderBy: [{ closed_at: { sort: 'desc', nulls: 'first' } }, { created_at: 'asc' }],
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
        include: {
          member: { select: { id: true, member_no: true, full_name: true, full_name_gu: true } },
          branch: { select: { code: true, name: true, name_gu: true } },
          _count: { select: { messages: true } },
        },
      }),
      this.prisma.serviceRequest.count({ where }),
    ]);
    return { data, page: q.page, pageSize: q.pageSize, total };
  }

  /** Number of requests waiting for staff (OPEN) in the branches the user can see: for the sidebar badge. */
  async openCount(p: Principal) {
    return { open: await this.prisma.serviceRequest.count({ where: { ...this.access.branchFilter(p, 'serviceRequests.view'), status: 'OPEN' } }) };
  }

  async get(p: Principal, id: string) {
    const r = await this.prisma.serviceRequest.findUnique({ where: { id }, select: { branch_id: true } });
    if (!r) throw notFound('serviceRequest');
    this.access.assert(p, 'serviceRequests.view', { branchId: r.branch_id });
    return this.withMessages(id, 'STAFF');
  }

  /** A staff reply. Answering an OPEN request also takes it IN_PROGRESS. */
  async reply(p: Principal, id: string, body: string) {
    await this.prisma.tx(async (tx) => {
      const r = await this.lock(tx, id);
      this.access.assert(p, 'serviceRequests.manage', { branchId: r.branch_id });
      this.assertOpen(r);
      const take = r.status === 'OPEN';
      await tx.serviceRequestMessage.create({
        data: { request_id: id, author_type: 'STAFF', author_id: p.userId, body, status_to: take ? 'IN_PROGRESS' : null },
      });
      await tx.serviceRequest.update({ where: { id }, data: take ? { status: 'IN_PROGRESS' } : { updated_at: new Date() } });
    });
    return this.withMessages(id, 'STAFF');
  }

  async setStatus(p: Principal, id: string, dto: ServiceRequestStatusInput) {
    await this.prisma.tx(async (tx) => {
      const r = await this.lock(tx, id);
      this.access.assert(p, 'serviceRequests.manage', { branchId: r.branch_id });
      this.assertOpen(r);
      if (dto.status === r.status) throw new AppError('SERVICE_REQUEST_NOT_OPEN', HttpStatus.CONFLICT, { status: r.status });
      const closing = dto.status !== 'IN_PROGRESS';
      await tx.serviceRequestMessage.create({
        data: { request_id: id, author_type: 'STAFF', author_id: p.userId, body: dto.message ?? null, status_to: dto.status },
      });
      await tx.serviceRequest.update({
        where: { id },
        data: closing ? { status: dto.status, resolution: dto.message ?? null, closed_at: new Date(), closed_by: p.userId } : { status: dto.status },
      });
      await this.audit.record({ action: 'serviceRequests.status', entityType: 'SERVICE_REQUEST', entityId: id, branchId: r.branch_id, before: { status: r.status }, after: { status: dto.status, message: dto.message ?? null } }, tx);
    });
    return this.withMessages(id, 'STAFF');
  }
}
