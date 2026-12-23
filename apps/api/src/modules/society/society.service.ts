import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type {
  BranchInput,
  HolidayInput,
  LanguageSettingsInput,
  NumberSeriesUpdateInput,
  SocietyProfileInput,
  SocietySetupInput,
} from '@cssl/shared-validation';
import { createFinancialYear, setupSociety, toDbDate } from '@cssl/database';
import { PrismaService } from '../../prisma/prisma.service';
import { AppError, notFound } from '../../common/errors';
import { Principal } from '../rbac/principal';
import { AuditService } from '../audit/audit.service';
import { StorageService } from '../files/storage.service';
import { SocietyClock } from './society-clock.service';

@Injectable()
export class SocietyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly clock: SocietyClock,
    private readonly storage: StorageService,
  ) {}

  async status() {
    const society = await this.prisma.society.findFirst({
      select: { id: true, name: true, name_gu: true, short_name: true, default_language: true, enabled_languages: true, gujarati_numerals: true, date_format: true, logo_file_id: true },
    });
    return { configured: !!society, society };
  }

  async setup(p: Principal, dto: SocietySetupInput) {
    const result = await this.prisma.tx((tx) => setupSociety(tx, dto, p.userId));
    this.clock.invalidate();
    await this.audit.record({ action: 'society.setup', entityType: 'SOCIETY', entityId: result.society.id, after: dto });
    return result.society;
  }

  async get() {
    const s = await this.prisma.society.findFirst();
    if (!s) throw new AppError('SOCIETY_NOT_CONFIGURED', HttpStatus.CONFLICT);
    return s;
  }

  async updateProfile(p: Principal, dto: SocietyProfileInput) {
    const before = await this.get();
    if (dto.fyStartMonth !== before.fy_start_month && (await this.prisma.financialYear.count()) > 0) {
      throw new AppError('VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY, { field: 'fyStartMonth', reason: 'FY_EXISTS' });
    }
    const after = await this.prisma.society.update({
      where: { id: before.id },
      data: {
        name: dto.name, name_gu: dto.nameGu ?? null, short_name: dto.shortName ?? null, registration_no: dto.registrationNo,
        registration_date: toDbDate(dto.registrationDate), society_type: dto.societyType, registered_address: dto.registeredAddress,
        registered_address_gu: dto.registeredAddressGu ?? null, state: dto.state, district: dto.district,
        area_of_operation: dto.areaOfOperation ?? null, authorized_activities: dto.authorizedActivities, pan: dto.pan ?? null,
        tan: dto.tan ?? null, gstin: dto.gstin ?? null, other_registrations: dto.otherRegistrations, phone: dto.phone ?? null,
        email: dto.email ?? null, website: dto.website ?? null, fy_start_month: dto.fyStartMonth, timezone: dto.timezone,
        date_format: dto.dateFormat, updated_by: p.userId,
      },
    });
    this.clock.invalidate();
    await this.audit.record({ action: 'society.update', entityType: 'SOCIETY', entityId: after.id, before, after });
    return after;
  }

  async updateLanguages(p: Principal, dto: LanguageSettingsInput) {
    const before = await this.get();
    const after = await this.prisma.society.update({
      where: { id: before.id },
      data: {
        default_language: dto.defaultLanguage,
        enabled_languages: dto.enabledLanguages,
        gujarati_numerals: dto.gujaratiNumerals,
        document_language: dto.documentLanguage,
        notification_language: dto.notificationLanguage,
        report_language: dto.reportLanguage,
        updated_by: p.userId,
      },
    });
    await this.audit.record({ action: 'society.languages', entityType: 'SOCIETY', entityId: after.id, before, after });
    return after;
  }

  async setLogo(p: Principal, fileId: string) {
    // Only an image uploaded as the society logo: it prints on every receipt and statement.
    await this.storage.assertAttachable(fileId, 'society-logo', p.userId, { image: true });
    const s = await this.get();
    return this.prisma.society.update({ where: { id: s.id }, data: { logo_file_id: fileId, updated_by: p.userId } });
  }

  // ── Branches ──────────────────────────────────────────────────────────────
  branches() {
    return this.prisma.branch.findMany({ orderBy: [{ is_head_office: 'desc' }, { code: 'asc' }] });
  }

  async createBranch(p: Principal, dto: BranchInput) {
    const s = await this.get();
    return this.prisma.branch.create({ data: { ...this.branchData(dto), society_id: s.id, created_by: p.userId } });
  }

  async updateBranch(p: Principal, id: string, dto: BranchInput) {
    const b = await this.prisma.branch.findUnique({ where: { id } });
    if (!b) throw notFound('branch');
    if (b.is_head_office && dto.status === 'INACTIVE') {
      throw new AppError('VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY, { reason: 'HEAD_OFFICE_ACTIVE' });
    }
    const after = await this.prisma.branch.update({ where: { id }, data: { ...this.branchData(dto), updated_by: p.userId } });
    await this.audit.record({ action: 'branches.update', entityType: 'BRANCH', entityId: id, before: b, after });
    return after;
  }

  private branchData(dto: BranchInput) {
    return {
      code: dto.code, name: dto.name, name_gu: dto.nameGu ?? null, address: dto.address ?? null, address_gu: dto.addressGu ?? null,
      district: dto.district ?? null, phone: dto.phone ?? null, email: dto.email ?? null,
      opened_date: dto.openedDate ? toDbDate(dto.openedDate) : null, weekly_off_days: [...new Set(dto.weeklyOffDays)].sort(),
      status: dto.status,
    };
  }

  // ── Financial years & period locking ──────────────────────────────────────
  financialYears() {
    return this.prisma.financialYear.findMany({ orderBy: { start_date: 'desc' }, include: { periods: { orderBy: { period_no: 'asc' } } } });
  }

  async createFinancialYear(p: Principal, startDate: string) {
    const s = await this.get();
    try {
      return await this.prisma.tx((tx) => createFinancialYear(tx, { societyId: s.id, startDate, fyStartMonth: s.fy_start_month, createdBy: p.userId }));
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (code === 'FINANCIAL_YEAR_OVERLAP') throw new AppError('FINANCIAL_YEAR_OVERLAP', HttpStatus.CONFLICT);
      if (code === 'VALIDATION_FAILED') throw new AppError('VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY, { field: 'startDate', reason: 'FY_START_MONTH' });
      throw e;
    }
  }

  /**
   * Close/lock/reopen an accounting period. Year-end closing (carry-forward) is Phase 11; here we only
   * control whether postings are accepted. LOCKED periods can be reopened only by financialYears.manage
   * holders with all-branch scope.
   */
  async setPeriodStatus(p: Principal, periodId: string, status: 'OPEN' | 'CLOSED' | 'LOCKED') {
    const period = await this.prisma.accountingPeriod.findUnique({ where: { id: periodId }, include: { financial_year: true } });
    if (!period) throw notFound('period');
    if (period.financial_year.status !== 'OPEN') throw new AppError('FINANCIAL_YEAR_CLOSED', HttpStatus.CONFLICT);
    if (period.status === 'LOCKED' && status === 'OPEN' && p.branchScope('financialYears.manage') !== '*') {
      throw new AppError('FORBIDDEN', HttpStatus.FORBIDDEN);
    }
    const after = await this.prisma.accountingPeriod.update({
      where: { id: periodId },
      data: { status, changed_at: new Date(), changed_by: p.userId },
    });
    await this.audit.record({ action: 'periods.status', entityType: 'PERIOD', entityId: periodId, before: { status: period.status }, after: { status } });
    return after;
  }

  // ── Number series ─────────────────────────────────────────────────────────
  numberSeries() {
    return this.prisma.numberSeries.findMany({ orderBy: [{ code: 'asc' }, { scope_key: 'asc' }], include: { counters: true } });
  }

  async updateNumberSeries(p: Principal, id: string, dto: NumberSeriesUpdateInput) {
    const s = await this.prisma.numberSeries.findUnique({ where: { id }, include: { counters: true } });
    if (!s) throw notFound('numberSeries');
    // Once numbers are issued the reset/branch scope cannot change, otherwise duplicates could be produced.
    if (s.counters.length > 0 && (s.reset_yearly !== dto.resetYearly || s.per_branch !== dto.perBranch)) {
      throw new AppError('VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY, { reason: 'SERIES_IN_USE' });
    }
    if (dto.perBranch && !dto.template.includes('{BRANCH}')) {
      throw new AppError('VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY, { field: 'template', reason: 'BRANCH_TOKEN_REQUIRED' });
    }
    if (dto.resetYearly && !/\{(FY|YYYY|YY)\}/.test(dto.template)) {
      throw new AppError('VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY, { field: 'template', reason: 'YEAR_TOKEN_REQUIRED' });
    }
    const after = await this.prisma.numberSeries.update({
      where: { id },
      data: { template: dto.template, reset_yearly: dto.resetYearly, per_branch: dto.perBranch, start_value: BigInt(dto.startValue), description: dto.description ?? null, updated_by: p.userId },
    });
    await this.audit.record({ action: 'numberSeries.update', entityType: 'NUMBER_SERIES', entityId: id, before: { ...s, counters: undefined }, after });
    return after;
  }

  // ── Holidays ──────────────────────────────────────────────────────────────
  holidays(year?: number, branchId?: string) {
    const where: Prisma.HolidayWhereInput = {
      ...(year ? { holiday_date: { gte: toDbDate(`${year}-01-01`), lte: toDbDate(`${year}-12-31`) } } : {}),
      ...(branchId ? { scope_key: { in: ['*', branchId] } } : {}),
    };
    return this.prisma.holiday.findMany({ where, orderBy: { holiday_date: 'asc' } });
  }

  createHoliday(p: Principal, dto: HolidayInput) {
    return this.prisma.holiday.create({
      data: {
        scope_key: dto.branchId ?? '*', holiday_date: toDbDate(dto.holidayDate), name: dto.name, name_gu: dto.nameGu ?? null,
        holiday_type: dto.holidayType, is_working: dto.isWorking, created_by: p.userId,
      },
    });
  }

  async updateHoliday(id: string, dto: HolidayInput) {
    if (!(await this.prisma.holiday.findUnique({ where: { id } }))) throw notFound('holiday');
    return this.prisma.holiday.update({
      where: { id },
      data: {
        scope_key: dto.branchId ?? '*', holiday_date: toDbDate(dto.holidayDate), name: dto.name, name_gu: dto.nameGu ?? null,
        holiday_type: dto.holidayType, is_working: dto.isWorking,
      },
    });
  }

  async deleteHoliday(id: string) {
    const h = await this.prisma.holiday.findUnique({ where: { id } });
    if (!h) throw notFound('holiday');
    await this.prisma.holiday.delete({ where: { id } });
    await this.audit.record({ action: 'holidays.delete', entityType: 'HOLIDAY', entityId: id, before: h });
    return { id, deleted: true };
  }
}
