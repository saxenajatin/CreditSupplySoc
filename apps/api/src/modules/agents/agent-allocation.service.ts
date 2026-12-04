import { HttpStatus, Injectable } from '@nestjs/common';
import type { Agent, AgentAccountType, AgentAllocation } from '@prisma/client';
import { fromDbDate, toDbDate } from '@cssl/database';
import { PrismaService, Tx } from '../../prisma/prisma.service';
import { AppError } from '../../common/errors';

type Db = Tx | PrismaService;

/** What the agents module needs to know about an RD, loan or savings account. */
export interface AccountRef {
  type: AgentAccountType;
  id: string;
  branchId: string;
  memberId: string;
  accountNo: string | null;
  status: string;
  /** The account can still take collections. */
  live: boolean;
  /** Not closed or rejected: the account can be allocated. */
  open: boolean;
}

const LIVE: Record<AgentAccountType, string[]> = { RD: ['ACTIVE', 'MATURED'], LOAN: ['ACTIVE'], SAVINGS: ['ACTIVE', 'FROZEN'] };
const ENDED = ['CLOSED', 'REJECTED', 'CANCELLED'];

/**
 * Account allocations (which agent collects for which account). The allocation table is the single source of truth
 * for collections; an RD account's `agent_user_id` is kept in step for the RD screens and reports.
 */
@Injectable()
export class AgentAllocationService {
  constructor(private readonly prisma: PrismaService) {}

  async account(db: Db, type: AgentAccountType, id: string): Promise<AccountRef | null> {
    const select = { id: true, branch_id: true, member_id: true, account_no: true, status: true } as const;
    const row =
      type === 'RD' ? await db.rdAccount.findUnique({ where: { id }, select })
        : type === 'LOAN' ? await db.loanAccount.findUnique({ where: { id }, select })
          : await db.savingsAccount.findUnique({ where: { id }, select });
    if (!row) return null;
    return {
      type, id: row.id, branchId: row.branch_id, memberId: row.member_id, accountNo: row.account_no, status: row.status,
      live: LIVE[type].includes(row.status), open: !ENDED.includes(row.status),
    };
  }

  current(db: Db, type: AgentAccountType, accountId: string) {
    return db.agentAllocation.findFirst({ where: { account_type: type, account_id: accountId, active_slot: 1 } });
  }

  /** Allocate an account to an agent from `fromDate`, ending any current allocation on the same date. */
  async allocate(tx: Tx, agent: Agent, acc: AccountRef, fromDate: string, reason: string | null, userId: string) {
    if (agent.status !== 'ACTIVE') throw new AppError('AGENT_INACTIVE', HttpStatus.CONFLICT);
    if (!acc.open) throw new AppError('AGENT_ALLOCATION_INVALID', HttpStatus.UNPROCESSABLE_ENTITY, { reason: 'ACCOUNT_CLOSED' });
    if (acc.branchId !== agent.branch_id) throw new AppError('AGENT_ALLOCATION_INVALID', HttpStatus.UNPROCESSABLE_ENTITY, { reason: 'OTHER_BRANCH' });
    // Serialise allocation changes of one account.
    await this.lockAccount(tx, acc);
    const current = await this.current(tx, acc.type, acc.id);
    if (current?.agent_id === agent.id) throw new AppError('AGENT_ALLOCATION_INVALID', HttpStatus.CONFLICT, { reason: 'ALREADY_ALLOCATED' });
    if (current) await this.endRow(tx, current, fromDate, reason, userId, false);
    const row = await tx.agentAllocation.create({
      data: {
        agent_id: agent.id, branch_id: acc.branchId, account_type: acc.type, account_id: acc.id, member_id: acc.memberId,
        from_date: toDbDate(fromDate), active_slot: 1, reason, created_by: userId,
      },
    });
    if (acc.type === 'RD') await tx.rdAccount.update({ where: { id: acc.id }, data: { agent_user_id: agent.user_id, updated_by: userId } });
    return row;
  }

