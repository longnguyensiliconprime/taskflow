import { Injectable } from '@nestjs/common';
import type { Board, Membership, Role } from '@prisma/client';
import { Errors } from '../common/errors';
import { atLeast } from '../common/roles';
import type { Db } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';

export interface BoardPermissions {
  canView: boolean;
  canEdit: boolean;
  canManage: boolean;
  canComment: boolean;
}
export type BoardNeed = 'view' | 'comment' | 'edit' | 'manage';

/**
 * Central authorization rules. Non-members get 404 rather than 403 so that
 * workspace and board ids do not leak.
 */
@Injectable()
export class AccessService {
  constructor(private readonly prisma: PrismaService) {}

  async membership(userId: string, workspaceId: string, db: Db = this.prisma): Promise<Membership> {
    const m = await db.membership.findUnique({ where: { workspaceId_userId: { workspaceId, userId } } });
    if (!m) throw Errors.notFound('WORKSPACE_NOT_FOUND');
    return m;
  }

  async requireRole(userId: string, workspaceId: string, min: Role, db: Db = this.prisma) {
    const m = await this.membership(userId, workspaceId, db);
    if (!atLeast(m.role, min)) throw Errors.forbidden();
    return m;
  }

  boardPermissions(board: Pick<Board, 'visibility' | 'createdById'>, m: Pick<Membership, 'role' | 'userId'>): BoardPermissions {
    const isAdmin = atLeast(m.role, 'ADMIN');
    const isCreator = board.createdById === m.userId;
    const canView = board.visibility === 'WORKSPACE' || isAdmin || isCreator;
    return {
      canView,
      canComment: canView,
      canEdit: canView && atLeast(m.role, 'MEMBER'),
      canManage: isAdmin || (isCreator && atLeast(m.role, 'MEMBER')),
    };
  }

  async board(userId: string, boardId: string, need: BoardNeed, notFoundCode = 'BOARD_NOT_FOUND') {
    const board = await this.prisma.board.findUnique({ where: { id: boardId } });
    if (!board) throw Errors.notFound(notFoundCode);
    const membership = await this.prisma.membership.findUnique({
      where: { workspaceId_userId: { workspaceId: board.workspaceId, userId } },
    });
    if (!membership) throw Errors.notFound(notFoundCode);
    const perms = this.boardPermissions(board, membership);
    if (!perms.canView) throw Errors.notFound(notFoundCode);
    const allowed = { view: true, comment: perms.canComment, edit: perms.canEdit, manage: perms.canManage }[need];
    if (!allowed) throw Errors.forbidden();
    return { board, membership, perms };
  }

  async column(userId: string, columnId: string, need: BoardNeed) {
    const column = await this.prisma.column.findUnique({ where: { id: columnId } });
    if (!column) throw Errors.notFound('COLUMN_NOT_FOUND');
    return { column, ...(await this.board(userId, column.boardId, need, 'COLUMN_NOT_FOUND')) };
  }

  async card(userId: string, cardId: string, need: BoardNeed, notFoundCode = 'CARD_NOT_FOUND') {
    const card = await this.prisma.card.findUnique({ where: { id: cardId } });
    if (!card) throw Errors.notFound(notFoundCode);
    return { card, ...(await this.board(userId, card.boardId, need, notFoundCode)) };
  }
}
