import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ENV, Env } from '../../config/env';
import { PrismaService } from '../../prisma/prisma.service';
import { AppError, notFound } from '../../common/errors';

const ALLOWED: Record<string, { ext: string; magic: (b: Buffer) => boolean }> = {
  'image/jpeg': { ext: 'jpg', magic: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  'image/png': { ext: 'png', magic: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  'image/webp': { ext: 'webp', magic: (b) => b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP' },
  'application/pdf': { ext: 'pdf', magic: (b) => b.subarray(0, 5).toString() === '%PDF-' },
};

/**
 * S3-compatible object storage (rules §2: never Supabase Storage). The 'local' driver is for development
 * only (blocked in production by env validation). Only metadata + storage key are stored in cssl_stored_files.
 */
@Injectable()
export class StorageService {
  private readonly s3?: S3Client;

  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly prisma: PrismaService,
  ) {
    if (env.STORAGE_DRIVER === 's3') {
      this.s3 = new S3Client({
        region: env.S3_REGION,
        endpoint: env.S3_ENDPOINT,
        forcePathStyle: env.S3_FORCE_PATH_STYLE,
        credentials: { accessKeyId: env.S3_ACCESS_KEY_ID!, secretAccessKey: env.S3_SECRET_ACCESS_KEY! },
      });
    }
  }

  async save(file: { buffer: Buffer; mimetype: string; originalname: string; size: number }, purpose: string, userId: string | null) {
    if (file.size > this.env.UPLOAD_MAX_BYTES) throw new AppError('FILE_TOO_LARGE', HttpStatus.PAYLOAD_TOO_LARGE, { maxBytes: this.env.UPLOAD_MAX_BYTES });
    const kind = ALLOWED[file.mimetype];
    // Trust the bytes, not the declared type.
    if (!kind || !kind.magic(file.buffer)) throw new AppError('FILE_TYPE_NOT_ALLOWED', HttpStatus.UNSUPPORTED_MEDIA_TYPE);
    const now = new Date();
    const key = `${purpose}/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, '0')}/${randomUUID()}.${kind.ext}`;
    const sha256 = createHash('sha256').update(file.buffer).digest('hex');

    if (this.s3) {
      await this.s3.send(
        new PutObjectCommand({ Bucket: this.env.S3_BUCKET, Key: key, Body: file.buffer, ContentType: file.mimetype, ServerSideEncryption: 'AES256' }),
      );
    } else {
      const full = this.localPath(key);
      await fs.mkdir(path.dirname(full), { recursive: true });
      await fs.writeFile(full, file.buffer);
    }
    return this.prisma.storedFile.create({
      data: {
        storage_key: key,
        purpose,
        original_name: file.originalname.replace(/[^\w.\- ]/g, '_').slice(0, 255),
        content_type: file.mimetype,
        size_bytes: file.size,
        sha256,
        uploaded_by: userId,
      },
    });
  }

  /**
   * Check that a stored file may be attached to a record: it has the expected purpose (and is an image when
   * required), the caller uploaded it, and nothing references it yet. Without this a caller could attach, and
   * so download, any file whose id they learn, such as another branch's KYC document.
   */
  async assertAttachable(fileId: string, purpose: string, userId: string, opts: { image?: boolean } = {}) {
    const f = await this.prisma.storedFile.findUnique({ where: { id: fileId } });
    if (!f || f.purpose !== purpose || (opts.image && !f.content_type.startsWith('image/'))) {
      throw new AppError('FILE_TYPE_NOT_ALLOWED', HttpStatus.UNPROCESSABLE_ENTITY);
    }
    if (f.uploaded_by !== userId || (await this.isReferenced(fileId))) {
      throw new AppError('FILE_NOT_AVAILABLE', HttpStatus.UNPROCESSABLE_ENTITY);
    }
    return f;
  }

  /** True when any record already points at the file. */
  private async isReferenced(id: string) {
    const counts = await Promise.all([
      this.prisma.member.count({ where: { OR: [{ photo_file_id: id }, { signature_file_id: id }] } }),
      this.prisma.memberDocument.count({ where: { file_id: id } }),
      this.prisma.loanDocument.count({ where: { file_id: id } }),
      this.prisma.loanCollateral.count({ where: { file_id: id } }),
      this.prisma.society.count({ where: { logo_file_id: id } }),
    ]);
    return counts.some((n) => n > 0);
  }

  async read(fileId: string): Promise<{ buffer: Buffer; contentType: string; name: string }> {
    const meta = await this.prisma.storedFile.findUnique({ where: { id: fileId } });
    if (!meta) throw notFound('file');
    let buffer: Buffer;
    if (this.s3) {
      const out = await this.s3.send(new GetObjectCommand({ Bucket: this.env.S3_BUCKET, Key: meta.storage_key }));
      buffer = Buffer.from(await out.Body!.transformToByteArray());
    } else {
      // A record whose file is gone (e.g. ephemeral staging storage) is a 404, not a server error.
      buffer = await fs.readFile(this.localPath(meta.storage_key)).catch((e: NodeJS.ErrnoException) => {
        if (e.code === 'ENOENT') throw notFound('file');
        throw e;
      });
    }
    return { buffer, contentType: meta.content_type, name: meta.original_name };
  }

  private localPath(key: string) {
    const root = path.resolve(this.env.STORAGE_LOCAL_DIR);
    const full = path.resolve(root, key);
    if (!full.startsWith(root)) throw new AppError('FORBIDDEN', HttpStatus.FORBIDDEN);
    return full;
  }
}
