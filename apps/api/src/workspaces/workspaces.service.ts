import { Injectable } from '@nestjs/common';
import type { Prisma, Role } from '@prisma/client';
import { AccessService } from '../access/access.service';
import { StorageService } from '../attachments/storage.service';
import { AuditService, diffFields } from '../audit/audit.service';
import { EventsService } from '../events/events.module';
import type { ReqCtx } from '../common/context';
import { Errors } from '../common/errors';
import { assignableRoles, canManageMember, ROLE_RANK } from '../common/roles';
import { PrismaService } from '../prisma/prisma.service';
import type { ChangeRoleDto, CreateWorkspaceDto, UpdateWorkspaceDto } from './workspaces.dto';

@Injectable()
export class WorkspacesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
    private readonly storage: StorageService,
  ) {}

  private async memberInfo(userId: string) {
    return this.prisma.user.findUnique({ where: { id: userId }, select: { id: true, name: true, email: true } });
  }

  async listMine(userId: string) {
    const rows = await this.prisma.membership.findMany({
      where: { userId },
      include: { workspace: { include: { _count: { select: { memberships: true, boards: true } } } } },
      orderBy: { workspace: { name: 'asc' } },
    });
    return rows.map((m) => ({
      id: m.workspace.id,
      name: m.workspace.name,
      role: m.role,
      memberCount: m.workspace._count.memberships,
      boardCount: m.workspace._count.boards,
      createdAt: m.workspace.createdAt,
    }));
  }

  create(ctx: ReqCtx, dto: CreateWorkspaceDto) {
    return this.prisma.$transaction(async (tx) => {
      const ws = await tx.workspace.create({
        data: { name: dto.name, memberships: { create: { userId: ctx.userId, role: 'OWNER' } } },
      });
      await this.audit.log(
        { workspaceId: ws.id, action: 'workspace.created', entityType: 'workspace', entityId: ws.id, metadata: { name: ws.name } },
        ctx,
        tx,
      );
      return { ...ws, role: 'OWNER' as Role };
    });
  }

  async get(userId: string, wsId: string) {
    const m = await this.access.membership(userId, wsId);
    const ws = await this.prisma.workspace.findUniqueOrThrow({ where: { id: wsId } });
    return { ...ws, role: m.role };
  }

  async update(ctx: ReqCtx, wsId: string, dto: UpdateWorkspaceDto) {
    await this.access.requireRole(ctx.userId, wsId, 'ADMIN');
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.workspace.findUniqueOrThrow({ where: { id: wsId } });
      const ws = await tx.workspace.update({ where: { id: wsId }, data: { name: dto.name } });
      const changes = diffFields(before, dto);
      if (Object.keys(changes).length) {
        await this.audit.log({ workspaceId: wsId, action: 'workspace.updated', entityType: 'workspace', entityId: wsId, metadata: { changes } }, ctx, tx);
      }
      return ws;
    });
  }

  async remove(ctx: ReqCtx, wsId: string, confirmName: string) {
    await this.access.requireRole(ctx.userId, wsId, 'OWNER');
    const ws = await this.prisma.workspace.findUniqueOrThrow({ where: { id: wsId }, include: { _count: { select: { memberships: true, boards: true } } } });
    if (confirmName !== ws.name) throw Errors.badRequest('CONFIRM_NAME_MISMATCH');
    const boardIds = (await this.prisma.board.findMany({ where: { workspaceId: wsId }, select: { id: true } })).map((b) => b.id);
    await this.prisma.$transaction(async (tx) => {
      // The audit log has no FK to workspace, so this entry survives the cascade delete.
      await this.audit.log(
        {
          workspaceId: wsId,
          action: 'workspace.deleted',
          entityType: 'workspace',
          entityId: wsId,
          metadata: { name: ws.name, memberCount: ws._count.memberships, boardCount: ws._count.boards },
        },
        ctx,
        tx,
      );
      await tx.workspace.delete({ where: { id: wsId } });
    });
    await this.storage.removePrefix(wsId);
    await this.events.publish({ type: 'workspace.deleted', workspaceId: wsId, actorId: ctx.userId, data: { boardIds } });
  }

  async members(userId: string, wsId: string) {
    await this.access.membership(userId, wsId);
    const rows = await this.prisma.membership.findMany({
      where: { workspaceId: wsId },
      include: { user: { select: { id: true, name: true, email: true } } },
    });
    return rows
      .map((m) => ({ userId: m.userId, name: m.user.name, email: m.user.email, role: m.role, joinedAt: m.createdAt }))
      .sort((a, b) => ROLE_RANK[b.role] - ROLE_RANK[a.role] || a.name.localeCompare(b.name));
  }

  async changeRole(ctx: ReqCtx, wsId: string, targetUserId: string, dto: ChangeRoleDto) {
    const actor = await this.access.requireRole(ctx.userId, wsId, 'ADMIN');
    if (targetUserId === ctx.userId) throw Errors.forbidden('CANNOT_CHANGE_OWN_ROLE');
    const target = await this.prisma.membership.findUnique({ where: { workspaceId_userId: { workspaceId: wsId, userId: targetUserId } } });
    if (!target) throw Errors.notFound('MEMBER_NOT_FOUND');
    if (!canManageMember(actor.role, target.role) || !assignableRoles(actor.role).includes(dto.role)) throw Errors.forbidden();
    if (target.role === dto.role) return { userId: targetUserId, role: target.role };
    await this.prisma.$transaction(async (tx) => {
      await tx.membership.update({ where: { id: target.id }, data: { role: dto.role } });
      await this.audit.log(
        { workspaceId: wsId, action: 'member.role_changed', entityType: 'member', entityId: targetUserId, metadata: { from: target.role, to: dto.role } },
        ctx,
        tx,
      );
    });
    await this.events.publish({
      type: 'member.role_changed',
      workspaceId: wsId,
      actorId: ctx.userId,
      data: { member: { ...(await this.memberInfo(targetUserId)), role: dto.role }, from: target.role, to: dto.role },
    });
    return { userId: targetUserId, role: dto.role };
  }

  async removeMember(ctx: ReqCtx, wsId: string, targetUserId: string) {
    if (targetUserId === ctx.userId) return this.leave(ctx, wsId);
    const actor = await this.access.requireRole(ctx.userId, wsId, 'ADMIN');
    const target = await this.prisma.membership.findUnique({ where: { workspaceId_userId: { workspaceId: wsId, userId: targetUserId } } });
    if (!target) throw Errors.notFound('MEMBER_NOT_FOUND');
    if (!canManageMember(actor.role, target.role)) throw Errors.forbidden();
    const info = await this.memberInfo(targetUserId);
    await this.prisma.$transaction(async (tx) => {
      await this.detachMember(tx, wsId, targetUserId);
      await this.audit.log(
        { workspaceId: wsId, action: 'member.removed', entityType: 'member', entityId: targetUserId, metadata: { role: target.role } },
        ctx,
        tx,
      );
    });
    await this.events.publish({ type: 'member.removed', workspaceId: wsId, actorId: ctx.userId, data: { member: { ...info, role: target.role } } });
  }

  async leave(ctx: ReqCtx, wsId: string) {
    const m = await this.access.membership(ctx.userId, wsId);
    if (m.role === 'OWNER') throw Errors.conflict('OWNER_CANNOT_LEAVE');
    const info = await this.memberInfo(ctx.userId);
    await this.prisma.$transaction(async (tx) => {
      await this.detachMember(tx, wsId, ctx.userId);
      await this.audit.log({ workspaceId: wsId, action: 'member.left', entityType: 'member', entityId: ctx.userId, metadata: { role: m.role } }, ctx, tx);
    });
    await this.events.publish({ type: 'member.left', workspaceId: wsId, actorId: ctx.userId, data: { member: { ...info, role: m.role } } });
  }

  private async detachMember(tx: Prisma.TransactionClient, wsId: string, userId: string) {
    await tx.card.updateMany({ where: { assigneeId: userId, board: { workspaceId: wsId } }, data: { assigneeId: null } });
    await tx.membership.delete({ where: { workspaceId_userId: { workspaceId: wsId, userId } } });
  }

  async transferOwnership(ctx: ReqCtx, wsId: string, toUserId: string) {
    await this.access.requireRole(ctx.userId, wsId, 'OWNER');
    if (toUserId === ctx.userId) throw Errors.badRequest('ALREADY_OWNER');
    const target = await this.prisma.membership.findUnique({ where: { workspaceId_userId: { workspaceId: wsId, userId: toUserId } } });
    if (!target) throw Errors.notFound('MEMBER_NOT_FOUND');
    return this.prisma.$transaction(async (tx) => {
      // Demote first: the partial unique index allows only one OWNER row at any moment.
      await tx.membership.update({ where: { workspaceId_userId: { workspaceId: wsId, userId: ctx.userId } }, data: { role: 'ADMIN' } });
      await tx.membership.update({ where: { id: target.id }, data: { role: 'OWNER' } });
      await this.audit.log(
        {
          workspaceId: wsId,
          action: 'ownership.transferred',
          entityType: 'workspace',
          entityId: wsId,
          metadata: { fromUserId: ctx.userId, toUserId, previousRoleOfNewOwner: target.role },
        },
        ctx,
        tx,
      );
      return { ownerId: toUserId };
    });
  }
}
