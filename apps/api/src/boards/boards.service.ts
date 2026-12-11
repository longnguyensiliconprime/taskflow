import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { AccessService } from '../access/access.service';
import { StorageService } from '../attachments/storage.service';
import { AuditService, diffFields } from '../audit/audit.service';
import { EventsService } from '../events/events.module';
import type { ReqCtx } from '../common/context';
import { Errors } from '../common/errors';
import { atLeast } from '../common/roles';
import { PrismaService } from '../prisma/prisma.service';
import type { ColumnNameDto, CreateBoardDto, MoveColumnDto, UpdateBoardDto } from './boards.dto';
import { clamp, lockBoard, renumberColumns } from './positions';

export const cardSummarySelect = {
  id: true,
  columnId: true,
  title: true,
  priority: true,
  dueDate: true,
  position: true,
  archivedAt: true,
  createdById: true,
  createdAt: true,
  updatedAt: true,
  description: true,
  assignee: { select: { id: true, name: true } },
  version: true,
  _count: { select: { comments: true, attachments: true } },
} satisfies Prisma.CardSelect;

@Injectable()
export class BoardsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
    private readonly storage: StorageService,
  ) {}

  private publish(type: string, board: { id: string; workspaceId: string; name: string }, ctx: ReqCtx, data: Record<string, unknown> = {}) {
    return this.events.publish({ type, workspaceId: board.workspaceId, boardId: board.id, actorId: ctx.userId, data: { board: { id: board.id, name: board.name }, ...data } });
  }

  async list(userId: string, wsId: string) {
    const m = await this.access.membership(userId, wsId);
    const boards = await this.prisma.board.findMany({
      where: {
        workspaceId: wsId,
        ...(atLeast(m.role, 'ADMIN') ? {} : { OR: [{ visibility: 'WORKSPACE' }, { createdById: userId }] }),
      },
      orderBy: { createdAt: 'asc' },
      include: {
        createdBy: { select: { id: true, name: true } },
        _count: { select: { cards: { where: { archivedAt: null } } } },
      },
    });
    return boards.map(({ _count, ...b }) => ({ ...b, cardCount: _count.cards, permissions: this.access.boardPermissions(b, m) }));
  }

  async create(ctx: ReqCtx, wsId: string, dto: CreateBoardDto) {
    await this.access.requireRole(ctx.userId, wsId, 'MEMBER');
    return this.prisma.$transaction(async (tx) => {
      const board = await tx.board.create({
        data: {
          workspaceId: wsId,
          name: dto.name,
          description: dto.description,
          visibility: dto.visibility ?? 'WORKSPACE',
          createdById: ctx.userId,
          columns: { create: (dto.columns ?? []).map((name, position) => ({ name: name.trim(), position })) },
        },
      });
      await this.audit.log(
        { workspaceId: wsId, action: 'board.created', entityType: 'board', entityId: board.id, metadata: { name: board.name, visibility: board.visibility } },
        ctx,
        tx,
      );
      return board;
    });
  }

  async get(userId: string, boardId: string) {
    const { board, membership, perms } = await this.access.board(userId, boardId, 'view');
    const [columns, members] = await Promise.all([
      this.prisma.column.findMany({
        where: { boardId },
        orderBy: { position: 'asc' },
        include: { cards: { where: { archivedAt: null }, orderBy: [{ position: 'asc' }, { createdAt: 'asc' }], select: cardSummarySelect } },
      }),
      this.prisma.membership.findMany({
        where: { workspaceId: board.workspaceId, role: { not: 'VIEWER' } },
        include: { user: { select: { id: true, name: true } } },
      }),
    ]);
    const assignees = members
      .filter((mm) => this.access.boardPermissions(board, mm).canView)
      .map((mm) => mm.user)
      .sort((a, b) => a.name.localeCompare(b.name));
    return {
      board,
      myRole: membership.role,
      permissions: perms,
      assignees,
      columns: columns.map((c) => ({
        ...c,
        cards: c.cards.map(({ description, _count, ...card }) => ({
          ...card,
          hasDescription: !!description,
          commentCount: _count.comments,
          attachmentCount: _count.attachments,
        })),
      })),
    };
  }

  async update(ctx: ReqCtx, boardId: string, dto: UpdateBoardDto) {
    const { board } = await this.access.board(ctx.userId, boardId, 'manage');
    const changes = diffFields(board, dto, ['description']);
    if (!Object.keys(changes).length) return board;
    const updated = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.board.update({ where: { id: boardId }, data: dto });
      await this.audit.log(
        { workspaceId: board.workspaceId, action: 'board.updated', entityType: 'board', entityId: boardId, metadata: { name: updated.name, changes } },
        ctx,
        tx,
      );
      return updated;
    });
    await this.publish('board.updated', updated, ctx, { fields: Object.keys(changes), visibility: updated.visibility });
    return updated;
  }

  async remove(ctx: ReqCtx, boardId: string) {
    const { board } = await this.access.board(ctx.userId, boardId, 'manage');
    const cardCount = await this.prisma.card.count({ where: { boardId } });
    await this.prisma.$transaction(async (tx) => {
      await this.audit.log(
        { workspaceId: board.workspaceId, action: 'board.deleted', entityType: 'board', entityId: boardId, metadata: { name: board.name, cardCount } },
        ctx,
        tx,
      );
      await tx.board.delete({ where: { id: boardId } });
    });
    await this.storage.removePrefix(board.workspaceId, boardId);
    await this.publish('board.deleted', board, ctx);
  }

  async createColumn(ctx: ReqCtx, boardId: string, dto: ColumnNameDto) {
    const { board } = await this.access.board(ctx.userId, boardId, 'edit');
    const column = await this.prisma.$transaction(async (tx) => {
      await lockBoard(tx, boardId);
      const count = await tx.column.count({ where: { boardId } });
      const column = await tx.column.create({ data: { boardId, name: dto.name, position: count } });
      await this.audit.log(
        { workspaceId: board.workspaceId, action: 'column.created', entityType: 'column', entityId: column.id, metadata: { boardId, name: column.name } },
        ctx,
        tx,
      );
      return column;
    });
    await this.publish('column.created', board, ctx, { column: { id: column.id, name: column.name, position: column.position } });
    return { ...column, cards: [] };
  }

  async renameColumn(ctx: ReqCtx, columnId: string, dto: ColumnNameDto) {
    const { column, board } = await this.access.column(ctx.userId, columnId, 'edit');
    if (column.name === dto.name) return column;
    const updated = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.column.update({ where: { id: columnId }, data: { name: dto.name } });
      await this.audit.log(
        { workspaceId: board.workspaceId, action: 'column.updated', entityType: 'column', entityId: columnId, metadata: { boardId: board.id, changes: { name: { from: column.name, to: dto.name } } } },
        ctx,
        tx,
      );
      return updated;
    });
    await this.publish('column.updated', board, ctx, { column: { id: columnId, name: updated.name } });
    return updated;
  }

  async moveColumn(ctx: ReqCtx, columnId: string, dto: MoveColumnDto) {
    const { column, board } = await this.access.column(ctx.userId, columnId, 'edit');
    const result = await this.prisma.$transaction(async (tx) => {
      await lockBoard(tx, board.id);
      const cols = await tx.column.findMany({ where: { boardId: board.id }, orderBy: { position: 'asc' }, select: { id: true, position: true } });
      const from = cols.findIndex((c) => c.id === columnId);
      const rest = cols.filter((c) => c.id !== columnId);
      const to = clamp(dto.index, 0, rest.length);
      if (from === to) return { id: columnId, position: to };
      rest.splice(to, 0, cols[from]);
      await renumberColumns(tx, rest);
      await this.audit.log(
        { workspaceId: board.workspaceId, action: 'column.moved', entityType: 'column', entityId: columnId, metadata: { boardId: board.id, name: column.name, from, to } },
        ctx,
        tx,
      );
      return { id: columnId, position: to, moved: true };
    });
    if ('moved' in result) await this.publish('column.moved', board, ctx, { column: { id: columnId, name: column.name, position: result.position } });
    return { id: result.id, position: result.position };
  }

  /** Allowed only when the column has no active cards; its archived cards are deleted with it. */
  async removeColumn(ctx: ReqCtx, columnId: string) {
    const { column, board } = await this.access.column(ctx.userId, columnId, 'edit');
    const removedCards = await this.prisma.$transaction(async (tx) => {
      await lockBoard(tx, board.id);
      const active = await tx.card.count({ where: { columnId, archivedAt: null } });
      if (active > 0) throw Errors.conflict('COLUMN_NOT_EMPTY');
      const archivedCards = await tx.card.findMany({ where: { columnId }, select: { id: true } });
      const archived = archivedCards.length;
      await tx.column.delete({ where: { id: columnId } });
      const cols = await tx.column.findMany({ where: { boardId: board.id }, orderBy: { position: 'asc' }, select: { id: true, position: true } });
      await renumberColumns(tx, cols);
      await this.audit.log(
        { workspaceId: board.workspaceId, action: 'column.deleted', entityType: 'column', entityId: columnId, metadata: { boardId: board.id, name: column.name, archivedCardsDeleted: archived } },
        ctx,
        tx,
      );
      return archivedCards;
    });
    await Promise.all(removedCards.map((c) => this.storage.removePrefix(board.workspaceId, board.id, c.id)));
    await this.publish('column.deleted', board, ctx, { column: { id: columnId, name: column.name } });
  }

  async archivedCards(userId: string, boardId: string) {
    await this.access.board(userId, boardId, 'view');
    return this.prisma.card.findMany({
      where: { boardId, archivedAt: { not: null } },
      orderBy: { archivedAt: 'desc' },
      select: { id: true, title: true, archivedAt: true, columnId: true, column: { select: { name: true } } },
    });
  }
}
