import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, Query, Res, StreamableFile } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import type { Response } from 'express';
import {
  loanAgreementSchema,
  loanApplicationSchema,
  loanAssessmentSchema,
  loanChargeSchema,
  loanDisbursementSchema,
  loanDocumentSchema,
  loanDocumentVerifySchema,
  loanForeclosureSchema,
  loanGuarantorQuerySchema,
  loanGuarantorSchema,
  loanListQuerySchema,
  loanOverdueQuerySchema,
  loanPartPaymentSchema,
  loanPreviewSchema,
  loanProductSchema,
  loanReasonSchema,
  loanRemarksSchema,
  loanRepaymentSchema,
  loanRunSchema,
  loanSecurityQuerySchema,
  loanSecuritySchema,
  zDocLanguage,
  zInt,
  zIsoDate,
} from '@cssl/shared-validation';
import { Audit, CurrentUser, Idempotent, RequirePermission } from '../../common/decorators';
import { AppError } from '../../common/errors';
import { Principal } from '../rbac/principal';
import { DocumentsService } from '../documents/documents.service';
import { LoansService } from './loans.service';
import { LoanServicingService } from './loan-servicing.service';

class ProductDto extends createZodDto(loanProductSchema) {}
class PreviewDto extends createZodDto(loanPreviewSchema) {}
class ApplicationDto extends createZodDto(loanApplicationSchema) {}
class ListDto extends createZodDto(loanListQuerySchema) {}
class GuarantorDto extends createZodDto(loanGuarantorSchema) {}
class SecurityDto extends createZodDto(loanSecuritySchema) {}
class DocumentDto extends createZodDto(loanDocumentSchema) {}
class VerifyDto extends createZodDto(loanDocumentVerifySchema) {}
class AssessmentDto extends createZodDto(loanAssessmentSchema) {}
class RemarksDto extends createZodDto(loanRemarksSchema) {}
class ReasonDto extends createZodDto(loanReasonSchema) {}
class AgreementDto extends createZodDto(loanAgreementSchema) {}
class DisbursementDto extends createZodDto(loanDisbursementSchema) {}
class RepaymentDto extends createZodDto(loanRepaymentSchema) {}
class PartPaymentDto extends createZodDto(loanPartPaymentSchema) {}
class ForeclosureDto extends createZodDto(loanForeclosureSchema) {}
class ChargeDto extends createZodDto(loanChargeSchema) {}
class RunDto extends createZodDto(loanRunSchema) {}
class OverdueQueryDto extends createZodDto(loanOverdueQuerySchema) {}
class GuarantorQueryDto extends createZodDto(loanGuarantorQuerySchema) {}
class SecurityQueryDto extends createZodDto(loanSecurityQuerySchema) {}
class QuoteQueryDto extends createZodDto(z.object({ date: zIsoDate.optional() })) {}
class ScheduleQueryDto extends createZodDto(z.object({ revision: zInt(1, 1000).optional() })) {}
class PdfQueryDto extends createZodDto(z.object({ lang: zDocLanguage.optional() })) {}

const DOCUMENTS = ['sanction-letter', 'agreement', 'closure-certificate'] as const;

@ApiTags('loans')
@ApiBearerAuth()
@Controller('loans')
export class LoansController {
  constructor(
    private readonly loans: LoansService,
    private readonly servicing: LoanServicingService,
    private readonly documents: DocumentsService,
  ) {}

  /** Feature flags: which product categories the society has enabled. */
  @Get('features')
  @RequirePermission('loans.view')
  features() {
    return this.loans.features();
  }

  /** Asset classification buckets (code and labels) from setting `loan.classification`, to label a loan's class. */
  @Get('asset-classes')
  @RequirePermission('loans.view')
  assetClasses() {
    return this.loans.assetClasses();
  }

  // ── Products ──────────────────────────────────────────────────────────────
  @Get('products')
  @RequirePermission('loans.view')
  products() {
    return this.loans.products();
  }

