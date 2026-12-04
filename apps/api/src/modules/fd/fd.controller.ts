import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query, Res, StreamableFile } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import type { Response } from 'express';
import {
  FD_RENEWAL_MODES,
  fdClosureSchema,
  fdInterestPaymentSchema,
  fdInterestReportQuerySchema,
  fdListQuerySchema,
  fdMaturityQuerySchema,
  fdOpenSchema,
  fdPreviewSchema,
  fdRunSchema,
  fdSchemeSchema,
  tdsDeclarationQuerySchema,
  tdsDeclarationSchema,
  zDocLanguage,
  zIsoDate,
} from '@cssl/shared-validation';
import { Audit, CurrentUser, Idempotent, RequirePermission } from '../../common/decorators';
import { AppError } from '../../common/errors';
import { Principal } from '../rbac/principal';
import { DocumentsService } from '../documents/documents.service';
import { FdService } from './fd.service';

class SchemeDto extends createZodDto(fdSchemeSchema) {}
class PreviewDto extends createZodDto(fdPreviewSchema) {}
class ListDto extends createZodDto(fdListQuerySchema) {}
class OpenDto extends createZodDto(fdOpenSchema) {}
class InterestPaymentDto extends createZodDto(fdInterestPaymentSchema) {}
class ClosureDto extends createZodDto(fdClosureSchema) {}
class RunDto extends createZodDto(fdRunSchema) {}
class MaturityQueryDto extends createZodDto(fdMaturityQuerySchema) {}
class InterestReportQueryDto extends createZodDto(fdInterestReportQuerySchema) {}
class DeclarationDto extends createZodDto(tdsDeclarationSchema) {}
class DeclarationQueryDto extends createZodDto(tdsDeclarationQuerySchema) {}
class RevokeDto extends createZodDto(z.object({ reason: z.string().trim().max(500).nullish() })) {}
class QuoteQueryDto extends createZodDto(z.object({ closureDate: zIsoDate.optional(), renewalMode: z.enum(FD_RENEWAL_MODES).optional() })) {}
class PdfQueryDto extends createZodDto(z.object({ lang: zDocLanguage.optional() })) {}

@ApiTags('fd')
@ApiBearerAuth()
@Controller('fd')
export class FdController {
  constructor(
    private readonly fd: FdService,
    private readonly documents: DocumentsService,
  ) {}

  // ── Schemes ───────────────────────────────────────────────────────────────
  @Get('schemes')
  @RequirePermission('fd.view')
  schemes() {
    return this.fd.schemes();
  }

  @Post('schemes')
  @RequirePermission('fd.schemes.manage')
  createScheme(@CurrentUser() p: Principal, @Body() dto: SchemeDto) {
    return this.fd.createScheme(p, dto);
  }

  @Put('schemes/:id')
  @RequirePermission('fd.schemes.manage')
  updateScheme(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SchemeDto) {
    return this.fd.updateScheme(p, id, dto);
  }

  /** Contracted rate, maturity date and amount, and payout schedule for a deposit that is about to be opened. */
  @Post('preview')
  @RequirePermission('fd.open')
  preview(@CurrentUser() p: Principal, @Body() dto: PreviewDto) {
    return this.fd.preview(p, dto);
  }

  // ── Processing job ────────────────────────────────────────────────────────
  /** Queue a run: post payouts that are due and mark deposits that reached maturity, as of today. Safe to repeat. */
  @Post('runs')
  @Idempotent()
  @RequirePermission('fd.run')
  @Audit('fd.run')
  startRun(@CurrentUser() p: Principal, @Body() dto: RunDto) {
    return this.fd.startRun(p, dto);
  }

  @Get('runs')
  @RequirePermission('fd.view')
  runs(@CurrentUser() p: Principal) {
    return this.fd.runs(p);
  }

  @Get('runs/:id')
  @RequirePermission('fd.view')
  run(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.fd.run(p, id);
  }

  // ── Reports ───────────────────────────────────────────────────────────────
  /** Maturity register / reminder list (default: deposits maturing in the next 30 days). */
  @Get('maturities')
  @RequirePermission('fd.view')
  maturities(@CurrentUser() p: Principal, @Query() q: MaturityQueryDto) {
    return this.fd.maturities(p, q);
  }

  @Get('reports/interest-payable')
  @RequirePermission('fd.view')
  interestReport(@CurrentUser() p: Principal, @Query() q: InterestReportQueryDto) {
    return this.fd.interestReport(p, q);
  }

  // ── Form 15G / 15H ────────────────────────────────────────────────────────
  /** Financial years a declaration can be recorded for (id, code and dates only). */
  @Get('tds-declarations/financial-years')
  @RequirePermission('fd.view')
  declarationYears() {
    return this.fd.declarationYears();
  }

  @Get('tds-declarations')
  @RequirePermission('fd.view')
  declarations(@CurrentUser() p: Principal, @Query() q: DeclarationQueryDto) {
    return this.fd.declarations(p, q);
  }

  @Post('tds-declarations')
  @RequirePermission('fd.tds.manage')
  addDeclaration(@CurrentUser() p: Principal, @Body() dto: DeclarationDto) {
    return this.fd.addDeclaration(p, dto);
  }

  @Put('tds-declarations/:id/revoke')
  @RequirePermission('fd.tds.manage')
  revokeDeclaration(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RevokeDto) {
    return this.fd.revokeDeclaration(p, id, dto.reason);
  }

  // ── Accounts ──────────────────────────────────────────────────────────────
  @Get('accounts')
  @RequirePermission('fd.view')
  list(@CurrentUser() p: Principal, @Query() q: ListDto) {
    return this.fd.list(p, q);
  }

  /** Opening request. The plan is fixed now; the deposit receipt is posted when the request is approved. */
  @Post('accounts')
  @Idempotent()
  @RequirePermission('fd.open')
  @Audit('fd.openRequest')
  open(@CurrentUser() p: Principal, @Body() dto: OpenDto) {
    return this.fd.open(p, dto);
  }

  @Get('accounts/:id')
  @RequirePermission('fd.view')
  get(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.fd.get(p, id);
  }

  @Get('accounts/:id/transactions')
  @RequirePermission('fd.view')
  transactions(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.fd.transactions(p, id);
  }

  /** Pay out posted interest (non-cumulative payouts) held in interest payable. */
  @Post('accounts/:id/interest-payments')
  @Idempotent()
  @RequirePermission('fd.interest.pay')
  @Audit('fd.interestPayment')
  payInterest(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: InterestPaymentDto) {
    return this.fd.payInterest(p, id, dto);
  }

  /** What a maturity or premature closure on the date would pay (and the renewal split, when asked). */
  @Get('accounts/:id/closure-quote')
  @RequirePermission('fd.view')
  quote(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Query() q: QuoteQueryDto) {
    return this.fd.closureQuote(p, id, q.closureDate, q.renewalMode);
  }

  @Post('accounts/:id/closure')
  @Idempotent()
  @RequirePermission('fd.close')
  @Audit('fd.closureRequest')
  close(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ClosureDto) {
    return this.fd.requestClosure(p, id, dto);
  }

  /** FD receipt PDF in en, gu or en+gu. */
  @Get('accounts/:id/pdf/:doc')
  @RequirePermission('fd.view')
  async pdf(
    @CurrentUser() p: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('doc') doc: string,
    @Query() q: PdfQueryDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    if (doc !== 'receipt') throw new AppError('NOT_FOUND', 404, { document: doc });
    const data = await this.fd.documentData(p, id);
    const { buffer, filename } = await this.documents.fdDocument(doc, data, q.lang);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
    return new StreamableFile(buffer);
  }
}
