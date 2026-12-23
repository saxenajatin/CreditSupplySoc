import {
  Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Put, Query, Res, StreamableFile, UploadedFile, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import type { Response } from 'express';
import {
  customerRangeQuerySchema,
  nomineesReplaceSchema,
  serviceRequestCancelSchema,
  serviceRequestCreateSchema,
  serviceRequestListQuerySchema,
  serviceRequestMessageSchema,
  serviceRequestStatusSchema,
  zDocLanguage,
  zIsoDate,
  type CustomerAccountType,
} from '@cssl/shared-validation';
import { Audit, CurrentUser, Idempotent, RequirePermission, UserTypes } from '../../common/decorators';
import { AppError } from '../../common/errors';
import { Principal } from '../rbac/principal';
import { CustomerService, type CustomerAccountDoc } from './customer.service';
import { ServiceRequestsService } from './service-requests.service';

const zOptionalDate = z.preprocess((v) => (v === '' ? undefined : v), zIsoDate.optional().nullable());

class RangeDto extends createZodDto(customerRangeQuerySchema) {}
class PdfDto extends createZodDto(z.object({ from: zOptionalDate, to: zOptionalDate, lang: zDocLanguage.optional() })) {}
class PageDto extends createZodDto(z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(30),
})) {}
class NomineesDto extends createZodDto(nomineesReplaceSchema) {}
class RequestDto extends createZodDto(serviceRequestCreateSchema) {}
class MessageDto extends createZodDto(serviceRequestMessageSchema) {}
class CancelDto extends createZodDto(serviceRequestCancelSchema) {}
class ListDto extends createZodDto(serviceRequestListQuerySchema) {}
class StatusDto extends createZodDto(serviceRequestStatusSchema) {}

/** Per-route limits; RATE_LIMIT_SCALE (default 1) lets automated test suites raise them. */
const scaled = (n: number) => () => n * Number(process.env.RATE_LIMIT_SCALE ?? 1);

const ACCOUNT_PATHS: Record<string, CustomerAccountType> = { savings: 'SAVINGS', rd: 'RD', fd: 'FD', loans: 'LOAN' };
/** The documents each account type offers in the app: a period statement for every account, plus its own document. */
const ACCOUNT_DOCS: Record<CustomerAccountType, readonly CustomerAccountDoc[]> = {
  SAVINGS: ['statement'], RD: ['statement', 'passbook'], FD: ['statement', 'receipt'], LOAN: ['statement', 'closure-certificate'],
};

function sendPdf(res: Response, pdf: { buffer: Buffer; filename: string }) {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${pdf.filename}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  return new StreamableFile(pdf.buffer);
}

/**
 * Customer mobile app (Phase 15): the signed-in member's own profile, accounts, schedules, statements, receipts and
 * service requests. Read-only except nominees and photo (when the society allows) and requests (rules §8).
 */
@ApiTags('customer')
@ApiBearerAuth()
@UserTypes('CUSTOMER')
@Controller('customers/me')
export class CustomerController {
  constructor(
    private readonly customer: CustomerService,
    private readonly requests: ServiceRequestsService,
  ) {}

  @Get()
  profile(@CurrentUser() p: Principal) {
    return this.customer.profile(p);
  }

  @Get('support')
  support(@CurrentUser() p: Principal) {
    return this.customer.support(p);
  }

  @Put('nominees')
  @Throttle({ default: { limit: scaled(10), ttl: 60_000 } })
  nominees(@CurrentUser() p: Principal, @Body() dto: NomineesDto) {
    return this.customer.replaceNominees(p, dto.nominees);
  }