  @Post('products')
  @RequirePermission('loans.products.manage')
  createProduct(@CurrentUser() p: Principal, @Body() dto: ProductDto) {
    return this.loans.createProduct(p, dto);
  }

  @Put('products/:id')
  @RequirePermission('loans.products.manage')
  updateProduct(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ProductDto) {
    return this.loans.updateProduct(p, id, dto);
  }

  /** Repayment schedule, fee and net disbursement for given terms (nothing is stored). */
  @Post('preview')
  @RequirePermission('loans.apply')
  preview(@CurrentUser() p: Principal, @Body() dto: PreviewDto) {
    return this.loans.preview(p, dto);
  }

  // ── Overdue job ───────────────────────────────────────────────────────────
  /** Queue the overdue run as of today: advance adjustments, DPD, penal, classification, snapshot. Safe to repeat. */
  @Post('runs')
  @Idempotent()
  @RequirePermission('loans.run')
  @Audit('loans.run')
  startRun(@CurrentUser() p: Principal, @Body() dto: RunDto) {
    return this.servicing.startRun(p, dto);
  }

  @Get('runs')
  @RequirePermission('loans.view')
  runs(@CurrentUser() p: Principal) {
    return this.servicing.runs(p);
  }

  @Get('runs/:id')
  @RequirePermission('loans.view')
  run(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.servicing.run(p, id);
  }

  // ── Reports and registers ─────────────────────────────────────────────────
  @Get('reports/overdue')
  @RequirePermission('loans.view')
  overdue(@CurrentUser() p: Principal, @Query() q: OverdueQueryDto) {
    return this.loans.overdueReport(p, q);
  }

  @Get('reports/guarantors')
  @RequirePermission('loans.view')
  guarantors(@CurrentUser() p: Principal, @Query() q: GuarantorQueryDto) {
    return this.loans.guarantorRegister(p, q);
  }

  @Get('reports/securities')
  @RequirePermission('loans.view')
  securities(@CurrentUser() p: Principal, @Query() q: SecurityQueryDto) {
    return this.loans.securityRegister(p, q);
  }

  // ── Accounts: origination ─────────────────────────────────────────────────
  @Get('accounts')
  @RequirePermission('loans.view')
  list(@CurrentUser() p: Principal, @Query() q: ListDto) {
    return this.loans.list(p, q);
  }

  @Post('accounts')
  @Idempotent()
  @RequirePermission('loans.apply')
  apply(@CurrentUser() p: Principal, @Body() dto: ApplicationDto) {
    return this.loans.apply(p, dto);
  }

  @Get('accounts/:id')
  @RequirePermission('loans.view')
  get(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.loans.get(p, id);
  }

  @Get('accounts/:id/schedule')
  @RequirePermission('loans.view')
  schedule(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Query() q: ScheduleQueryDto) {
    return this.loans.schedule(p, id, q.revision);
  }

  @Get('accounts/:id/transactions')
  @RequirePermission('loans.view')
  transactions(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.loans.transactions(p, id);
  }

  @Post('accounts/:id/guarantors')
  @RequirePermission('loans.apply')
  addGuarantor(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: GuarantorDto) {
    return this.loans.addGuarantor(p, id, dto);
  }

  @Delete('accounts/:id/guarantors/:guarantorId')
  @RequirePermission('loans.apply')
  removeGuarantor(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Param('guarantorId', ParseUUIDPipe) guarantorId: string) {
    return this.loans.removeGuarantor(p, id, guarantorId);
  }

  @Post('accounts/:id/securities')
  @RequirePermission('loans.apply')
  addSecurity(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SecurityDto) {
    return this.loans.addSecurity(p, id, dto);
  }

  @Delete('accounts/:id/securities/:securityId')
  @RequirePermission('loans.apply')
  removeSecurity(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Param('securityId', ParseUUIDPipe) securityId: string) {
    return this.loans.removeSecurity(p, id, securityId);
  }

