import { Global, Injectable, Module } from '@nestjs/common';
import type { TokenScope } from '@prisma/client';
import { createHash, randomBytes } from 'node:crypto';
import { AuditService } from '../audit/audit.service';
import type { ReqCtx } from '../common/context';
import { Errors } from '../common/errors';
import { PrismaService } from '../prisma/prisma.service';

export const API_TOKEN_PREFIX = 'tfp_';
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const LAST_USED_RESOLUTION_MS = 60_000;

export interface CreateTokenInput {
  name: string;
  scope: TokenScope;
  expiresInDays: number;
}

const view = (t: { id: string; name: string; prefix: string; scope: TokenScope; expiresAt: Date; lastUsedAt: Date | null; createdAt: Date; revokedAt: Date | null }) => ({
  id: t.id,
  name: t.name,
  prefix: t.prefix,
  scope: t.scope,
  expiresAt: t.expiresAt,
  lastUsedAt: t.lastUsedAt,
  createdAt: t.createdAt,
  revokedAt: t.revokedAt,
});

@Injectable()
export class TokensService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Resolves a presented API token; every failure looks the same to the caller. */
  async authenticate(raw: string) {
    const t = await this.prisma.apiToken.findUnique({
      where: { tokenHash: sha256(raw) },
      include: { user: { select: { emailVerifiedAt: true } } },
    });
    if (!t || t.revokedAt || t.expiresAt <= new Date()) throw Errors.unauthorized('INVALID_API_TOKEN');
    if (!t.lastUsedAt || Date.now() - t.lastUsedAt.getTime() > LAST_USED_RESOLUTION_MS) {
      await this.prisma.apiToken.update({ where: { id: t.id }, data: { lastUsedAt: new Date() } });
    }
    return { id: t.id, userId: t.userId, scope: t.scope, emailVerified: !!t.user.emailVerifiedAt };
  }

  async list(userId: string) {
    const rows = await this.prisma.apiToken.findMany({ where: { userId, revokedAt: null }, orderBy: { createdAt: 'desc' } });
    return rows.map(view);
  }

  /** Whether the user may hold write tokens: they must be Member or above somewhere. */
  async canWrite(userId: string) {
    return (await this.prisma.membership.count({ where: { userId, role: { in: ['OWNER', 'ADMIN', 'MEMBER'] } } })) > 0;
  }

  async create(ctx: ReqCtx, dto: CreateTokenInput) {
    if (dto.scope === 'WRITE' && !(await this.canWrite(ctx.userId))) throw Errors.forbidden('WRITE_SCOPE_NOT_ALLOWED');
    const secret = API_TOKEN_PREFIX + randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + dto.expiresInDays * 24 * 3600 * 1000);
    const created = await this.prisma.$transaction(async (tx) => {
      const t = await tx.apiToken.create({
        data: { userId: ctx.userId, name: dto.name, prefix: secret.slice(0, 12), tokenHash: sha256(secret), scope: dto.scope, expiresAt },
      });
      await this.audit.log({ action: 'token.created', entityType: 'api_token', entityId: t.id, metadata: { name: t.name, scope: t.scope, expiresAt } }, ctx, tx);
      return t;
    });
    return { ...view(created), token: secret };
  }

  async revoke(ctx: ReqCtx, id: string) {
    const t = await this.prisma.apiToken.findFirst({ where: { id, userId: ctx.userId } });
    if (!t) throw Errors.notFound('TOKEN_NOT_FOUND');
    if (t.revokedAt) return;
    await this.prisma.$transaction(async (tx) => {
      await tx.apiToken.update({ where: { id }, data: { revokedAt: new Date() } });
      await this.audit.log({ action: 'token.revoked', entityType: 'api_token', entityId: id, metadata: { name: t.name } }, ctx, tx);
    });
  }
}

@Global()
@Module({ providers: [TokensService], exports: [TokensService] })
export class TokensServiceModule {}
