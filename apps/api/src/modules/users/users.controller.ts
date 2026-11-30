import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { listQuerySchema, roleGrantsSchema, roleSchema, userCreateSchema, userUpdateSchema } from '@cssl/shared-validation';
import { Audit, CurrentUser, RequirePermission } from '../../common/decorators';
import { Principal } from '../rbac/principal';
import { UsersService } from './users.service';

class UserCreateDto extends createZodDto(userCreateSchema) {}
class UserUpdateDto extends createZodDto(userUpdateSchema) {}
class ListQueryDto extends createZodDto(listQuerySchema) {}
class ActivityQueryDto extends createZodDto(
  listQuerySchema.extend({ userId: z.string().uuid().optional(), entityType: z.string().max(60).optional(), entityId: z.string().max(64).optional() }),
) {}
class RoleDto extends createZodDto(roleSchema) {}
class RoleGrantsDto extends createZodDto(roleGrantsSchema) {}

@ApiTags('users')
@ApiBearerAuth()
@Controller()
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get('users')
  @RequirePermission('users.view')
  list(@Query() q: ListQueryDto) {
    return this.users.list(q);
  }

  @Get('users/:id')
  @RequirePermission('users.view')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.users.get(id);
  }

  @Post('users')
  @RequirePermission('users.manage')
  @Audit('users.create')
  create(@CurrentUser() p: Principal, @Body() dto: UserCreateDto) {
    return this.users.create(p, dto);
  }

  @Put('users/:id')
  @RequirePermission('users.manage')
  update(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UserUpdateDto) {
    return this.users.update(p, id, dto);
  }

  @Post('users/:id/reset-password')
  @RequirePermission('users.manage')
  @Audit('users.resetPassword')
  reset(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.users.resetPassword(p, id);
  }

  @Post('users/:id/unlock')
  @RequirePermission('users.manage')
  @Audit('users.unlock')
  unlock(@Param('id', ParseUUIDPipe) id: string) {
    return this.users.unlock(id);
  }

  @Get('audit/login-history')
  @RequirePermission('audit.view')
  loginHistory(@Query() q: ActivityQueryDto) {
    return this.users.loginHistory(q);
  }

  @Get('audit/activity')
  @RequirePermission('audit.view')
  activity(@Query() q: ActivityQueryDto) {
    return this.users.activity(q);
  }

  @Get('roles')
  @RequirePermission('roles.view')
  roles() {
    return this.users.roles();
  }

  @Get('permissions')
  @RequirePermission('roles.view')
  permissions() {
    return this.users.permissions();
  }

  @Post('roles')
  @RequirePermission('roles.manage')
  @Audit('roles.create')
  createRole(@Body() dto: RoleDto) {
    return this.users.createRole(dto);
  }

  @Put('roles/:id')
  @RequirePermission('roles.manage')
  @Audit('roles.update')
  updateRole(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RoleDto) {
    return this.users.updateRole(p, id, dto);
  }

  @Put('roles/:id/grants')
  @RequirePermission('roles.manage')
  setGrants(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RoleGrantsDto) {
    return this.users.setGrants(p, id, dto);
  }
}
