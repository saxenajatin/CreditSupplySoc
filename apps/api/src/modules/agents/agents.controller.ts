import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query, Res, StreamableFile } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import type { Response } from 'express';
import {
  agentAllocationSchema,
  agentAreaSchema,
  agentAttendanceSchema,
  agentCollectionSchema,
  agentListQuerySchema,
  agentSchema,
  agentSettlementSchema,
  agentTargetSchema,
  allocatableQuerySchema,
  allocationEndSchema,
  attendanceQuerySchema,
  collectionListQuerySchema,
  collectionSummaryQuerySchema,
  collectionVerifySchema,
  commissionListQuerySchema,
  commissionPaymentSchema,
  commissionPlanSchema,
  commissionRunSchema,
  monthQuerySchema,
  settlementListQuerySchema,
  zDocLanguage,
  zReceiptPaper,
  zIsoDate,
  zMonth,
  zOptionalUuid,
  zUuid,
} from '@cssl/shared-validation';
import { Audit, CurrentUser, Idempotent, Public, RequirePermission } from '../../common/decorators';
import { Principal } from '../rbac/principal';
import { DocumentsService } from '../documents/documents.service';
import { AgentsService } from './agents.service';
import { CollectionsService } from './collections.service';
import { CounterService } from '../counter/counter.service';

class AreaDto extends createZodDto(agentAreaSchema) {}
class PlanDto extends createZodDto(commissionPlanSchema) {}
class AgentDto extends createZodDto(agentSchema) {}
class AgentListDto extends createZodDto(agentListQuerySchema) {}
class AllocationDto extends createZodDto(agentAllocationSchema) {}
class AllocationEndDto extends createZodDto(allocationEndSchema) {}
class AllocatableQueryDto extends createZodDto(allocatableQuerySchema) {}
class TargetDto extends createZodDto(agentTargetSchema) {}
class AttendanceDto extends createZodDto(agentAttendanceSchema) {}
class AttendanceQueryDto extends createZodDto(attendanceQuerySchema) {}
class MonthQueryDto extends createZodDto(monthQuerySchema) {}
class CollectionDto extends createZodDto(agentCollectionSchema) {}
class VerifyDto extends createZodDto(collectionVerifySchema) {}
class CollectionListDto extends createZodDto(collectionListQuerySchema) {}
class SummaryQueryDto extends createZodDto(collectionSummaryQuerySchema) {}
class SettlementDto extends createZodDto(agentSettlementSchema) {}
class SettlementListDto extends createZodDto(settlementListQuerySchema) {}
class CommissionRunDto extends createZodDto(commissionRunSchema) {}
class CommissionPayDto extends createZodDto(commissionPaymentSchema) {}
class CommissionListDto extends createZodDto(commissionListQuerySchema) {}
class BranchQueryDto extends createZodDto(z.object({ branchId: zUuid })) {}
class OptionalBranchQueryDto extends createZodDto(z.object({ branchId: zOptionalUuid })) {}
class AllocationListQueryDto extends createZodDto(z.object({ all: z.preprocess((v) => v === 'true' || v === true, z.boolean()).optional() })) {}
class AgentMonthQueryDto extends createZodDto(z.object({ month: zMonth.optional() })) {}
class PreviewQueryDto extends createZodDto(z.object({ upTo: zIsoDate.optional() })) {}
/** Receipt language and paper (A5 sheet, default; or a 58 / 80 mm thermal roll). */
class ReceiptQueryDto extends createZodDto(z.object({ lang: zDocLanguage.optional(), paper: zReceiptPaper.optional() })) {}

/** Per-route limit; RATE_LIMIT_SCALE (default 1) lets automated test suites raise it. */
const scaled = (n: number) => () => n * Number(process.env.RATE_LIMIT_SCALE ?? 1);

/**
 * Agents, collections, settlement and commission. Routes under `me/` are the signed-in agent's own records
 * (field agents hold agents.collect, not agents.view); the rest are the staff screens.
 */
@ApiTags('agents')
@ApiBearerAuth()
@Controller('agents')
export class AgentsController {
  constructor(
    private readonly agents: AgentsService,
    private readonly collections: CollectionsService,
    private readonly documents: DocumentsService,
  ) {}

