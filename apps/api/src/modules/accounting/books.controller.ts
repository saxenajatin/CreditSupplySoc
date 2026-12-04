import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import {
  asOfReportQuerySchema, bankAutoMatchSchema, bankMatchSchema, bankReconQuerySchema, bankStatementImportSchema, dayBookQuerySchema,
  dayCloseSchema, dayReopenSchema, fyCloseSchema, ledgerQuerySchema, manualVoucherSchema, periodReportQuerySchema,
  zInt, zIsoDate, zOptionalUuid, zUuid,
} from '@cssl/shared-validation';
import { Audit, CurrentUser, Idempotent, RequirePermission } from '../../common/decorators';
import { AppError } from '../../common/errors';
import { Principal } from '../rbac/principal';
import { ManualVouchersService } from './manual-vouchers.service';
import { BooksService } from './books.service';
import { DayCloseService } from './day-close.service';
import { BankReconciliationService } from './bank-reconciliation.service';
import { YearEndService } from './year-end.service';

class ManualVoucherDto extends createZodDto(manualVoucherSchema) {}
class ManualVoucherQueryDto extends createZodDto(
  z.object({
    page: zInt(1, 100000).default(1),
    pageSize: zInt(1, 200).default(25),
    branchId: zOptionalUuid,
    status: z.preprocess((v) => (v === '' ? undefined : v), z.enum(['SUBMITTED', 'APPROVED', 'REJECTED']).optional()),
  }),
) {}
class PeriodQueryDto extends createZodDto(periodReportQuerySchema) {}
class AsOfQueryDto extends createZodDto(asOfReportQuerySchema) {}
class LedgerQueryDto extends createZodDto(ledgerQuerySchema) {}
class DayBookQueryDto extends createZodDto(dayBookQuerySchema) {}
class DayCloseDto extends createZodDto(dayCloseSchema) {}
class DayReopenDto extends createZodDto(dayReopenSchema) {}
class DaySummaryQueryDto extends createZodDto(z.object({ branchId: zUuid, date: zIsoDate })) {}
class DayHistoryQueryDto extends createZodDto(z.object({ branchId: zOptionalUuid, from: zIsoDate, to: zIsoDate })) {}
class StatementImportDto extends createZodDto(bankStatementImportSchema) {}
class BankAccountQueryDto extends createZodDto(z.object({ bankAccountId: zUuid })) {}
class StatementLinesQueryDto extends createZodDto(
  z.object({ bankAccountId: zUuid, status: z.preprocess((v) => (v === '' ? undefined : v), z.enum(['UNMATCHED', 'MATCHED', 'IGNORED']).optional()) }),
) {}
class AutoMatchDto extends createZodDto(bankAutoMatchSchema) {}
class MatchDto extends createZodDto(bankMatchSchema) {}
class LineStatusDto extends createZodDto(z.object({ action: z.enum(['UNMATCH', 'IGNORE', 'RESTORE']) })) {}
class ReconQueryDto extends createZodDto(bankReconQuerySchema) {}
class FyCloseDto extends createZodDto(fyCloseSchema) {}

@ApiTags('accounting-books')
@ApiBearerAuth()
@Controller()
export class BooksController {
  constructor(
    private readonly manual: ManualVouchersService,
    private readonly books: BooksService,
    private readonly dayClose: DayCloseService,
    private readonly bankRecon: BankReconciliationService,
    private readonly yearEnd: YearEndService,
  ) {}

  // ── Manual vouchers and opening balances ──────────────────────────────────
  @Post('accounting/manual-vouchers')
  @RequirePermission('accounting.vouchers.create')
  @Idempotent()
  @Audit('manualVouchers.create')
  createManual(@CurrentUser() p: Principal, @Body() dto: ManualVoucherDto) {
    if (dto.voucherType === 'OPENING') throw new AppError('VALIDATION_FAILED', 422, { field: 'voucherType' });
    return this.manual.create(p, dto);
  }

  @Post('accounting/opening-balances')
  @RequirePermission('accounting.openingBalances.manage')
  @Idempotent()
  @Audit('openingBalances.create')
  createOpening(@CurrentUser() p: Principal, @Body() dto: ManualVoucherDto) {
    return this.manual.create(p, { ...dto, voucherType: 'OPENING' });
  }

  @Get('accounting/manual-vouchers')
  @RequirePermission('accounting.vouchers.view')
  listManual(@CurrentUser() p: Principal, @Query() q: ManualVoucherQueryDto) {
    return this.manual.list(p, q);
  }

  @Get('accounting/manual-vouchers/:id')
  @RequirePermission('accounting.vouchers.view')
  getManual(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.manual.get(p, id);
  }

  // ── Books ─────────────────────────────────────────────────────────────────
  @Get('accounting/books/day-book')
  @RequirePermission('accounting.books.view')
  dayBook(@CurrentUser() p: Principal, @Query() q: DayBookQueryDto) {
    return this.books.dayBook(p, q);
  }

  /** General ledger of one account, the cash book (book=CASH) or a bank book (book=BANK). */
  @Get('accounting/books/ledger')
  @RequirePermission('accounting.books.view')
  ledger(@CurrentUser() p: Principal, @Query() q: LedgerQueryDto) {
    return this.books.ledger(p, q);
  }

