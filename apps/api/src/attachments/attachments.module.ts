import {
  BadRequestException,
  CallHandler,
  CanActivate,
  Controller,
  Delete,
  ExecutionContext,
  Get,
  HttpCode,
  Injectable,
  Module,
  NestInterceptor,
  Param,
  PayloadTooLargeException,
  Post,
  Query,
  Res,
  StreamableFile,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { catchError, throwError } from 'rxjs';
import { FilesInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { Throttle } from '@nestjs/throttler';
import { AccessService } from '../access/access.service';
import { mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { diskStorage } from 'multer';
import { config } from '../common/config';
import { Ctx, type AuthUser, type ReqCtx } from '../common/context';
import { Errors } from '../common/errors';
import { AttachmentsService } from './attachments.service';
import { PREVIEWABLE } from './file-types';
import { StorageService } from './storage.service';

const uploadStorage = diskStorage({
  destination: (_req, _file, cb) => {
    const dir = `${config.uploadDir()}/.tmp`;
    mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: (_req, _file, cb) => cb(null, randomUUID()),
});

/** Gives Multer's limit errors the same `code` shape as the rest of the API. */
@Injectable()
class UploadErrorsInterceptor implements NestInterceptor {
  intercept(_ctx: ExecutionContext, next: CallHandler) {
    return next.handle().pipe(
      catchError((e: unknown) => {
        if (e instanceof PayloadTooLargeException) return throwError(() => Errors.tooLarge('FILE_TOO_LARGE', { maxBytes: config.maxFileBytes() }));
        if (e instanceof BadRequestException && typeof e.getResponse() === 'object' && !(e.getResponse() as { code?: string }).code) {
          return throwError(() => Errors.badRequest('UPLOAD_INVALID', e.message));
        }
        return throwError(() => e);
      }),
    );
  }
}

/** Runs before Multer, so users who cannot edit the card never get bytes written to disk. */
@Injectable()
class CanEditCardGuard implements CanActivate {
  constructor(private readonly access: AccessService) {}
  async canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest<Request>();
    const user = req.user as AuthUser | undefined;
    if (!user) return false;
    await this.access.card(user.userId, String(req.params.cardId), 'edit');
    return true;
  }
}

/** RFC 6266 / 5987 header with an ASCII fallback, so non-ASCII names survive and quotes cannot break out. */
function contentDisposition(type: 'inline' | 'attachment', name: string) {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

@ApiTags('attachments')
@ApiBearerAuth()
@Controller()
export class AttachmentsController {
  constructor(private readonly attachments: AttachmentsService) {}

  @Get('cards/:cardId/attachments')
  list(@Ctx() ctx: ReqCtx, @Param('cardId') cardId: string) {
    return this.attachments.list(ctx.userId, cardId);
  }

  @ApiConsumes('multipart/form-data')
  @Post('cards/:cardId/attachments')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @UseGuards(CanEditCardGuard)
  @UseInterceptors(
    UploadErrorsInterceptor,
    FilesInterceptor('files', config.maxFilesPerUpload(), {
      storage: uploadStorage,
      limits: { fileSize: config.maxFileBytes(), files: config.maxFilesPerUpload(), fields: 5 },
    }),
  )
  upload(@Ctx() ctx: ReqCtx, @Param('cardId') cardId: string, @UploadedFiles() files: Express.Multer.File[]) {
    return this.attachments.upload(ctx, cardId, files);
  }

  /** `?inline=1` previews images and PDFs; everything else always downloads. */
  @Get('attachments/:id/content')
  async content(@Ctx() ctx: ReqCtx, @Param('id') id: string, @Query('inline') inline: string | undefined, @Res({ passthrough: true }) res: Response) {
    const { attachment: a, stream } = await this.attachments.open(ctx.userId, id);
    const disposition = inline === '1' && PREVIEWABLE.has(a.mimeType) ? 'inline' : 'attachment';
    res.set({
      'Content-Type': a.mimeType,
      'Content-Length': String(a.size),
      'Content-Disposition': contentDisposition(disposition, a.filename),
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
      'Cache-Control': 'private, no-store',
    });
    return new StreamableFile(stream());
  }

  @HttpCode(204)
  @Delete('attachments/:id')
  remove(@Ctx() ctx: ReqCtx, @Param('id') id: string) {
    return this.attachments.remove(ctx, id);
  }
}

@Module({
  providers: [AttachmentsService, StorageService],
  controllers: [AttachmentsController],
  exports: [StorageService, AttachmentsService],
})
export class AttachmentsModule {}