  @Post('accounts/:id/documents')
  @RequirePermission('loans.apply')
  addDocument(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: DocumentDto) {
    return this.loans.addDocument(p, id, dto);
  }

  @Put('accounts/:id/documents/:docId/verify')
  @RequirePermission('loans.documents.verify')
  verifyDocument(
    @CurrentUser() p: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('docId', ParseUUIDPipe) docId: string,
    @Body() dto: VerifyDto,
  ) {
    return this.loans.verifyDocument(p, id, docId, dto.status, dto.remarks);
  }

  @Put('accounts/:id/assessment')
  @RequirePermission('loans.assess')
  assess(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AssessmentDto) {
    return this.loans.assess(p, id, dto);
  }

  /** Recommend for sanction (all eligibility checks must pass); creates the LOAN_SANCTION approval. */
  @Post('accounts/:id/recommend')
  @Idempotent()
  @RequirePermission('loans.assess')
  @Audit('loans.recommend')
  recommend(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RemarksDto) {
    return this.loans.recommend(p, id, dto.remarks);
  }

  @Put('accounts/:id/agreement')
  @RequirePermission('loans.apply')
  agreement(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AgreementDto) {
    return this.loans.recordAgreement(p, id, dto);
  }

  @Post('accounts/:id/cancel')
  @RequirePermission('loans.apply')
  cancel(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto) {
    return this.loans.cancel(p, id, dto.reason);
  }

  /** Disbursement request (LOAN_DISBURSEMENT approval); the schedule and voucher are created on approval. */
  @Post('accounts/:id/disbursement')
  @Idempotent()
  @RequirePermission('loans.disburse')
  @Audit('loans.disbursementRequest')
  disburse(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: DisbursementDto) {
    return this.loans.requestDisbursement(p, id, dto);
  }

  // ── Accounts: servicing ───────────────────────────────────────────────────
  @Post('accounts/:id/repayments')
  @Idempotent()
  @RequirePermission('loans.repay')
  @Audit('loans.repayment')
  repay(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RepaymentDto) {
    return this.servicing.repay(p, id, dto);
  }

  @Post('accounts/:id/part-payments')
  @Idempotent()
  @RequirePermission('loans.repay')
  @Audit('loans.partPayment')
  partPayment(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PartPaymentDto) {
    return this.servicing.partPayment(p, id, dto);
  }

  @Get('accounts/:id/foreclosure-quote')
  @RequirePermission('loans.view')
  quote(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Query() q: QuoteQueryDto) {
    return this.servicing.foreclosureQuote(p, id, q.date);
  }

  /** Foreclosure request (LOAN_FORECLOSURE approval); the quote is recomputed and posted on approval. */
  @Post('accounts/:id/foreclosure')
  @Idempotent()
  @RequirePermission('loans.foreclose')
  @Audit('loans.foreclosureRequest')
  foreclose(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ForeclosureDto) {
    return this.servicing.requestForeclosure(p, id, dto);
  }

  @Post('accounts/:id/charges')
  @Idempotent()
  @RequirePermission('loans.charges.manage')
  levyCharge(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ChargeDto) {
    return this.servicing.levyCharge(p, id, dto);
  }

  /** Sanction letter, loan agreement or closure certificate PDF in en, gu or en+gu. */
  @Get('accounts/:id/pdf/:doc')
  @RequirePermission('loans.view')
  async pdf(
    @CurrentUser() p: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('doc') doc: string,
    @Query() q: PdfQueryDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    if (!(DOCUMENTS as readonly string[]).includes(doc)) throw new AppError('NOT_FOUND', 404, { document: doc });
    const data = await this.loans.documentData(p, id, doc);
    const { buffer, filename } = await this.documents.loanDocument(doc as (typeof DOCUMENTS)[number], data, q.lang);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
    return new StreamableFile(buffer);
  }
}