  private async receipt(p: Principal, id: string, q: ReceiptQueryDto, res: Response) {
    const data = await this.collections.receiptData(p, id);
    const { buffer, filename } = await this.documents.agentReceipt(data, q.lang, q.paper);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
    return new StreamableFile(buffer);
  }

  /** Feature flags (`agent.features`): whether digital (UPI / bank transfer) collections are enabled. */
  @Get('features')
  @RequirePermission('agents.collect')
  features() {
    return this.agents.features();
  }

  // ── The signed-in agent ───────────────────────────────────────────────────
  /** The agent's own record: cash held, shortage, pending settlement, today's collections and attendance. */
  @Get('me')
  @RequirePermission('agents.collect')
  me(@CurrentUser() p: Principal) {
    return this.agents.me(p);
  }

  /** Accounts currently allocated to the agent. */
  @Get('me/accounts')
  @RequirePermission('agents.collect')
  myAccounts(@CurrentUser() p: Principal) {
    return this.agents.myAccounts(p);
  }

  @Post('me/check-in')
  @RequirePermission('agents.collect')
  @Audit('agents.checkIn')
  checkIn(@CurrentUser() p: Principal) {
    return this.agents.checkIn(p, 'IN');
  }

  @Post('me/check-out')
  @RequirePermission('agents.collect')
  @Audit('agents.checkOut')
  checkOut(@CurrentUser() p: Principal) {
    return this.agents.checkIn(p, 'OUT');
  }

  @Get('me/attendance')
  @RequirePermission('agents.collect')
  async myAttendance(@CurrentUser() p: Principal, @Query() q: AgentMonthQueryDto) {
    const own = await this.agents.ownAgent(p);
    return this.agents.agentAttendance(p, own.id, q.month);
  }

  @Get('me/collections')
  @RequirePermission('agents.collect')
  async myCollections(@CurrentUser() p: Principal, @Query() q: CollectionListDto) {
    const own = await this.agents.ownAgent(p);
    return this.collections.list(p, { ...q, agentId: own.id });
  }

  @Get('me/collections/:id/receipt')
  @RequirePermission('agents.collect')
  myReceipt(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Query() q: ReceiptQueryDto, @Res({ passthrough: true }) res: Response) {
    return this.receipt(p, id, q, res);
  }

  @Get('me/settlements')
  @RequirePermission('agents.collect')
  async mySettlements(@CurrentUser() p: Principal, @Query() q: SettlementListDto) {
    const own = await this.agents.ownAgent(p);
    return this.collections.settlements(p, { ...q, agentId: own.id });
  }

  /** Cash the agent has to hand in at the branch: posted cash collections not yet settled, and any pending settlement. */
  @Get('me/settlement-preview')
  @RequirePermission('agents.collect')
  async mySettlementPreview(@CurrentUser() p: Principal) {
    const own = await this.agents.ownAgent(p);
    return this.collections.settlementPreview(p, own.id);
  }

  @Get('me/commissions')
  @RequirePermission('agents.collect')
  async myCommissions(@CurrentUser() p: Principal, @Query() q: CommissionListDto) {
    const own = await this.agents.ownAgent(p);
    return this.collections.commissions(p, { ...q, agentId: own.id });
  }

  // ── Areas and commission plans ────────────────────────────────────────────
  @Get('areas')
  @RequirePermission('agents.view')
  areas(@CurrentUser() p: Principal, @Query() q: OptionalBranchQueryDto) {
    return this.agents.areas(p, q.branchId);
  }

  @Post('areas')
  @RequirePermission('agents.manage')
  @Audit('agents.areaCreate')
  createArea(@CurrentUser() p: Principal, @Body() dto: AreaDto) {
    return this.agents.createArea(p, dto);
  }

  @Put('areas/:id')
  @RequirePermission('agents.manage')
  @Audit('agents.areaUpdate')
  updateArea(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AreaDto) {
    return this.agents.updateArea(p, id, dto);
  }

  @Get('plans')
  @RequirePermission('agents.view')
  plans() {
    return this.agents.plans();
  }

  @Post('plans')
  @RequirePermission('agents.commission.manage')
  @Audit('agents.planCreate')
  createPlan(@CurrentUser() p: Principal, @Body() dto: PlanDto) {
    return this.agents.createPlan(p, dto);
  }