  // ── Financial statements ──────────────────────────────────────────────────
  @Get('accounting/statements/trial-balance')
  @RequirePermission('accounting.books.view')
  trialBalance(@CurrentUser() p: Principal, @Query() q: PeriodQueryDto) {
    return this.books.trialBalance(p, q);
  }

  @Get('accounting/statements/profit-and-loss')
  @RequirePermission('accounting.books.view')
  profitAndLoss(@CurrentUser() p: Principal, @Query() q: PeriodQueryDto) {
    return this.books.profitAndLoss(p, q);
  }

  @Get('accounting/statements/balance-sheet')
  @RequirePermission('accounting.books.view')
  balanceSheet(@CurrentUser() p: Principal, @Query() q: AsOfQueryDto) {
    return this.books.balanceSheet(p, q);
  }

  @Get('accounting/statements/cash-flow')
  @RequirePermission('accounting.books.view')
  cashFlow(@CurrentUser() p: Principal, @Query() q: PeriodQueryDto) {
    return this.books.cashFlow(p, q);
  }

  // ── Branch day-close ──────────────────────────────────────────────────────
  @Get('accounting/day-close/summary')
  @RequirePermission('accounting.books.view')
  daySummary(@CurrentUser() p: Principal, @Query() q: DaySummaryQueryDto) {
    return this.dayClose.summary(p, q.branchId, q.date);
  }

  @Get('accounting/day-closes')
  @RequirePermission('accounting.books.view')
  dayHistory(@CurrentUser() p: Principal, @Query() q: DayHistoryQueryDto) {
    return this.dayClose.history(p, q);
  }

  @Post('accounting/day-closes')
  @RequirePermission('accounting.dayClose.manage')
  closeDay(@CurrentUser() p: Principal, @Body() dto: DayCloseDto) {
    return this.dayClose.close(p, dto);
  }

  @Post('accounting/day-closes/:id/reopen')
  @RequirePermission('accounting.dayClose.manage')
  reopenDay(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: DayReopenDto) {
    return this.dayClose.reopen(p, id, dto.reason);
  }

  // ── Bank reconciliation ───────────────────────────────────────────────────
  @Post('accounting/bank-statements')
  @RequirePermission('accounting.bankReconciliation.manage')
  importStatement(@CurrentUser() p: Principal, @Body() dto: StatementImportDto) {
    return this.bankRecon.import(p, dto);
  }

  @Get('accounting/bank-statements')
  @RequirePermission('accounting.books.view')
  statementImports(@CurrentUser() p: Principal, @Query() q: BankAccountQueryDto) {
    return this.bankRecon.imports(p, q.bankAccountId);
  }

  @Get('accounting/bank-statements/lines')
  @RequirePermission('accounting.books.view')
  statementLines(@CurrentUser() p: Principal, @Query() q: StatementLinesQueryDto) {
    return this.bankRecon.lines(p, q);
  }

  @Post('accounting/bank-statements/lines/:id/status')
  @RequirePermission('accounting.bankReconciliation.manage')
  @Audit('bankReconciliation.lineStatus')
  lineStatus(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: LineStatusDto) {
    return this.bankRecon.setStatus(p, id, dto.action);
  }

  @Get('accounting/bank-reconciliation/unmatched-entries')
  @RequirePermission('accounting.books.view')
  unmatchedEntries(@CurrentUser() p: Principal, @Query() q: BankAccountQueryDto) {
    return this.bankRecon.unmatchedEntries(p, q.bankAccountId);
  }

  @Post('accounting/bank-reconciliation/auto-match')
  @RequirePermission('accounting.bankReconciliation.manage')
  autoMatch(@CurrentUser() p: Principal, @Body() dto: AutoMatchDto) {
    return this.bankRecon.autoMatch(p, dto);
  }

  @Post('accounting/bank-reconciliation/matches')
  @RequirePermission('accounting.bankReconciliation.manage')
  match(@CurrentUser() p: Principal, @Body() dto: MatchDto) {
    return this.bankRecon.match(p, dto);
  }

  @Get('accounting/bank-reconciliation/statement')
  @RequirePermission('accounting.books.view')
  reconStatement(@CurrentUser() p: Principal, @Query() q: ReconQueryDto) {
    return this.bankRecon.statement(p, q);
  }

  // ── Year-end closing ──────────────────────────────────────────────────────
  @Get('financial-years/:id/closing')
  @RequirePermission('financialYears.view')
  closingStatus(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.yearEnd.status(p, id);
  }

  @Post('financial-years/:id/closing/preview')
  @RequirePermission('financialYears.close')
  closingPreview(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.yearEnd.preview(p, id);
  }

  @Post('financial-years/:id/closing')
  @RequirePermission('financialYears.close')
  @Idempotent()
  @Audit('financialYears.closeRequest')
  requestClosing(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: FyCloseDto) {
    return this.yearEnd.requestClose(p, id, dto.remarks);
  }

  @Get('financial-years/:id/closing/result')
  @RequirePermission('financialYears.view')
  closingResult(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.yearEnd.result(p, id);
  }

  @Get('financial-years/:id/opening-balances')
  @RequirePermission('accounting.books.view')
  openingBalances(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.yearEnd.openingBalances(p, id);
  }
}