  @Post('photo')
  @HttpCode(HttpStatus.OK)
  @ApiConsumes('multipart/form-data')
  @Throttle({ default: { limit: scaled(5), ttl: 60_000 } })
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 5 * 1024 * 1024 } }))
  photo(@CurrentUser() p: Principal, @UploadedFile() file: Express.Multer.File) {
    return this.customer.replacePhoto(p, file);
  }

  @Get('accounts')
  accounts(@CurrentUser() p: Principal) {
    return this.customer.accounts(p);
  }

  @Get('shares')
  shares(@CurrentUser() p: Principal) {
    return this.customer.shares(p);
  }

  @Get('savings/:id')
  savings(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.customer.savingsAccount(p, id);
  }

  @Get('savings/:id/statement')
  savingsStatement(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Query() q: RangeDto) {
    return this.customer.savingsStatement(p, id, q.from, q.to);
  }

  @Get('rd/:id')
  rd(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.customer.rdAccount(p, id);
  }

  @Get('rd/:id/transactions')
  rdTransactions(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Query() q: RangeDto) {
    return this.customer.rdTransactions(p, id, q.from, q.to);
  }

  @Get('fd/:id')
  fd(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.customer.fdAccount(p, id);
  }

  @Get('fd/:id/transactions')
  fdTransactions(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Query() q: RangeDto) {
    return this.customer.fdTransactions(p, id, q.from, q.to);
  }

  @Get('loans/:id')
  loan(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.customer.loanAccount(p, id);
  }

  @Get('loans/:id/transactions')
  loanTransactions(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Query() q: RangeDto) {
    return this.customer.loanTransactions(p, id, q.from, q.to);
  }

  /**
   * A period statement of any account (from / to), the RD passbook, the FD receipt or the loan closure certificate
   * (closed loans) as a PDF in en, gu or en+gu.
   */
  @Get(':kind/:id/pdf/:doc')
  @Throttle({ default: { limit: scaled(20), ttl: 60_000 } })
  async accountPdf(
    @CurrentUser() p: Principal,
    @Param('kind') kind: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('doc') doc: string,
    @Query() q: PdfDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const type = ACCOUNT_PATHS[kind];
    if (!type || !(ACCOUNT_DOCS[type] as readonly string[]).includes(doc)) throw new AppError('NOT_FOUND', HttpStatus.NOT_FOUND, { document: doc });
    return sendPdf(res, await this.customer.accountPdf(p, type, id, doc as CustomerAccountDoc, q.lang, q.from, q.to));
  }

  /** The member's statement across all accounts (member ledger) as a PDF. */
  @Get('pdf/statement')
  @Throttle({ default: { limit: scaled(20), ttl: 60_000 } })
  async statementPdf(@CurrentUser() p: Principal, @Query() q: PdfDto, @Res({ passthrough: true }) res: Response) {
    return sendPdf(res, await this.customer.memberStatementPdf(p, q.lang, q.from, q.to));
  }

  @Get('receipts')
  receipts(@CurrentUser() p: Principal, @Query() q: PageDto) {
    return this.customer.receipts(p, q.page, q.pageSize);
  }

  @Get('receipts/:id/pdf')
  @Throttle({ default: { limit: scaled(20), ttl: 60_000 } })
  async receiptPdf(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Query() q: PdfDto, @Res({ passthrough: true }) res: Response) {
    return sendPdf(res, await this.customer.receiptPdf(p, id, q.lang));
  }

  // ── Service requests ──────────────────────────────────────────────────────
  @Get('service-requests')
  listRequests(@CurrentUser() p: Principal) {
    return this.requests.listOwn(p);
  }

  @Post('service-requests')
  @Idempotent()
  @Throttle({ default: { limit: scaled(10), ttl: 60_000 } })
  createRequest(@CurrentUser() p: Principal, @Body() dto: RequestDto) {
    return this.requests.create(p, dto);
  }

  @Get('service-requests/:id')
  getRequest(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.requests.getOwn(p, id);
  }

  @Post('service-requests/:id/messages')
  @HttpCode(HttpStatus.OK)
  @Idempotent()
  @Throttle({ default: { limit: scaled(20), ttl: 60_000 } })
  @Audit('customer.serviceRequestMessage')
  message(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: MessageDto) {
    return this.requests.addOwnMessage(p, id, dto.body);
  }

  @Post('service-requests/:id/cancel')
  @HttpCode(HttpStatus.OK)
  @Idempotent()
  cancel(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CancelDto) {
    return this.requests.cancelOwn(p, id, dto.reason);
  }
}

/** Staff side of the customer app's service requests (admin web). */
@ApiTags('service-requests')
@ApiBearerAuth()
@Controller('service-requests')
export class ServiceRequestsController {
  constructor(private readonly requests: ServiceRequestsService) {}

  @Get()
  @RequirePermission('serviceRequests.view')
  list(@CurrentUser() p: Principal, @Query() q: ListDto) {
    return this.requests.list(p, q);
  }

  @Get('open-count')
  @RequirePermission('serviceRequests.view')
  openCount(@CurrentUser() p: Principal) {
    return this.requests.openCount(p);
  }

  @Get(':id')
  @RequirePermission('serviceRequests.view')
  get(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.requests.get(p, id);
  }

  @Post(':id/messages')
  @HttpCode(HttpStatus.OK)
  @Idempotent()
  @RequirePermission('serviceRequests.manage')
  @Audit('serviceRequests.reply')
  reply(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: MessageDto) {
    return this.requests.reply(p, id, dto.body);
  }

  @Post(':id/status')
  @HttpCode(HttpStatus.OK)
  @Idempotent()
  @RequirePermission('serviceRequests.manage')
  status(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: StatusDto) {
    return this.requests.setStatus(p, id, dto);
  }
}
