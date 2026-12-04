import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, Query, Res, StreamableFile } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import type { Response } from 'express';
import {
  documentVerifySchema,
  memberCreateSchema,
  memberDocumentMetaSchema,
  memberListQuerySchema,
  memberStatusChangeSchema,
  memberUpdateSchema,
  nomineesReplaceSchema,
  shareTxnSchema,
  zDocLanguage,
  zOptionalText,
} from '@cssl/shared-validation';
import { Audit, CurrentUser, Idempotent, RequirePermission } from '../../common/decorators';
import { Principal } from '../rbac/principal';
import { DocumentsService } from '../documents/documents.service';
import { MembersService } from './members.service';

class MemberCreateDto extends createZodDto(memberCreateSchema) {}
class MemberUpdateDto extends createZodDto(memberUpdateSchema) {}
class MemberListDto extends createZodDto(memberListQuerySchema) {}
class NomineesDto extends createZodDto(nomineesReplaceSchema) {}
class DocumentDto extends createZodDto(memberDocumentMetaSchema.extend({ fileId: z.string().uuid() })) {}
class VerifyDto extends createZodDto(documentVerifySchema) {}
class StatusDto extends createZodDto(memberStatusChangeSchema) {}
class ShareDto extends createZodDto(shareTxnSchema) {}
class ImageDto extends createZodDto(z.object({ fileId: z.string().uuid() })) {}
class LedgerQueryDto extends createZodDto(z.object({ from: zOptionalText(10), to: zOptionalText(10) })) {}
class PdfQueryDto extends createZodDto(z.object({ lang: zDocLanguage.optional(), from: zOptionalText(10), to: zOptionalText(10) })) {}
class ExpiryQueryDto extends createZodDto(z.object({ days: z.coerce.number().int().min(0).max(365).optional() })) {}

@ApiTags('members')
@ApiBearerAuth()
@Controller('members')
export class MembersController {
  constructor(
    private readonly members: MembersService,
    private readonly documents: DocumentsService,
  ) {}

  @Get()
  @RequirePermission('members.view')
  list(@CurrentUser() p: Principal, @Query() q: MemberListDto) {
    return this.members.list(p, q);
  }

  @Get('documents/expiring')
  @RequirePermission('members.view')
  expiring(@CurrentUser() p: Principal, @Query() q: ExpiryQueryDto) {
    return this.members.expiringDocuments(p, q.days);
  }

  /** Admission terms needed by the registration form (subset of membership rules; no policy-view permission needed). */
  @Get('admission-terms')
  @RequirePermission('members.create')
  terms() {
    return this.members.admissionTerms();
  }

  @Post('duplicate-check')
  @RequirePermission('members.create')
  duplicateCheck(@Body() dto: MemberCreateDto) {
    return this.members.duplicateCheck(dto);
  }

  /** New member application. Admission money is collected and posted when the application is approved. */
  @Post()
  @Idempotent()
  @RequirePermission('members.create')
  @Audit('members.create')
  create(@CurrentUser() p: Principal, @Body() dto: MemberCreateDto) {
    return this.members.create(p, dto);
  }

  @Get(':id')
  @RequirePermission('members.view')
  get(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.members.get(p, id);
  }

  @Put(':id')
  @RequirePermission('members.update')
  update(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: MemberUpdateDto) {
    return this.members.update(p, id, dto);
  }

  @Put(':id/nominees')
  @RequirePermission('members.update')
  nominees(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: NomineesDto) {
    return this.members.replaceNominees(p, id, dto.nominees);
  }

  @Put(':id/photo')
  @RequirePermission('members.documents.manage')
  @Audit('members.photo')
  photo(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ImageDto) {
    return this.members.setImage(p, id, 'photo', dto.fileId);
  }

  @Put(':id/signature')
  @RequirePermission('members.documents.manage')
  @Audit('members.signature')
  signature(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ImageDto) {
    return this.members.setImage(p, id, 'signature', dto.fileId);
  }

  @Post(':id/documents')
  @RequirePermission('members.documents.manage')
  @Audit('members.documentAdd')
  addDocument(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: DocumentDto) {
    const { fileId, ...meta } = dto;
    return this.members.addDocument(p, id, fileId, meta);
  }

  @Put(':id/documents/:docId/verification')
  @RequirePermission('members.kyc.verify')
  verify(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Param('docId', ParseUUIDPipe) docId: string, @Body() dto: VerifyDto) {
    return this.members.verifyDocument(p, id, docId, dto.status, dto.remarks);
  }

  @Delete(':id/documents/:docId')
  @RequirePermission('members.documents.manage')
  @Audit('members.documentRemove')
  removeDocument(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Param('docId', ParseUUIDPipe) docId: string) {
    return this.members.removeDocument(p, id, docId);
  }

  @Post(':id/status-change')
  @Idempotent()
  @RequirePermission('members.status.change')
  @Audit('members.statusChangeRequest')
  status(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: StatusDto) {
    return this.members.requestStatusChange(p, id, dto);
  }

  @Post(':id/share-transactions')
  @Idempotent()
  @RequirePermission('members.shares.manage')
  @Audit('members.shareTxnRequest')
  share(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ShareDto) {
    return this.members.requestShareTxn(p, id, dto);
  }

  @Get(':id/ledger')
  @RequirePermission('members.view')
  ledger(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Query() q: LedgerQueryDto) {
    return this.members.ledger(p, id, q.from, q.to);
  }

  @Get(':id/pdf/:doc')
  @RequirePermission('members.view')
  async pdf(
    @CurrentUser() p: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('doc') doc: string,
    @Query() q: PdfQueryDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const member = await this.members.get(p, id);
    const ledger = doc === 'statement' ? await this.members.ledgerRows(id, q.from, q.to) : [];
    const { buffer, filename } = await this.documents.memberDocument(doc, member, q.lang, { from: q.from, to: q.to, ledger });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
    return new StreamableFile(buffer);
  }
}
