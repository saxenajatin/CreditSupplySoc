import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query, Res, StreamableFile } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { createZodDto } from 'nestjs-zod';
import { reportExportQuerySchema, reportQuerySchema, reportTemplateSchema, reportTemplateStatusSchema } from '@cssl/shared-validation';
import { Audit, CurrentUser, RequireAnyPermission, RequirePermission } from '../../common/decorators';
import { AuditService } from '../audit/audit.service';
import { Principal } from '../rbac/principal';
import { ReportsService } from './reports.service';
import { ReportExportService } from './report-export.service';
import { ReportTemplatesService } from './report-templates.service';

class ReportQueryDto extends createZodDto(reportQuerySchema) {}
class ReportExportQueryDto extends createZodDto(reportExportQuerySchema) {}
class ReportTemplateDto extends createZodDto(reportTemplateSchema) {}
class ReportTemplateStatusDto extends createZodDto(reportTemplateStatusSchema) {}

/**
 * Registers, books and configurable report templates (Phase 17). Each report also needs its module's view permission
 * (members, savings, …); the rows are limited to that permission's branches.
 */
@ApiTags('reports')
@ApiBearerAuth()
@Controller('reports')
export class ReportsController {
  constructor(
    private readonly reports: ReportsService,
    private readonly exporter: ReportExportService,
    private readonly templates: ReportTemplatesService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @RequirePermission('reports.view')
  @ApiOperation({ summary: 'Reports the user may run, with the filters each one takes' })
  catalogue(@CurrentUser() p: Principal) {
    return this.reports.catalogue(p);
  }

  // ── Configurable templates ────────────────────────────────────────────────
  @Get('templates')
  @RequireAnyPermission('reports.templates.manage', 'accounting.books.view')
  @ApiOperation({ summary: 'Configurable report templates (subject to review by the society’s auditor and legal advisor)' })
  listTemplates() {
    return this.templates.list();
  }

  @Get('templates/:id')
  @RequireAnyPermission('reports.templates.manage', 'accounting.books.view')
  getTemplate(@Param('id', ParseUUIDPipe) id: string) {
    return this.templates.get(id);
  }

  @Post('templates')
  @RequirePermission('reports.templates.manage')
  @Audit('reportTemplates.create')
  createTemplate(@CurrentUser() p: Principal, @Body() dto: ReportTemplateDto) {
    return this.templates.create(p, dto);
  }

  @Put('templates/:id')
  @RequirePermission('reports.templates.manage')
  @Audit('reportTemplates.update')
  updateTemplate(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReportTemplateDto) {
    return this.templates.update(p, id, dto);
  }

  @Post('templates/:id/status')
  @RequirePermission('reports.templates.manage')
  @Audit('reportTemplates.status')
  templateStatus(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReportTemplateStatusDto) {
    return this.templates.setStatus(p, id, dto.status);
  }

  // ── Running reports ───────────────────────────────────────────────────────
  @Get(':code')
  @RequirePermission('reports.view')
  @ApiOperation({ summary: 'Run a report: columns, rows and decimal totals (amounts as strings)' })
  run(@CurrentUser() p: Principal, @Param('code') code: string, @Query() q: ReportQueryDto) {
    return this.reports.run(p, code, q);
  }

  /** Reports carry member data, so every export is written to the audit trail (reads are not otherwise audited). */
  @Get(':code/export')
  @RequirePermission('reports.view')
  @Audit('reports.export')
  @ApiOperation({ summary: 'Export a report as PDF, Excel or CSV in English, Gujarati or both' })
  @ApiProduces('application/pdf', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'text/csv')
  async export(
    @CurrentUser() p: Principal,
    @Param('code') code: string,
    @Query() q: ReportExportQueryDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { format, lang, ...filters } = q;
    const report = await this.reports.run(p, code, filters);
    const file = await this.exporter.export(report, format, lang);
    await this.audit.record({ action: 'reports.export', entityType: 'report', after: { code, format, lang: lang ?? null, filters, rows: report.rows.length } });
    res.setHeader('Content-Type', file.contentType);
    res.setHeader('Content-Disposition', `${format === 'pdf' ? 'inline' : 'attachment'}; filename="${file.filename}"`);
    return new StreamableFile(file.buffer);
  }
}
