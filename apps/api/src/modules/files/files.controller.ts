import { Controller, Get, HttpStatus, Param, ParseUUIDPipe, Post, Query, Res, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Audit, CurrentUser, RequirePermission, UserTypes } from '../../common/decorators';
import { AppError } from '../../common/errors';
import { PrismaService } from '../../prisma/prisma.service';
import { Principal } from '../rbac/principal';
import { StorageService } from './storage.service';

const PURPOSES = ['society-logo', 'member-photo', 'member-signature', 'member-document', 'loan-document'] as const;

@ApiTags('files')
@ApiBearerAuth()
@Controller('files')
export class FilesController {
  constructor(
    private readonly storage: StorageService,
    private readonly prisma: PrismaService,
  ) {}

  @Post()
  @ApiConsumes('multipart/form-data')
  @RequirePermission('members.view')
  @Audit('files.upload')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 20 * 1024 * 1024 } }))
  async upload(@CurrentUser() p: Principal, @UploadedFile() file: Express.Multer.File, @Query('purpose') purpose: string) {
    if (!file) throw new AppError('VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY, { field: 'file' });
    if (!PURPOSES.includes(purpose as (typeof PURPOSES)[number])) {
      throw new AppError('VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY, { field: 'purpose' });
    }
    if (purpose === 'society-logo' && !p.hasAny('society.manage')) throw new AppError('FORBIDDEN', HttpStatus.FORBIDDEN);
    if (purpose.startsWith('member-') && !p.hasAny('members.documents.manage') && !p.hasAny('members.create')) {
      throw new AppError('FORBIDDEN', HttpStatus.FORBIDDEN);
    }
    if (purpose === 'loan-document' && !p.hasAny('loans.apply')) throw new AppError('FORBIDDEN', HttpStatus.FORBIDDEN);
    const saved = await this.storage.save(file, purpose, p.userId);
    return { id: saved.id, contentType: saved.content_type, sizeBytes: saved.size_bytes, originalName: saved.original_name };
  }

  /**
   * Stream a file after authorisation. Member files require members.view in the member's branch;
   * the society logo is available to every signed-in user.
   */
  @Get(':id')
  @UserTypes('STAFF', 'CUSTOMER')
  async download(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) {
    const meta = await this.prisma.storedFile.findUnique({ where: { id } });
    if (!meta) throw new AppError('NOT_FOUND', HttpStatus.NOT_FOUND);
    // A file is readable only when the caller may see every record that references it, so attaching a
    // file somewhere else can never widen who can read it.
    if (meta.purpose.startsWith('member-')) {
      const members = await this.prisma.member.findMany({
        where: {
          OR: [{ photo_file_id: id }, { signature_file_id: id }, { documents: { some: { file_id: id } } }],
        },
        select: { id: true, branch_id: true },
      });
      const own = p.userType === 'CUSTOMER' && members.length > 0 && members.every((m) => m.id === p.memberId);
      const staff = p.userType === 'STAFF' && members.every((m) => p.canInBranch('members.view', m.branch_id));
      // An unattached upload is only visible to its uploader.
      if (!own && !(staff && (members.length > 0 || meta.uploaded_by === p.userId))) throw new AppError('FORBIDDEN', HttpStatus.FORBIDDEN);
    }
    if (meta.purpose === 'loan-document') {
      // Loan documents and security papers: loans.view in the loan's branch.
      const loans = await this.prisma.loanAccount.findMany({
        where: { OR: [{ documents: { some: { file_id: id } } }, { collaterals: { some: { file_id: id } } }] },
        select: { branch_id: true },
      });
      const staff = p.userType === 'STAFF'
        && (loans.length > 0 ? loans.every((l) => p.canInBranch('loans.view', l.branch_id)) : meta.uploaded_by === p.userId);
      if (!staff) throw new AppError('FORBIDDEN', HttpStatus.FORBIDDEN);
    }
    const f = await this.storage.read(id);
    res.setHeader('Content-Type', f.contentType);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(f.name)}"`);
    return new StreamableFile(f.buffer);
  }
}