  /** End an allocation on `toDate` (not before its start). */
  async end(tx: Tx, allocation: AgentAllocation, toDate: string, reason: string | null, userId: string) {
    if (allocation.active_slot !== 1) throw new AppError('AGENT_ALLOCATION_INVALID', HttpStatus.CONFLICT, { reason: 'NOT_CURRENT' });
    return this.endRow(tx, allocation, toDate, reason, userId, true);
  }

  private async endRow(tx: Tx, allocation: AgentAllocation, toDate: string, reason: string | null, userId: string, clearRd: boolean) {
    const from = fromDbDate(allocation.from_date);
    const ended = await tx.agentAllocation.update({
      where: { id: allocation.id },
      data: { to_date: toDbDate(toDate < from ? from : toDate), active_slot: null, end_reason: reason, ended_at: new Date(), ended_by: userId },
    });
    if (clearRd && allocation.account_type === 'RD') {
      await tx.rdAccount.updateMany({ where: { id: allocation.account_id }, data: { agent_user_id: null, updated_by: userId } });
    }
    return ended;
  }

  /**
   * The RD screens changed an account's agent (assignment, opening or renewal). Mirror it: end the current allocation
   * and, when the user has an active agent record in the account's branch, allocate the account to that agent.
   */
  async syncRd(tx: Tx, rdAccountId: string, agentUserId: string | null, date: string, userId: string, reason: string | null) {
    const acc = await this.account(tx, 'RD', rdAccountId);
    if (!acc) return;
    await this.lockAccount(tx, acc);
    const current = await this.current(tx, 'RD', rdAccountId);
    const agent = agentUserId ? await tx.agent.findUnique({ where: { user_id: agentUserId } }) : null;
    const target = agent && agent.status === 'ACTIVE' && agent.branch_id === acc.branchId ? agent : null;
    if (current && current.agent_id === target?.id) return;
    if (current) await this.endRow(tx, current, date, reason, userId, false);
    if (target && acc.open) {
      await tx.agentAllocation.create({
        data: {
          agent_id: target.id, branch_id: acc.branchId, account_type: 'RD', account_id: acc.id, member_id: acc.memberId,
          from_date: toDbDate(date), active_slot: 1, reason, created_by: userId,
        },
      });
    }
  }

  /**
   * A new agent record takes over the RD accounts already assigned to its user in the RD screens. The user was already
   * collecting for them, so each allocation starts at the later of the joining date and the account's opening date.
   */
  async importRdAssignments(tx: Tx, agent: Agent, date: string, userId: string) {
    const rows = await tx.rdAccount.findMany({
      where: { agent_user_id: agent.user_id, branch_id: agent.branch_id, status: { notIn: ['CLOSED', 'REJECTED'] } },
      select: { id: true, member_id: true, branch_id: true, opened_date: true },
    });
    const joined = fromDbDate(agent.joining_date);
    let imported = 0;
    for (const r of rows) {
      if (await this.current(tx, 'RD', r.id)) continue;
      const opened = fromDbDate(r.opened_date);
      const from = [joined, opened].reduce((a, b) => (a > b ? a : b));
      await tx.agentAllocation.create({
        data: {
          agent_id: agent.id, branch_id: r.branch_id, account_type: 'RD', account_id: r.id, member_id: r.member_id,
          from_date: toDbDate(from > date ? date : from), active_slot: 1, reason: 'RD agent assignment', created_by: userId,
        },
      });
      imported++;
    }
    return imported;
  }

  private async lockAccount(tx: Tx, acc: Pick<AccountRef, 'type' | 'id'>) {
    if (acc.type === 'RD') await tx.$queryRaw`SELECT id FROM cssl_rd_accounts WHERE id = ${acc.id}::uuid FOR UPDATE`;
    else if (acc.type === 'LOAN') await tx.$queryRaw`SELECT id FROM cssl_loan_accounts WHERE id = ${acc.id}::uuid FOR UPDATE`;
    else await tx.$queryRaw`SELECT id FROM cssl_savings_accounts WHERE id = ${acc.id}::uuid FOR UPDATE`;
  }
}