  /** Changes apply to commissions computed afterwards; computed commissions keep their rule snapshot. */
  @Put('plans/:id')
  @RequirePermission('agents.commission.manage')
  @Audit('agents.planUpdate')
  updatePlan(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PlanDto) {
    return this.agents.updatePlan(p, id, dto);
  }

  // ── Attendance register and reports ───────────────────────────────────────
  /** Active agents of the scope with their attendance on a date (default today). */
  @Get('attendance')
  @RequirePermission('agents.view')
  attendanceRegister(@CurrentUser() p: Principal, @Query() q: AttendanceQueryDto) {
    return this.agents.attendanceRegister(p, q.date, q.branchId);
  }

  /** Target vs achievement for a month. */
  @Get('reports/targets')
  @RequirePermission('agents.view')
  targetReport(@CurrentUser() p: Principal, @Query() q: MonthQueryDto) {
    return this.agents.targetReport(p, q);
  }

  /** Agent clearing position (cash held, pending settlement, shortage, commission payable) with ledger reconciliation. */
  @Get('reports/clearing')
  @RequirePermission('agents.view')
  clearingReport(@CurrentUser() p: Principal, @Query() q: OptionalBranchQueryDto) {
    return this.collections.clearingReport(p, q.branchId);
  }

  /** Collections per agent and mode for a date range. */
  @Get('reports/collections')
  @RequirePermission('agents.view')
  collectionSummary(@CurrentUser() p: Principal, @Query() q: SummaryQueryDto) {
    return this.collections.collectionSummary(p, q);
  }

  // ── Collections ───────────────────────────────────────────────────────────
  /**
   * Record a collection. CASH posts at once (agent clearing); UPI / bank transfer waits for verification.
   * `clientTxnId` is the client's transaction id: a repeat returns the original result (`duplicate: true`).
   */
  @Post('collections')
  @Idempotent()
  @RequirePermission('agents.collect')
  @Audit('agents.collect')
  collect(@CurrentUser() p: Principal, @Body() dto: CollectionDto) {
    return this.collections.collect(p, dto);
  }

  @Get('collections')
  @RequirePermission('agents.view')
  collectionList(@CurrentUser() p: Principal, @Query() q: CollectionListDto) {
    return this.collections.list(p, q);
  }

  @Get('collections/:id')
  @RequirePermission('agents.view')
  collection(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.collections.get(p, id);
  }

  /** Verify (post to the selected bank account) or reject a digital collection; not by the agent or the recorder. */
  @Post('collections/:id/verify')
  @Idempotent()
  @RequirePermission('agents.collections.verify')
  @Audit('agents.collectionVerify')
  verify(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: VerifyDto) {
    return this.collections.verify(p, id, dto);
  }

  /** Receipt PDF with a QR code linking to the public verification page. */
  @Get('collections/:id/receipt')
  @RequirePermission('agents.view')
  receiptPdf(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Query() q: ReceiptQueryDto, @Res({ passthrough: true }) res: Response) {
    return this.receipt(p, id, q, res);
  }

  // ── Settlements ───────────────────────────────────────────────────────────
  @Get('settlements')
  @RequirePermission('agents.view')
  settlements(@CurrentUser() p: Principal, @Query() q: SettlementListDto) {
    return this.collections.settlements(p, q);
  }

  @Get('settlements/:id')
  @RequirePermission('agents.view')
  settlement(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.collections.settlement(p, id);
  }

  // ── Commissions ───────────────────────────────────────────────────────────
  /** Compute commissions of a finished month and submit each for approval (AGENT_COMMISSION). */
  @Post('commissions/compute')
  @Idempotent()
  @RequirePermission('agents.commission.manage')
  @Audit('agents.commissionCompute')
  computeCommissions(@CurrentUser() p: Principal, @Body() dto: CommissionRunDto) {
    return this.collections.computeCommissions(p, dto);
  }

  @Get('commissions')
  @RequirePermission('agents.view')
  commissions(@CurrentUser() p: Principal, @Query() q: CommissionListDto) {
    return this.collections.commissions(p, q);
  }

  /** Pay an approved commission; part of the agent's cash shortage may be recovered from it. */
  @Post('commissions/:id/pay')
  @Idempotent()
  @RequirePermission('agents.commission.manage')
  @Audit('agents.commissionPay')
  payCommission(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CommissionPayDto) {
    return this.collections.payCommission(p, id, dto);
  }

