import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query, Res, StreamableFile } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import type { Response } from 'express';
import {
  savingsClosureSchema,
  savingsInterestRunSchema,
  savingsListQuerySchema,
  savingsOpenSchema,
  savingsSchemeSchema,
  savingsStatusChangeSchema,
  savingsTxnSchema,
  zDocLanguage,
  zIsoDate,
  zOptionalText,
  zOptionalUuid,
} from '@cssl/shared-validation';
import { Audit, CurrentUser, Idempotent, RequirePermission } from '../../common/decorators';
import { AppError } from '../../common/errors';
import { Principal } from '../rbac/principal';
import { DocumentsService } from '../documents/documents.service';
import { SavingsService } from './savings.service';

class SchemeDto extends createZodDto(savingsSchemeSchema) {}
class ListDto extends createZodDto(savingsListQuerySchema) {}
class OpenDto extends createZodDto(savingsOpenSchema) {}
class TxnDto extends createZodDto(savingsTxnSchema) {}
class StatusDto extends createZodDto(savingsStatusChangeSchema) {}
class ClosureDto extends createZodDto(savingsClosureSchema) {}
class InterestRunDto extends createZodDto(savingsInterestRunSchema) {}
class RangeDto extends createZodDto(z.object({ from: zOptionalText(10), to: zOptionalText(10) })) {}
class PdfQueryDto extends createZodDto(z.object({ lang: zDocLanguage.optional(), from: zOptionalText(10), to: zOptionalText(10) })) {}
class AccruedQueryDto extends createZodDto(z.object({ asOf: zIsoDate.optional(), branchId: zOptionalUuid, schemeId: zOptionalUuid })) {}

@ApiTags('savings')
@ApiBearerAuth()
@Controller('savings')
export class SavingsController {
  constructor(
    private readonly savings: SavingsService,
    private readonly documents: DocumentsService,
  ) {}

  // ── Schemes ───────────────────────────────────────────────────────────────
  @Get('schemes')
  @RequirePermission('savings.view')
  schemes() {
    return this.savings.schemes();
  }

  @Post('schemes')
  @RequirePermission('savings.schemes.manage')
  createScheme(@CurrentUser() p: Principal, @Body() dto: SchemeDto) {
    return this.savings.createScheme(p, dto);
  }

  @Put('schemes/:id')
  @RequirePermission('savings.schemes.manage')
  updateScheme(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SchemeDto) {
    return this.savings.updateScheme(p, id, dto);
  }

  // ── Interest ──────────────────────────────────────────────────────────────
  /** Queue an interest-posting run for a period end. Safe to repeat: accounts already credited are skipped. */
  @Post('interest-runs')
  @Idempotent()
  @RequirePermission('savings.interest.run')
  @Audit('savings.interestRun')
  startRun(@CurrentUser() p: Principal, @Body() dto: InterestRunDto) {
    return this.savings.startInterestRun(p, dto);
  }

  @Get('interest-runs')
  @RequirePermission('savings.view')
  runs(@CurrentUser() p: Principal) {
    return this.savings.interestRuns(p);
  }

  @Get('interest-runs/:id')
  @RequirePermission('savings.view')
  run(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.savings.interestRun(p, id);
  }

  /** Interest earned but not yet credited, as of a date. */
  @Get('interest/accrued')
  @RequirePermission('savings.view')
  accrued(@CurrentUser() p: Principal, @Query() q: AccruedQueryDto) {
    return this.savings.accrued(p, q);
  }

  // ── Accounts ──────────────────────────────────────────────────────────────
  @Get('accounts')
  @RequirePermission('savings.view')
  list(@CurrentUser() p: Principal, @Query() q: ListDto) {
    return this.savings.list(p, q);
  }

  /** Account opening request. The opening deposit is posted when the request is approved. */
  @Post('accounts')
  @Idempotent()
  @RequirePermission('savings.open')
  @Audit('savings.openRequest')
  open(@CurrentUser() p: Principal, @Body() dto: OpenDto) {
    return this.savings.open(p, dto);
  }

  @Get('accounts/:id')
  @RequirePermission('savings.view')
  get(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.savings.get(p, id);
  }

  @Get('accounts/:id/transactions')
  @RequirePermission('savings.view')
  transactions(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Query() q: RangeDto) {
    return this.savings.transactions(p, id, q.from, q.to);
  }

  @Post('accounts/:id/deposits')
  @Idempotent()
  @RequirePermission('savings.deposit')
  @Audit('savings.deposit')
  deposit(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: TxnDto) {
    return this.savings.deposit(p, id, dto);
  }

  /** Withdrawal; above the scheme's approval threshold it becomes a maker-checker request. */
  @Post('accounts/:id/withdrawals')
  @Idempotent()
  @RequirePermission('savings.withdraw')
  @Audit('savings.withdrawal')
  withdraw(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: TxnDto) {
    return this.savings.withdraw(p, id, dto);
  }

  @Post('accounts/:id/status-change')
  @Idempotent()
  @RequirePermission('savings.freeze')
  @Audit('savings.statusChangeRequest')
  status(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: StatusDto) {
    return this.savings.requestStatusChange(p, id, dto);
  }

  @Post('accounts/:id/closure')
  @Idempotent()
  @RequirePermission('savings.close')
  @Audit('savings.closureRequest')
  close(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ClosureDto) {
    return this.savings.requestClosure(p, id, dto);
  }

  /** Statement or passbook PDF in en, gu or en+gu. */
  @Get('accounts/:id/pdf/:doc')
  @RequirePermission('savings.view')
  async pdf(
    @CurrentUser() p: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('doc') doc: string,
    @Query() q: PdfQueryDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    if (doc !== 'statement' && doc !== 'passbook') throw new AppError('NOT_FOUND', 404, { document: doc });
    const data = await this.savings.statement(p, id, q.from, q.to);
    const { buffer, filename } = await this.documents.savingsDocument(doc, data, q.lang, { from: q.from, to: q.to });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
    return new StreamableFile(buffer);
  }
}
