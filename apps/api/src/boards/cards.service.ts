import { Injectable } from '@nestjs/common';
import type { Board, Card, Prisma } from '@prisma/client';
import { AccessService } from '../access/access.service';
import { attachmentSelect } from '../attachments/attachments.service';
import { PREVIEWABLE } from '../attachments/file-types';
import { StorageService } from '../attachments/storage.service';
import { AuditService, diffFields } from '../audit/audit.service';
import type { ReqCtx } from '../common/context';
import { Errors } from '../common/errors';
import { atLeast } from '../common/roles';
import { EventsService } from '../events/events.module';
import { PrismaService } from '../prisma/prisma.service';
import type { CommentDto, CreateCardDto, MoveCardDto, UpdateCardDto } from './boards.dto';
import { activeCardsOf, clamp, lockBoard, renumberCards } from './positions';

const toDate = (v: string | null | undefined) => (v === undefined ? undefined : v === null ? null : new Date(v));

/** Last writer of each card field: { title: { version: 3, userId } }. Moves are tracked as `position`. */
type EditMeta = Record<string, { version: number; userId: string }>;
export interface Overwrite {
  field: string;
  userId: string;
}

/** Fields that changed after the editor's base version, written by someone else, and now replaced. */
export function findOverwrites(meta: EditMeta, fields: string[], baseVersion: number | undefined, userId: string): Overwrite[] {
  if (baseVersion === undefined) return [];
  return fields.filter((f) => meta[f] && meta[f].version > baseVersion && meta[f].userId !== userId).map((f) => ({ field: f, userId: meta[f].userId }));
}

const stamp = (meta: EditMeta, fields: string[], version: number, userId: string): EditMeta => ({
  ...meta,
  ...Object.fromEntries(fields.map((f) => [f, { version, userId }])),
});

export const cardPayload = (c: Card) => ({
  id: c.id,
  boardId: c.boardId,
  columnId: c.columnId,
  title: c.title,
  priority: c.priority,
  dueDate: c.dueDate,
  assigneeId: c.assigneeId,
  position: c.position,
  archivedAt: c.archivedAt,
  version: c.version,
});

const lockCard = (tx: Prisma.TransactionClient, id: string) => tx.$queryRaw`SELECT id FROM "Card" WHERE id = ${id} FOR UPDATE`;

