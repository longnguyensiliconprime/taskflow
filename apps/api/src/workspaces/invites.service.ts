import { Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { AccessService } from '../access/access.service';
import { AuditService } from '../audit/audit.service';
import { EventsService } from '../events/events.module';
import { sha256 } from '../auth/auth.service';
import type { ReqCtx } from '../common/context';
import { Errors } from '../common/errors';
import { assignableRoles } from '../common/roles';
import { PrismaService } from '../prisma/prisma.service';
import type { CreateInviteDto } from './workspaces.dto';

type InviteRow = { expiresAt: Date; revokedAt: Date | null; maxUses: number | null; useCount: number };

function inviteStatus(i: InviteRow): 'active' | 'expired' | 'revoked' | 'used_up' {
  if (i.revokedAt) return 'revoked';
  if (i.expiresAt <= new Date()) return 'expired';
  if (i.maxUses !== null && i.useCount >= i.maxUses) return 'used_up';
  return 'active';
}

@Injectable()
export class InvitesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
  ) {}

  /** The raw token is returned once; only its hash is stored. */
  async create(ctx: ReqCtx, wsId: string, dto: CreateInviteDto) {
    const actor = await this.access.requireRole(ctx.userId, wsId, 'ADMIN');
    if (!assignableRoles(actor.role).includes(dto.role)) throw Errors.forbidden();
    const token = randomBytes(24).toString('base64url');
    const expiresAt = new Date(Date.now() + (dto.expiresInDays ?? 7) * 24 * 3600 * 1000);
    return this.prisma.$transaction(async (tx) => {
      const invite = await tx.invite.create({
        data: { workspaceId: wsId, tokenHash: sha256(token), role: dto.role, createdById: ctx.userId, expiresAt, maxUses: dto.maxUses ?? null },
      });
      await this.audit.log(
        { workspaceId: wsId, action: 'invite.created', entityType: 'invite', entityId: invite.id, metadata: { role: invite.role, expiresAt, maxUses: invite.maxUses } },
        ctx,
        tx,
      );
      return { token, invite: { id: invite.id, role: invite.role, expiresAt, maxUses: invite.maxUses, useCount: 0, status: 'active' as const } };
    });
  }

  async list(userId: string, wsId: string) {
    await this.access.requireRole(userId, wsId, 'ADMIN');
    const rows = await this.prisma.invite.findMany({
      where: { workspaceId: wsId, revokedAt: null, expiresAt: { gt: new Date() } },
      include: { createdBy: { select: { id: true, name: true } } },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((i) => ({
      id: i.id,
      role: i.role,
      expiresAt: i.expiresAt,
      maxUses: i.maxUses,
      useCount: i.useCount,
      createdAt: i.createdAt,
      createdBy: i.createdBy,
      status: inviteStatus(i),
    }));
  }

  async revoke(ctx: ReqCtx, wsId: string, inviteId: string) {
    await this.access.requireRole(ctx.userId, wsId, 'ADMIN');
    const invite = await this.prisma.invite.findFirst({ where: { id: inviteId, workspaceId: wsId } });
    if (!invite) throw Errors.notFound('INVITE_NOT_FOUND');
    if (invite.revokedAt) return;
    await this.prisma.$transaction(async (tx) => {
      await tx.invite.update({ where: { id: inviteId }, data: { revokedAt: new Date() } });
      await this.audit.log({ workspaceId: wsId, action: 'invite.revoked', entityType: 'invite', entityId: inviteId, metadata: { role: invite.role } }, ctx, tx);
    });
  }

  private async findByToken(token: string) {
    const invite = await this.prisma.invite.findUnique({ where: { tokenHash: sha256(token) }, include: { workspace: { select: { id: true, name: true } } } });
    if (!invite) throw Errors.notFound('INVITE_INVALID');
    return invite;
  }

  async preview(userId: string, token: string) {
    const invite = await this.findByToken(token);
    const member = await this.prisma.membership.findUnique({ where: { workspaceId_userId: { workspaceId: invite.workspaceId, userId } } });
    return { workspace: invite.workspace, role: invite.role, expiresAt: invite.expiresAt, status: inviteStatus(invite), alreadyMember: !!member };
  }

  async accept(ctx: ReqCtx, token: string) {
    const invite = await this.findByToken(token);
    const existing = await this.prisma.membership.findUnique({
      where: { workspaceId_userId: { workspaceId: invite.workspaceId, userId: ctx.userId } },
    });
    if (existing) return { workspaceId: invite.workspaceId, role: existing.role, alreadyMember: true };
    const status = inviteStatus(invite);
    if (status !== 'active') throw Errors.conflict(`INVITE_${status.toUpperCase()}`);
    const result = await this.prisma.$transaction(async (tx) => {
      // Compare-and-set on useCount so concurrent accepts cannot exceed maxUses.
      const claimed = await tx.invite.updateMany({
        where: { id: invite.id, useCount: invite.useCount, revokedAt: null },
        data: { useCount: { increment: 1 } },
      });
      if (claimed.count === 0) throw Errors.conflict('INVITE_CONFLICT');
      await tx.membership.create({ data: { workspaceId: invite.workspaceId, userId: ctx.userId, role: invite.role } });
      await this.audit.log(
        { workspaceId: invite.workspaceId, action: 'invite.accepted', entityType: 'member', entityId: ctx.userId, metadata: { inviteId: invite.id, role: invite.role } },
        ctx,
        tx,
      );
      return { workspaceId: invite.workspaceId, role: invite.role, alreadyMember: false };
    });
    const user = await this.prisma.user.findUnique({ where: { id: ctx.userId }, select: { id: true, name: true, email: true } });
    await this.events.publish({ type: 'member.joined', workspaceId: invite.workspaceId, actorId: ctx.userId, data: { member: { ...user, role: invite.role } } });
    return result;
  }
}
