import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import {
  branchSchema,
  financialYearCreateSchema,
  holidaySchema,
  languageSettingsSchema,
  numberSeriesUpdateSchema,
  periodStatusSchema,
  settingSaveSchema,
  societyProfileSchema,
  societySetupSchema,
} from '@cssl/shared-validation';
import { Audit, CurrentUser, Public, RequirePermission, UserTypes } from '../../common/decorators';
import { AppError } from '../../common/errors';
import { Principal } from '../rbac/principal';
import { SettingsService } from '../settings/settings.service';
import { SocietyClock } from './society-clock.service';
import { SocietyService } from './society.service';

class SetupDto extends createZodDto(societySetupSchema) {}
class ProfileDto extends createZodDto(societyProfileSchema) {}
class LanguagesDto extends createZodDto(languageSettingsSchema) {}
class BranchDto extends createZodDto(branchSchema) {}
class FyDto extends createZodDto(financialYearCreateSchema) {}
class PeriodStatusDto extends createZodDto(periodStatusSchema) {}
class SeriesDto extends createZodDto(numberSeriesUpdateSchema) {}
class HolidayDto extends createZodDto(holidaySchema) {}
class SettingDto extends createZodDto(settingSaveSchema) {}
class LogoDto extends createZodDto(z.object({ fileId: z.string().uuid() })) {}
class HolidayQueryDto extends createZodDto(
  z.object({ year: z.coerce.number().int().min(2000).max(2100).optional(), branchId: z.string().uuid().optional() }),
) {}

@ApiTags('society')
@ApiBearerAuth()
@Controller()
export class SocietyController {
  constructor(
    private readonly society: SocietyService,
    private readonly settings: SettingsService,
    private readonly clock: SocietyClock,
  ) {}

  /** Public: lets login screens show the society name and default language before sign-in. */
  @Public()
  @Get('setup/status')
  status() {
    return this.society.status();
  }

  @Post('setup')
  @RequirePermission('society.manage')
  setup(@CurrentUser() p: Principal, @Body() dto: SetupDto) {
    return this.society.setup(p, dto);
  }

  @Get('society')
  @UserTypes('STAFF', 'CUSTOMER')
  get() {
    return this.society.get();
  }

  @Put('society')
  @RequirePermission('society.manage')
  update(@CurrentUser() p: Principal, @Body() dto: ProfileDto) {
    return this.society.updateProfile(p, dto);
  }

  @Put('society/languages')
  @RequirePermission('society.manage')
  languages(@CurrentUser() p: Principal, @Body() dto: LanguagesDto) {
    return this.society.updateLanguages(p, dto);
  }

  @Put('society/logo')
  @RequirePermission('society.manage')
  @Audit('society.logo')
  logo(@CurrentUser() p: Principal, @Body() dto: LogoDto) {
    return this.society.setLogo(p, dto.fileId);
  }

  @Get('branches')
  @RequirePermission('branches.view')
  branches() {
    return this.society.branches();
  }

  @Post('branches')
  @RequirePermission('branches.manage')
  @Audit('branches.create')
  createBranch(@CurrentUser() p: Principal, @Body() dto: BranchDto) {
    return this.society.createBranch(p, dto);
  }

  @Put('branches/:id')
  @RequirePermission('branches.manage')
  updateBranch(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: BranchDto) {
    return this.society.updateBranch(p, id, dto);
  }

  @Get('financial-years')
  @RequirePermission('financialYears.view')
  financialYears() {
    return this.society.financialYears();
  }

  @Post('financial-years')
  @RequirePermission('financialYears.manage')
  @Audit('financialYears.create')
  createFy(@CurrentUser() p: Principal, @Body() dto: FyDto) {
    return this.society.createFinancialYear(p, dto.startDate);
  }

  @Put('periods/:id/status')
  @RequirePermission('financialYears.manage')
  periodStatus(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PeriodStatusDto) {
    return this.society.setPeriodStatus(p, id, dto.status);
  }

  @Get('number-series')
  @RequirePermission('settings.view')
  series() {
    return this.society.numberSeries();
  }

  @Put('number-series/:id')
  @RequirePermission('numberSeries.manage')
  updateSeries(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SeriesDto) {
    return this.society.updateNumberSeries(p, id, dto);
  }

  @Get('holidays')
  @RequirePermission('settings.view')
  holidays(@Query() q: HolidayQueryDto) {
    return this.society.holidays(q.year, q.branchId);
  }

  @Post('holidays')
  @RequirePermission('holidays.manage')
  @Audit('holidays.create')
  createHoliday(@CurrentUser() p: Principal, @Body() dto: HolidayDto) {
    return this.society.createHoliday(p, dto);
  }

  @Put('holidays/:id')
  @RequirePermission('holidays.manage')
  @Audit('holidays.update')
  updateHoliday(@Param('id', ParseUUIDPipe) id: string, @Body() dto: HolidayDto) {
    return this.society.updateHoliday(id, dto);
  }

  @Delete('holidays/:id')
  @RequirePermission('holidays.manage')
  deleteHoliday(@Param('id', ParseUUIDPipe) id: string) {
    return this.society.deleteHoliday(id);
  }

  // ── Effective-dated policies ──
  @Get('settings/:key')
  @RequirePermission('settings.view')
  async setting(@Param('key') key: string) {
    if (!this.settings.isKnownKey(key)) throw new AppError('NOT_FOUND', 404);
    const today = await this.clock.today();
    return { key, current: await this.settings.find(key, today), history: await this.settings.history(key) };
  }

  @Put('settings/:key')
  @RequirePermission('settings.manage')
  @Audit('settings.save')
  async saveSetting(@CurrentUser() p: Principal, @Param('key') key: string, @Body() dto: SettingDto) {
    if (!this.settings.isKnownKey(key)) throw new AppError('NOT_FOUND', 404);
    return this.settings.save(key, dto.value, dto.effectiveFrom, dto.remarks, p.userId);
  }
}
