import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Res, StreamableFile } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import type { Response } from 'express';
import { counterCollectionSchema, counterReceiptListQuerySchema, counterReceiptPdfQuerySchema } from '@cssl/shared-validation';
import { Audit, CurrentUser, Idempotent, RequireAnyPermission, RequirePermission } from '../../common/decorators';
import { Principal } from '../rbac/principal';
import { DocumentsService } from '../documents/documents.service';
import { CounterService } from './counter.service';

class CounterCollectionDto extends createZodDto(counterCollectionSchema) {}
class CounterReceiptListDto extends createZodDto(counterReceiptListQuerySchema) {}
class CounterReceiptPdfDto extends createZodDto(counterReceiptPdfQuerySchema) {}

/**
 * Counter (branch) collections: staff take a member's payment at the branch for one or more RD, loan and savings
 * accounts and hand over one receipt. No agent is involved. Each line needs the account's own collection permission
 * (rd.collect, savings.deposit, loans.repay); receipts are read with members.view.
 */
@ApiTags('counter')
@ApiBearerAuth()
@Controller('counter')
export class CounterController {
  constructor(
    private readonly counter: CounterService,
    private readonly documents: DocumentsService,
  ) {}

  /** The member's accounts that can take money today, with what is due on RD and loan accounts. */
  @Get('members/:memberId/accounts')
  @RequireAnyPermission('rd.collect', 'savings.deposit', 'loans.repay')
  accounts(@CurrentUser() p: Principal, @Param('memberId', ParseUUIDPipe) memberId: string) {
    return this.counter.accounts(p, memberId);
  }

  /** Take a payment for one or more of the member's accounts; all lines post together and one receipt is issued. */
  @Post('collections')
  @Idempotent()
  @RequireAnyPermission('rd.collect', 'savings.deposit', 'loans.repay')
  @Audit('counter.collect')
  collect(@CurrentUser() p: Principal, @Body() dto: CounterCollectionDto) {
    return this.counter.collect(p, dto);
  }

  @Get('receipts')
  @RequirePermission('members.view')
  list(@CurrentUser() p: Principal, @Query() q: CounterReceiptListDto) {
    return this.counter.list(p, q);
  }

  @Get('receipts/:id')
  @RequirePermission('members.view')
  get(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.counter.get(p, id);
  }

  /** Receipt PDF (A5, or a 58 / 80 mm thermal roll) with a QR code linking to the public verification page. */
  @Get('receipts/:id/pdf')
  @RequirePermission('members.view')
  async pdf(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Query() q: CounterReceiptPdfDto, @Res({ passthrough: true }) res: Response) {
    const { buffer, filename } = await this.documents.counterReceipt(await this.counter.receiptData(p, id), q.lang, q.paper);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
    return new StreamableFile(buffer);
  }
}
