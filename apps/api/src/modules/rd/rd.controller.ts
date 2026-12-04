import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query, Res, StreamableFile } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import type { Response } from 'express';
import {
  rdAgentSchema,
  rdClosureSchema,
  rdCollectionSchema,
  rdListQuerySchema,
  rdOpenSchema,
  rdPreviewSchema,
  rdSchemeSchema,
  rdStatusRunSchema,
  zDocLanguage,
  zIsoDate,
  zUuid,
} from '@cssl/shared-validation';
import { Audit, CurrentUser, Idempotent, RequirePermission } from '../../common/decorators';
import { AppError } from '../../common/errors';
import { Principal } from '../rbac/principal';
import { AccessService } from '../rbac/access.service';
import { DocumentsService } from '../documents/documents.service';
import { RdService } from './rd.service';

class SchemeDto extends createZodDto(rdSchemeSchema) {}
class PreviewDto extends createZodDto(rdPreviewSchema) {}
class ListDto extends createZodDto(rdListQuerySchema) {}
class OpenDto extends createZodDto(rdOpenSchema) {}
class CollectionDto extends createZodDto(rdCollectionSchema) {}
class ClosureDto extends createZodDto(rdClosureSchema) {}
class AgentDto extends createZodDto(rdAgentSchema) {}
class StatusRunDto extends createZodDto(rdStatusRunSchema) {}
class AgentsQueryDto extends createZodDto(z.object({ branchId: zUuid })) {}
class QuoteQueryDto extends createZodDto(
  z.object({ closureDate: zIsoDate.optional(), waiveLateFee: z.preprocess((v) => v === 'true' || v === true, z.boolean()).optional() }),
) {}
class PdfQueryDto extends createZodDto(z.object({ lang: zDocLanguage.optional() })) {}

@ApiTags('rd')
@ApiBearerAuth()
@Controller('rd')
export class RdController {
  constructor(
    private readonly rd: RdService,
    private readonly access: AccessService,
    private readonly documents: DocumentsService,
  ) {}

  // ── Schemes ───────────────────────────────────────────────────────────────
  @Get('schemes')
  @RequirePermission('rd.view')
  schemes() {
    return this.rd.schemes();
  }

  @Post('schemes')
  @RequirePermission('rd.schemes.manage')
  createScheme(@CurrentUser() p: Principal, @Body() dto: SchemeDto) {
    return this.rd.createScheme(p, dto);
  }

  @Put('schemes/:id')
  @RequirePermission('rd.schemes.manage')
  updateScheme(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SchemeDto) {
    return this.rd.updateScheme(p, id, dto);
  }

  /** Installment schedule, maturity date and projected maturity for an account that is about to be opened. */
  @Post('preview')
  @RequirePermission('rd.open')
  preview(@CurrentUser() p: Principal, @Body() dto: PreviewDto) {
    return this.rd.preview(p, dto);
  }

  /** Field agents an account of the branch can be assigned to. */
  @Get('agents')
  @RequirePermission('rd.view')
  agents(@CurrentUser() p: Principal, @Query() q: AgentsQueryDto) {
    this.access.assert(p, 'rd.view', { branchId: q.branchId });
    return this.rd.agents(q.branchId);
  }

  // ── Status job ────────────────────────────────────────────────────────────
  /** Queue a status refresh: matured accounts and missed / default tracking as of today. Safe to repeat. */
  @Post('status-runs')
  @Idempotent()
  @RequirePermission('rd.status.run')
  @Audit('rd.statusRun')
  startRun(@CurrentUser() p: Principal, @Body() dto: StatusRunDto) {
    return this.rd.startStatusRun(p, dto);
  }

  @Get('status-runs')
  @RequirePermission('rd.view')
  runs(@CurrentUser() p: Principal) {
    return this.rd.statusRuns(p);
  }

  @Get('status-runs/:id')
  @RequirePermission('rd.view')
  run(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.rd.statusRun(p, id);
  }

  // ── Accounts ──────────────────────────────────────────────────────────────
  @Get('accounts')
  @RequirePermission('rd.view')
  list(@CurrentUser() p: Principal, @Query() q: ListDto) {
    return this.rd.list(p, q);
  }

  /** Opening request. The schedule is generated now; the first collection is posted when the request is approved. */
  @Post('accounts')
  @Idempotent()
  @RequirePermission('rd.open')
  @Audit('rd.openRequest')
  open(@CurrentUser() p: Principal, @Body() dto: OpenDto) {
    return this.rd.open(p, dto);
  }

  @Get('accounts/:id')
  @RequirePermission('rd.view')
  get(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.rd.get(p, id);
  }

  @Get('accounts/:id/transactions')
  @RequirePermission('rd.view')
  transactions(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.rd.transactions(p, id);
  }

  @Post('accounts/:id/collections')
  @Idempotent()
  @RequirePermission('rd.collect')
  @Audit('rd.collection')
  collect(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CollectionDto) {
    return this.rd.collect(p, id, dto);
  }

  /** What a maturity or premature closure on the date would pay. */
  @Get('accounts/:id/closure-quote')
  @RequirePermission('rd.view')
  quote(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Query() q: QuoteQueryDto) {
    return this.rd.closureQuote(p, id, q.closureDate, q.waiveLateFee ?? false);
  }

  @Post('accounts/:id/closure')
  @Idempotent()
  @RequirePermission('rd.close')
  @Audit('rd.closureRequest')
  close(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ClosureDto) {
    return this.rd.requestClosure(p, id, dto);
  }

  @Put('accounts/:id/agent')
  @RequirePermission('rd.agents.assign')
  assignAgent(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AgentDto) {
    return this.rd.assignAgent(p, id, dto);
  }

  /** Passbook or deposit certificate PDF in en, gu or en+gu. */
  @Get('accounts/:id/pdf/:doc')
  @RequirePermission('rd.view')
  async pdf(
    @CurrentUser() p: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('doc') doc: string,
    @Query() q: PdfQueryDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    if (doc !== 'passbook' && doc !== 'certificate') throw new AppError('NOT_FOUND', 404, { document: doc });
    const data = await this.rd.documentData(p, id);
    const { buffer, filename } = await this.documents.rdDocument(doc, data, q.lang);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
    return new StreamableFile(buffer);
  }
}
