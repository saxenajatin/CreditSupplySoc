import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { zIfsc, zInt, zIsoDate, zOptionalText, zOptionalUuid, zText, zUuid } from '@cssl/shared-validation';
import { Audit, CurrentUser, RequireAnyPermission, RequirePermission } from '../../common/decorators';
import { Principal } from '../rbac/principal';
import { AccountingService } from './accounting.service';

class AccountDto extends createZodDto(
  z.object({
    code: z.string().trim().regex(/^[A-Z0-9-]{2,30}$/i, 'validation:code'),
    name: zText(150),
    nameGu: zOptionalText(150),
    groupId: zUuid,
    isPostable: z.boolean(),
    allowManualPosting: z.boolean(),
    isCash: z.boolean().optional(),
    status: z.enum(['ACTIVE', 'INACTIVE']),
    description: zOptionalText(500),
  }),
) {}
class AccountQueryDto extends createZodDto(
  z.object({ q: zOptionalText(50), groupId: zOptionalUuid, postableOnly: z.coerce.boolean().optional() }),
) {}
class MappingDto extends createZodDto(
  z.object({ eventCode: zText(60), schemeKey: zOptionalText(64), component: zText(60), accountId: zUuid, effectiveFrom: zIsoDate }),
) {}
class BankAccountDto extends createZodDto(
  z.object({
    branchId: zUuid,
    glAccountId: zUuid,
    bankName: zText(150),
    bankBranch: zOptionalText(150),
    accountNo: z.string().trim().regex(/^[0-9A-Z]{6,40}$/i, 'validation:accountNo'),
    ifsc: z.preprocess((v) => (v === '' ? null : v), zIfsc.nullable().optional()),
    accountType: z.enum(['CURRENT', 'SAVINGS', 'CASH_CREDIT', 'FIXED_DEPOSIT']),
  }),
) {}
class VoucherQueryDto extends createZodDto(
  z.object({
    page: zInt(1, 100000).default(1),
    pageSize: zInt(1, 200).default(25),
    branchId: zOptionalUuid,
    from: zOptionalText(10),
    to: zOptionalText(10),
    q: zOptionalText(60),
    sourceType: z.string().max(60).optional(),
    sourceId: z.string().max(64).optional(),
    memberId: z.string().uuid().optional(),
  }),
) {}
class ReversalDto extends createZodDto(z.object({ reason: zText(500), valueDate: z.preprocess((v) => (v === '' ? null : v), zIsoDate.nullable().optional()) })) {}

@ApiTags('accounting')
@ApiBearerAuth()
@Controller('accounting')
export class AccountingController {
  constructor(private readonly accounting: AccountingService) {}

  @Get('groups')
  @RequirePermission('accounting.coa.view')
  groups() {
    return this.accounting.groups();
  }

  // The account list is also the picker on the books (general ledger) and manual voucher screens.
  @Get('accounts')
  @RequireAnyPermission('accounting.coa.view', 'accounting.books.view', 'accounting.vouchers.create')
  accounts(@Query() q: AccountQueryDto) {
    return this.accounting.accounts(q);
  }

  @Post('accounts')
  @RequirePermission('accounting.coa.manage')
  @Audit('coa.create')
  createAccount(@CurrentUser() p: Principal, @Body() dto: AccountDto) {
    return this.accounting.createAccount(p, dto);
  }

  @Put('accounts/:id')
  @RequirePermission('accounting.coa.manage')
  updateAccount(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AccountDto) {
    return this.accounting.updateAccount(id, dto);
  }

  @Get('mappings')
  @RequirePermission('accounting.coa.view')
  mappings() {
    return this.accounting.mappings();
  }

  @Post('mappings')
  @RequirePermission('accounting.mappings.manage')
  @Audit('mappings.save')
  saveMapping(@CurrentUser() p: Principal, @Body() dto: MappingDto) {
    return this.accounting.saveMapping(p, dto);
  }

  @Get('bank-accounts')
  @RequirePermission('members.view')
  bankAccounts(@CurrentUser() p: Principal) {
    return this.accounting.bankAccounts(p);
  }

  @Post('bank-accounts')
  @RequirePermission('bankAccounts.manage')
  @Audit('bankAccounts.create')
  createBankAccount(@CurrentUser() p: Principal, @Body() dto: BankAccountDto) {
    return this.accounting.createBankAccount(p, dto);
  }

  @Get('vouchers')
  @RequirePermission('accounting.vouchers.view')
  vouchers(@CurrentUser() p: Principal, @Query() q: VoucherQueryDto) {
    return this.accounting.vouchers(p, q);
  }

  @Get('vouchers/:id')
  @RequirePermission('accounting.vouchers.view')
  voucher(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.accounting.voucher(p, id);
  }

  @Post('vouchers/:id/reversal')
  @RequirePermission('accounting.vouchers.reverse')
  @Audit('vouchers.reversalRequest')
  reverse(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReversalDto) {
    return this.accounting.requestReversal(p, id, dto.reason, dto.valueDate);
  }
}
