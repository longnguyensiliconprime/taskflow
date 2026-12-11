import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import { AccessService } from '../access/access.service';
import { AuditService } from '../audit/audit.service';
import { config } from '../common/config';
import type { ReqCtx } from '../common/context';
import { Errors } from '../common/errors';
import { atLeast } from '../common/roles';
import { EventsService } from '../events/events.module';
import { PrismaService } from '../prisma/prisma.service';
import { cleanFilename, detectType, PREVIEWABLE } from './file-types';
import { StorageService } from './storage.service';

export const attachmentSelect = {
  id: true,
  cardId: true,
  filename: true,
  mimeType: true,
  size: true,
  createdAt: true,
  uploaderId: true,
  uploader: { select: { id: true, name: true } },
} as const;

type Row = { uploaderId: string | null };
type Perms = { canEdit: boolean };

@Injectable()
export class AttachmentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    private readonly events: EventsService,
  ) {}

  /** Owner/Admin may delete any file; others only their own, and only while they can edit the board. */
  canDelete(a: Row, userId: string, role: Parameters<typeof atLeast>[0], perms: Perms) {
    return perms.canEdit && (atLeast(role, 'ADMIN') || a.uploaderId === userId);
  }

  async list(userId: string, cardId: string) {
    const { membership, perms } = await this.access.card(userId, cardId, 'view');
    const rows = await this.prisma.attachment.findMany({ where: { cardId }, orderBy: { createdAt: 'asc' }, select: attachmentSelect });
    return rows.map((a) => ({ ...a, previewable: PREVIEWABLE.has(a.mimeType), canDelete: this.canDelete(a, userId, membership.role, perms) }));
  }

  async upload(ctx: ReqCtx, cardId: string, files: Express.Multer.File[] = []) {
    const moved: string[] = [];
    try {
      const { card, board } = await this.access.card(ctx.userId, cardId, 'edit');
      if (!files.length) throw Errors.badRequest('NO_FILES');
      const prepared: { f: Express.Multer.File; filename: string; mimeType: string; key: string }[] = [];
      for (const f of files) {
        const filename = cleanFilename(f.originalname);
        const mimeType = await detectType(f.path, filename, f.size);
        if (!mimeType) throw Errors.badRequest('FILE_TYPE_NOT_ALLOWED', undefined, { filename });
        prepared.push({ f, filename, mimeType, key: `${board.workspaceId}/${board.id}/${card.id}/${randomUUID()}` });
      }
      const total = prepared.reduce((s, p) => s + p.f.size, 0);
      const quota = config.workspaceQuotaBytes();

      const created = await this.prisma.$transaction(async (tx) => {
        // Lock the workspace row so parallel uploads cannot both pass the quota check.
        await tx.$queryRaw`SELECT id FROM "Workspace" WHERE id = ${board.workspaceId} FOR UPDATE`;
        const used = (await tx.attachment.aggregate({ where: { workspaceId: board.workspaceId }, _sum: { size: true } }))._sum.size ?? 0;
        if (used + total > quota) throw Errors.tooLarge('WORKSPACE_QUOTA_EXCEEDED', { used, quota });
        const rows: Prisma.AttachmentGetPayload<{ select: typeof attachmentSelect }>[] = [];
        for (const p of prepared) {
          await this.storage.put(p.f.path, p.key);
          moved.push(p.key);
          const row = await tx.attachment.create({
            data: {
              workspaceId: board.workspaceId,
              boardId: board.id,
              cardId: card.id,
              uploaderId: ctx.userId,
              filename: p.filename,
              mimeType: p.mimeType,
              size: p.f.size,
              storageKey: p.key,
            },
            select: attachmentSelect,
          });
          await this.audit.log(
            {
              workspaceId: board.workspaceId,
              action: 'attachment.uploaded',
              entityType: 'attachment',
              entityId: row.id,
              metadata: { boardId: board.id, cardId: card.id, cardTitle: card.title, filename: row.filename, size: row.size, mimeType: row.mimeType },
            },
            ctx,
            tx,
          );
          rows.push(row);
        }
        return rows;
      });
      moved.length = 0;
      await this.events.publish({
        type: 'attachment.added',
        workspaceId: board.workspaceId,
        boardId: board.id,
        actorId: ctx.userId,
        data: { cardId: card.id, attachments: created.map((a) => ({ id: a.id, filename: a.filename, size: a.size, mimeType: a.mimeType })) },
      });
      return created.map((a) => ({ ...a, previewable: PREVIEWABLE.has(a.mimeType), canDelete: true }));
    } finally {
      await Promise.all(moved.map((k) => this.storage.remove(k)));
      await Promise.all(files.map((f) => rm(f.path, { force: true })));
    }
  }

  async open(userId: string, id: string) {
    const a = await this.prisma.attachment.findUnique({ where: { id } });
    if (!a) throw Errors.notFound('ATTACHMENT_NOT_FOUND');
    await this.access.card(userId, a.cardId, 'view', 'ATTACHMENT_NOT_FOUND');
    return { attachment: a, stream: () => createReadStream(this.storage.path(a.storageKey)) };
  }

  async remove(ctx: ReqCtx, id: string) {
    const a = await this.prisma.attachment.findUnique({ where: { id } });
    if (!a) throw Errors.notFound('ATTACHMENT_NOT_FOUND');
    const { board, membership, perms, card } = await this.access.card(ctx.userId, a.cardId, 'view', 'ATTACHMENT_NOT_FOUND');
    if (!this.canDelete(a, ctx.userId, membership.role, perms)) throw Errors.forbidden();
    await this.prisma.$transaction(async (tx) => {
      await tx.attachment.delete({ where: { id } });
      await this.audit.log(
        {
          workspaceId: board.workspaceId,
          action: 'attachment.deleted',
          entityType: 'attachment',
          entityId: id,
          metadata: { boardId: board.id, cardId: a.cardId, cardTitle: card.title, filename: a.filename, uploaderId: a.uploaderId },
        },
        ctx,
        tx,
      );
    });
    await this.storage.remove(a.storageKey);
    await this.events.publish({
      type: 'attachment.deleted',
      workspaceId: board.workspaceId,
      boardId: board.id,
      actorId: ctx.userId,
      data: { cardId: a.cardId, attachmentId: id, filename: a.filename },
    });
  }
}
