import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { approvalDecisionSchema, listQuerySchema } from '@cssl/shared-validation';
import { CurrentUser, Idempotent, RequirePermission } from '../../common/decorators';
import { Principal } from '../rbac/principal';
import { ApprovalsService } from './approvals.service';

class InboxQueryDto extends createZodDto(listQuerySchema.extend({ mine: z.coerce.boolean().optional() })) {}
class DecisionDto extends createZodDto(approvalDecisionSchema) {}

@ApiTags('approvals')
@ApiBearerAuth()
@Controller('approvals')
export class ApprovalsController {
  constructor(private readonly approvals: ApprovalsService) {}

  @Get()
  @RequirePermission('approvals.view')
  inbox(@CurrentUser() p: Principal, @Query() q: InboxQueryDto) {
    return this.approvals.inbox(p, q);
  }

  @Get(':id')
  @RequirePermission('approvals.view')
  get(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.approvals.get(p, id);
  }

  /** Approval may post vouchers, so it is idempotent: a retried click never executes twice. */
  @Post(':id/decision')
  @HttpCode(200)
  @Idempotent()
  @RequirePermission('approvals.decide')
  decide(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: DecisionDto) {
    return this.approvals.decide(p, id, dto.decision, dto.remarks);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('approvals.view')
  cancel(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.approvals.cancel(p, id);
  }
}