@Injectable()
export class CardsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
    private readonly storage: StorageService,
  ) {}

  private publish(type: string, board: Board, ctx: ReqCtx, data: Record<string, unknown>) {
    return this.events.publish({ type, workspaceId: board.workspaceId, boardId: board.id, actorId: ctx.userId, data: { board: { id: board.id, name: board.name }, ...data } });
  }

  /** Assignees must be non-viewer members who can see the board. */
  private async checkAssignee(board: Board, assigneeId: string | null | undefined) {
    if (!assigneeId) return;
    const m = await this.prisma.membership.findUnique({ where: { workspaceId_userId: { workspaceId: board.workspaceId, userId: assigneeId } } });
    if (!m || m.role === 'VIEWER' || !this.access.boardPermissions(board, m).canView) throw Errors.badRequest('INVALID_ASSIGNEE');
  }

  private canDelete(card: Card, userId: string, perms: { canEdit: boolean; canManage: boolean }) {
    return perms.canManage || (perms.canEdit && card.createdById === userId);
  }

  async create(ctx: ReqCtx, boardId: string, dto: CreateCardDto) {
    const { board } = await this.access.board(ctx.userId, boardId, 'edit');
    await this.checkAssignee(board, dto.assigneeId);
    const { card, column } = await this.prisma.$transaction(async (tx) => {
      await lockBoard(tx, boardId);
      const column = await tx.column.findFirst({ where: { id: dto.columnId, boardId } });
      if (!column) throw Errors.badRequest('INVALID_COLUMN');
      const position = await tx.card.count({ where: { columnId: column.id, archivedAt: null } });
      const card = await tx.card.create({
        data: {
          boardId,
          columnId: column.id,
          title: dto.title,
          description: dto.description,
          assigneeId: dto.assigneeId ?? null,
          dueDate: toDate(dto.dueDate) ?? null,
          priority: dto.priority ?? 'MEDIUM',
          position,
          createdById: ctx.userId,
        },
      });
      await this.audit.log(
        { workspaceId: board.workspaceId, action: 'card.created', entityType: 'card', entityId: card.id, metadata: { boardId, title: card.title, column: column.name } },
        ctx,
        tx,
      );
      return { card, column };
    });
    await this.publish('card.created', board, ctx, { card: cardPayload(card), column: { id: column.id, name: column.name } });
    return card;
  }

  async get(userId: string, cardId: string) {
    const { card, perms, membership } = await this.access.card(userId, cardId, 'view');
    const full = await this.prisma.card.findUniqueOrThrow({
      where: { id: card.id },
      include: {
        column: { select: { id: true, name: true } },
        assignee: { select: { id: true, name: true } },
        createdBy: { select: { id: true, name: true } },
        comments: { orderBy: { createdAt: 'asc' }, include: { author: { select: { id: true, name: true } } } },
        attachments: { orderBy: { createdAt: 'asc' }, select: attachmentSelect },
      },
    });
    const { editMeta: _meta, ...rest } = full;
    return {
      ...rest,
      attachments: full.attachments.map((a) => ({
        ...a,
        previewable: PREVIEWABLE.has(a.mimeType),
        canDelete: perms.canEdit && (atLeast(membership.role, 'ADMIN') || a.uploaderId === userId),
      })),
      permissions: { ...perms, canDelete: this.canDelete(card, userId, perms), canUpload: perms.canEdit },
    };
  }

  async update(ctx: ReqCtx, cardId: string, dto: UpdateCardDto) {
    const { baseVersion, ...fields } = dto;
    const { card: before, board } = await this.access.card(ctx.userId, cardId, 'edit');
    if (fields.assigneeId !== undefined && fields.assigneeId !== before.assigneeId) await this.checkAssignee(board, fields.assigneeId);
    const patch = { ...fields, dueDate: toDate(fields.dueDate) };
    const r = await this.prisma.$transaction(async (tx) => {
      await lockCard(tx, cardId);
      const card = await tx.card.findUniqueOrThrow({ where: { id: cardId } });
      const changes = diffFields(card, patch, ['description']);
      const keys = Object.keys(changes);
      if (!keys.length) return { card, changes, overwritten: [] as Overwrite[] };
      const meta = (card.editMeta ?? {}) as EditMeta;
      const overwritten = findOverwrites(meta, keys, baseVersion, ctx.userId);
      const version = card.version + 1;
      const updated = await tx.card.update({
        where: { id: cardId },
        data: { ...patch, version, editMeta: stamp(meta, keys, version, ctx.userId) },
      });
      await this.audit.log(
        {
          workspaceId: board.workspaceId,
          action: 'card.updated',
          entityType: 'card',
          entityId: cardId,
          metadata: { boardId: board.id, title: updated.title, changes, ...(overwritten.length ? { overwritten } : {}) },
        },
        ctx,
        tx,
      );
      return { card: updated, changes, overwritten };
    });
    if (Object.keys(r.changes).length) {
      await this.publish('card.updated', board, ctx, { card: cardPayload(r.card), fields: Object.keys(r.changes), changes: r.changes, overwritten: r.overwritten });
    }
    const { editMeta: _m, ...card } = r.card;
    return { ...card, overwritten: r.overwritten };
  }

  async move(ctx: ReqCtx, cardId: string, dto: MoveCardDto) {
    const { board } = await this.access.card(ctx.userId, cardId, 'edit');
    const r = await this.prisma.$transaction(async (tx) => {
      await lockBoard(tx, board.id);
      const card = await tx.card.findUniqueOrThrow({ where: { id: cardId }, include: { column: true } });
      if (card.archivedAt) throw Errors.conflict('CARD_ARCHIVED');
      const target = await tx.column.findFirst({ where: { id: dto.columnId, boardId: board.id } });
      if (!target) throw Errors.badRequest('INVALID_COLUMN');

      const sourceCards = await activeCardsOf(tx, card.columnId);
      const fromIndex = sourceCards.findIndex((c) => c.id === cardId);
      const remaining = sourceCards.filter((c) => c.id !== cardId);
      const sameColumn = target.id === card.columnId;
      const targetCards = sameColumn ? remaining : await activeCardsOf(tx, target.id);
      const toIndex = clamp(dto.index, 0, targetCards.length);
      if (sameColumn && toIndex === fromIndex) return { result: { id: cardId, columnId: target.id, position: toIndex, version: card.version, overwritten: [] as Overwrite[] } };

      const meta = (card.editMeta ?? {}) as EditMeta;
      const overwritten = findOverwrites(meta, ['position'], dto.baseVersion, ctx.userId);
      const version = card.version + 1;
      await tx.card.update({ where: { id: cardId }, data: { columnId: target.id, version, editMeta: stamp(meta, ['position'], version, ctx.userId) } });
      if (!sameColumn) await renumberCards(tx, remaining);
      targetCards.splice(toIndex, 0, { id: cardId, position: -1 });
      await renumberCards(tx, targetCards);
      const metadata = { boardId: board.id, title: card.title, fromColumn: card.column.name, toColumn: target.name, fromIndex, toIndex };
      await this.audit.log({ workspaceId: board.workspaceId, action: 'card.moved', entityType: 'card', entityId: cardId, metadata: { ...metadata, ...(overwritten.length ? { overwritten } : {}) } }, ctx, tx);
      const updated = await tx.card.findUniqueOrThrow({ where: { id: cardId } });
      return {
        result: { id: cardId, columnId: target.id, position: toIndex, version, overwritten },
        event: { card: cardPayload(updated), from: { columnId: card.columnId, column: card.column.name, index: fromIndex }, to: { columnId: target.id, column: target.name, index: toIndex }, overwritten },
      };
    });
    if (r.event) await this.publish('card.moved', board, ctx, r.event);
    return r.result;
  }

  async archive(ctx: ReqCtx, cardId: string) {
    const { card, board } = await this.access.card(ctx.userId, cardId, 'edit');
    if (card.archivedAt) return card;
    const updated = await this.prisma.$transaction(async (tx) => {
      await lockBoard(tx, board.id);
      const updated = await tx.card.update({ where: { id: cardId }, data: { archivedAt: new Date(), version: { increment: 1 } } });
      await renumberCards(tx, await activeCardsOf(tx, card.columnId));
      await this.audit.log({ workspaceId: board.workspaceId, action: 'card.archived', entityType: 'card', entityId: cardId, metadata: { boardId: board.id, title: card.title } }, ctx, tx);
      return updated;
    });
    await this.publish('card.archived', board, ctx, { card: cardPayload(updated) });
    return updated;
  }

  async restore(ctx: ReqCtx, cardId: string) {
    const { card, board } = await this.access.card(ctx.userId, cardId, 'edit');
    if (!card.archivedAt) return card;
    const updated = await this.prisma.$transaction(async (tx) => {
      await lockBoard(tx, board.id);
      const position = await tx.card.count({ where: { columnId: card.columnId, archivedAt: null } });
      const updated = await tx.card.update({ where: { id: cardId }, data: { archivedAt: null, position, version: { increment: 1 } } });
      await this.audit.log({ workspaceId: board.workspaceId, action: 'card.restored', entityType: 'card', entityId: cardId, metadata: { boardId: board.id, title: card.title } }, ctx, tx);
      return updated;
    });
    await this.publish('card.restored', board, ctx, { card: cardPayload(updated) });
    return updated;
  }

  /** Permanent delete: board managers, or the card's creator if they can still edit. */
  async remove(ctx: ReqCtx, cardId: string) {
    const { card, board, perms } = await this.access.card(ctx.userId, cardId, 'edit');
    if (!this.canDelete(card, ctx.userId, perms)) throw Errors.forbidden();
    await this.prisma.$transaction(async (tx) => {
      await lockBoard(tx, board.id);
      await this.audit.log({ workspaceId: board.workspaceId, action: 'card.deleted', entityType: 'card', entityId: cardId, metadata: { boardId: board.id, title: card.title } }, ctx, tx);
      await tx.card.delete({ where: { id: cardId } });
      if (!card.archivedAt) await renumberCards(tx, await activeCardsOf(tx, card.columnId));
    });
    await this.storage.removePrefix(board.workspaceId, board.id, cardId);
    await this.publish('card.deleted', board, ctx, { card: cardPayload(card) });
  }

  async addComment(ctx: ReqCtx, cardId: string, dto: CommentDto) {
    const { card, board } = await this.access.card(ctx.userId, cardId, 'comment');
    const comment = await this.prisma.$transaction(async (tx) => {
      const comment = await tx.comment.create({
        data: { cardId, authorId: ctx.userId, body: dto.body },
        include: { author: { select: { id: true, name: true } } },
      });
      await this.audit.log(
        { workspaceId: board.workspaceId, action: 'comment.created', entityType: 'comment', entityId: comment.id, metadata: { boardId: board.id, cardId, cardTitle: card.title } },
        ctx,
        tx,
      );
      return comment;
    });
    await this.publish('comment.created', board, ctx, { cardId, card: { id: card.id, title: card.title }, comment: { id: comment.id, body: comment.body, author: comment.author, createdAt: comment.createdAt } });
    return comment;
  }

  private async commentAccess(userId: string, commentId: string) {
    const comment = await this.prisma.comment.findUnique({ where: { id: commentId } });
    if (!comment) throw Errors.notFound('COMMENT_NOT_FOUND');
    const acc = await this.access.card(userId, comment.cardId, 'view', 'COMMENT_NOT_FOUND');
    return { comment, ...acc };
  }

  async editComment(ctx: ReqCtx, commentId: string, dto: CommentDto) {
    const { comment, board, card } = await this.commentAccess(ctx.userId, commentId);
    if (comment.authorId !== ctx.userId) throw Errors.forbidden('NOT_COMMENT_AUTHOR');
    const updated = await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      const updated = await tx.comment.update({ where: { id: commentId }, data: { body: dto.body }, include: { author: { select: { id: true, name: true } } } });
      await this.audit.log(
        { workspaceId: board.workspaceId, action: 'comment.updated', entityType: 'comment', entityId: commentId, metadata: { boardId: board.id, cardId: comment.cardId } },
        ctx,
        tx,
      );
      return updated;
    });
    await this.publish('comment.updated', board, ctx, { cardId: comment.cardId, card: { id: card.id, title: card.title }, comment: { id: updated.id, body: updated.body, author: updated.author, updatedAt: updated.updatedAt } });
    return updated;
  }

  async removeComment(ctx: ReqCtx, commentId: string) {
    const { comment, board, membership, card } = await this.commentAccess(ctx.userId, commentId);
    if (comment.authorId !== ctx.userId && !atLeast(membership.role, 'ADMIN')) throw Errors.forbidden();
    await this.prisma.$transaction(async (tx) => {
      await tx.comment.delete({ where: { id: commentId } });
      await this.audit.log(
        { workspaceId: board.workspaceId, action: 'comment.deleted', entityType: 'comment', entityId: commentId, metadata: { boardId: board.id, cardId: comment.cardId, authorId: comment.authorId } },
        ctx,
        tx,
      );
    });
    await this.publish('comment.deleted', board, ctx, { cardId: comment.cardId, card: { id: card.id, title: card.title }, comment: { id: commentId } });
  }
}
