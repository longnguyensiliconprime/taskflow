import { Injectable } from '@nestjs/common';
import type { Board, Card, Prisma } from '@prisma/client';
import { AccessService } from '../access/access.service';
import { AuditService, diffFields } from '../audit/audit.service';
import type { ReqCtx } from '../common/context';
import { Errors } from '../common/errors';
import { atLeast } from '../common/roles';
import { PrismaService } from '../prisma/prisma.service';
import type { CommentDto, CreateCardDto, MoveCardDto, UpdateCardDto } from './boards.dto';
import { activeCardsOf, clamp, lockBoard, renumberCards } from './positions';

const toDate = (v: string | null | undefined) => (v === undefined ? undefined : v === null ? null : new Date(v));

@Injectable()
export class CardsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
  ) {}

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
    return this.prisma.$transaction(async (tx) => {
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
      return card;
    });
  }

  async get(userId: string, cardId: string) {
    const { card, perms } = await this.access.card(userId, cardId, 'view');
    const full = await this.prisma.card.findUniqueOrThrow({
      where: { id: card.id },
      include: {
        column: { select: { id: true, name: true } },
        assignee: { select: { id: true, name: true } },
        createdBy: { select: { id: true, name: true } },
        comments: { orderBy: { createdAt: 'asc' }, include: { author: { select: { id: true, name: true } } } },
      },
    });
    return { ...full, permissions: { ...perms, canDelete: this.canDelete(card, userId, perms) } };
  }

  async update(ctx: ReqCtx, cardId: string, dto: UpdateCardDto) {
    const { card, board } = await this.access.card(ctx.userId, cardId, 'edit');
    if (dto.assigneeId !== undefined && dto.assigneeId !== card.assigneeId) await this.checkAssignee(board, dto.assigneeId);
    const patch = { ...dto, dueDate: toDate(dto.dueDate) };
    const changes = diffFields(card, patch, ['description']);
    if (!Object.keys(changes).length) return card;
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.card.update({ where: { id: cardId }, data: patch });
      await this.audit.log(
        { workspaceId: board.workspaceId, action: 'card.updated', entityType: 'card', entityId: cardId, metadata: { boardId: board.id, title: updated.title, changes } },
        ctx,
        tx,
      );
      return updated;
    });
  }

  async move(ctx: ReqCtx, cardId: string, dto: MoveCardDto) {
    const { board } = await this.access.card(ctx.userId, cardId, 'edit');
    return this.prisma.$transaction(async (tx) => {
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
      if (sameColumn && toIndex === fromIndex) return { id: cardId, columnId: target.id, position: toIndex };

      if (!sameColumn) {
        await tx.card.update({ where: { id: cardId }, data: { columnId: target.id } });
        await renumberCards(tx, remaining);
      }
      targetCards.splice(toIndex, 0, { id: cardId, position: -1 });
      await renumberCards(tx, targetCards);
      await this.audit.log(
        {
          workspaceId: board.workspaceId,
          action: 'card.moved',
          entityType: 'card',
          entityId: cardId,
          metadata: { boardId: board.id, title: card.title, fromColumn: card.column.name, toColumn: target.name, fromIndex, toIndex },
        },
        ctx,
        tx,
      );
      return { id: cardId, columnId: target.id, position: toIndex };
    });
  }

  async archive(ctx: ReqCtx, cardId: string) {
    const { card, board } = await this.access.card(ctx.userId, cardId, 'edit');
    if (card.archivedAt) return card;
    return this.prisma.$transaction(async (tx) => {
      await lockBoard(tx, board.id);
      const updated = await tx.card.update({ where: { id: cardId }, data: { archivedAt: new Date() } });
      await renumberCards(tx, await activeCardsOf(tx, card.columnId));
      await this.audit.log({ workspaceId: board.workspaceId, action: 'card.archived', entityType: 'card', entityId: cardId, metadata: { boardId: board.id, title: card.title } }, ctx, tx);
      return updated;
    });
  }

  async restore(ctx: ReqCtx, cardId: string) {
    const { card, board } = await this.access.card(ctx.userId, cardId, 'edit');
    if (!card.archivedAt) return card;
    return this.prisma.$transaction(async (tx) => {
      await lockBoard(tx, board.id);
      const position = await tx.card.count({ where: { columnId: card.columnId, archivedAt: null } });
      const updated = await tx.card.update({ where: { id: cardId }, data: { archivedAt: null, position } });
      await this.audit.log({ workspaceId: board.workspaceId, action: 'card.restored', entityType: 'card', entityId: cardId, metadata: { boardId: board.id, title: card.title } }, ctx, tx);
      return updated;
    });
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
  }

  async addComment(ctx: ReqCtx, cardId: string, dto: CommentDto) {
    const { card, board } = await this.access.card(ctx.userId, cardId, 'comment');
    return this.prisma.$transaction(async (tx) => {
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
  }

  private async commentAccess(userId: string, commentId: string) {
    const comment = await this.prisma.comment.findUnique({ where: { id: commentId } });
    if (!comment) throw Errors.notFound('COMMENT_NOT_FOUND');
    const acc = await this.access.card(userId, comment.cardId, 'view');
    return { comment, ...acc };
  }

  async editComment(ctx: ReqCtx, commentId: string, dto: CommentDto) {
    const { comment, board } = await this.commentAccess(ctx.userId, commentId);
    if (comment.authorId !== ctx.userId) throw Errors.forbidden('NOT_COMMENT_AUTHOR');
    return this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      const updated = await tx.comment.update({ where: { id: commentId }, data: { body: dto.body }, include: { author: { select: { id: true, name: true } } } });
      await this.audit.log(
        { workspaceId: board.workspaceId, action: 'comment.updated', entityType: 'comment', entityId: commentId, metadata: { boardId: board.id, cardId: comment.cardId } },
        ctx,
        tx,
      );
      return updated;
    });
  }

  async removeComment(ctx: ReqCtx, commentId: string) {
    const { comment, board, membership } = await this.commentAccess(ctx.userId, commentId);
    if (comment.authorId !== ctx.userId && !atLeast(membership.role, 'ADMIN')) throw Errors.forbidden();
    await this.prisma.$transaction(async (tx) => {
      await tx.comment.delete({ where: { id: commentId } });
      await this.audit.log(
        { workspaceId: board.workspaceId, action: 'comment.deleted', entityType: 'comment', entityId: commentId, metadata: { boardId: board.id, cardId: comment.cardId, authorId: comment.authorId } },
        ctx,
        tx,
      );
    });
  }
}