  // ── Allocations ───────────────────────────────────────────────────────────
  @Post('allocations/:id/end')
  @RequirePermission('agents.manage')
  @Audit('agents.allocationEnd')
  endAllocation(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AllocationEndDto) {
    return this.agents.endAllocation(p, id, dto);
  }

  // ── Agent master ──────────────────────────────────────────────────────────
  /** Active staff users with the field agent role (for the branch) that have no agent record yet. */
  @Get('eligible-users')
  @RequirePermission('agents.manage')
  eligibleUsers(@CurrentUser() p: Principal, @Query() q: BranchQueryDto) {
    return this.agents.eligibleUsers(p, q.branchId);
  }

  @Get()
  @RequirePermission('agents.view')
  list(@CurrentUser() p: Principal, @Query() q: AgentListDto) {
    return this.agents.list(p, q);
  }

  /** Create an agent; RD accounts already assigned to the user in the RD screens are allocated to it. */
  @Post()
  @RequirePermission('agents.manage')
  @Audit('agents.create')
  create(@CurrentUser() p: Principal, @Body() dto: AgentDto) {
    return this.agents.create(p, dto);
  }

  @Get(':id')
  @RequirePermission('agents.view')
  get(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.agents.get(p, id);
  }

  @Put(':id')
  @RequirePermission('agents.manage')
  @Audit('agents.update')
  update(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AgentDto) {
    return this.agents.update(p, id, dto);
  }

  @Get(':id/allocations')
  @RequirePermission('agents.view')
  allocations(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Query() q: AllocationListQueryDto) {
    return this.agents.allocationList(p, id, q.all ?? false);
  }

  /** Open accounts of the agent's branch that match the search, with their current agent. */
  @Get(':id/allocatable')
  @RequirePermission('agents.manage')
  allocatable(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Query() q: AllocatableQueryDto) {
    return this.agents.allocatable(p, id, q.accountType, q.q);
  }

  /** Allocate an account to the agent (ending its current allocation, if any). */
  @Post(':id/allocations')
  @RequirePermission('agents.manage')
  @Audit('agents.allocate')
  allocate(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AllocationDto) {
    return this.agents.allocate(p, id, dto);
  }

  @Get(':id/targets')
  @RequirePermission('agents.view')
  targets(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.agents.targets(p, id);
  }

  /** Set the agent's target for a month (replaces an existing one). */
  @Put(':id/targets')
  @RequirePermission('agents.manage')
  @Audit('agents.target')
  setTarget(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: TargetDto) {
    return this.agents.setTarget(p, id, dto);
  }

  @Get(':id/attendance')
  @RequirePermission('agents.view')
  attendance(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Query() q: AgentMonthQueryDto) {
    return this.agents.agentAttendance(p, id, q.month);
  }

  @Post(':id/attendance')
  @RequirePermission('agents.attendance.manage')
  @Audit('agents.attendance')
  markAttendance(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AttendanceDto) {
    return this.agents.markAttendance(p, id, dto);
  }

  /** Cash the agent must hand in: posted cash collections not yet in a settlement. */
  @Get(':id/settlement-preview')
  @RequirePermission('agents.view')
  settlementPreview(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Query() q: PreviewQueryDto) {
    return this.collections.settlementPreview(p, id, q.upTo);
  }

  /** End-of-day settlement: records the cash received, any shortage or excess, and submits AGENT_SETTLEMENT. */
  @Post(':id/settlements')
  @Idempotent()
  @RequirePermission('agents.settle')
  @Audit('agents.settlementSubmit')
  submitSettlement(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SettlementDto) {
    return this.collections.submitSettlement(p, id, dto);
  }
}

/** Public receipt verification (the QR code on agent and counter receipts). Returns masked facts only. */
@ApiTags('public')
@Controller('public/receipts')
export class PublicReceiptsController {
  constructor(
    private readonly collections: CollectionsService,
    private readonly counter: CounterService,
  ) {}

  @Get(':token')
  @Public()
  @Throttle({ default: { limit: scaled(30), ttl: 60_000 } })
  async verify(@Param('token') token: string) {
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return { valid: false };
    const agent = await this.collections.verifyReceipt(token);
    if (agent.valid) return { ...agent, kind: 'AGENT' as const };
    return this.counter.verifyReceipt(token);
  }
}
