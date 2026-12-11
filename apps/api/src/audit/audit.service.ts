import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import type { AuditQueryDto } from './audit.dto';

export type Db = Prisma.TransactionClient | PrismaService;

export interface AuditActor {
  userId?: string | null;
  /** Set when the request was authenticated with an API token rather than a session. */
  tokenId?: string;
  ip?: string;
  userAgent?: string;
}

export interface AuditEntry {
  workspaceId?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  metadata?: Record<string, unknown>;
}

export const SECURITY_ACTIONS = [
  'auth.register',
  'auth.login',
  'auth.login_failed',
  'auth.logout',
  'auth.password_changed',
  'auth.password_change_failed',
  'auth.refresh_token_reuse',
  'session.revoked',
  'session.revoked_others',
  'auth.login_blocked',
  'auth.account_locked',
  'auth.email_verified',
  'auth.password_reset_requested',
  'auth.password_reset',
  'token.created',
  'token.revoked',
];

const MAX_STRING = 500;

function clip(v: unknown): unknown {
  if (typeof v === 'string') return v.length > MAX_STRING ? `${v.slice(0, MAX_STRING)}…` : v;
  if (v instanceof Date) return v.toISOString();
  if (Array.isArray(v)) return v.map(clip);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clip(x)]));
  return v;
}

const norm = (v: unknown) => JSON.stringify(v instanceof Date ? v.toISOString() : (v ?? null));

/** Field-level changes between a record and a patch; `redact` fields only record that they changed. */
export function diffFields<T extends object>(before: T, patch: Partial<T>, redact: (keyof T)[] = []) {
  const changes: Record<string, unknown> = {};
  for (const key of Object.keys(patch) as (keyof T)[]) {
    const next = patch[key];
    if (next === undefined) continue;
    const prev = before[key];
    if (norm(prev) === norm(next)) continue;
    changes[key as string] = redact.includes(key) ? { changed: true } : { from: prev ?? null, to: next ?? null };
  }
  return changes;
}

@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  /** Pass the transaction client so the entry commits or rolls back with the change it records. */
  async log(entry: AuditEntry, actor: AuditActor, db: Db = this.prisma) {
    const metadata = actor.tokenId ? { ...entry.metadata, viaApiToken: actor.tokenId } : entry.metadata;
    await db.auditLog.create({
      data: {
        workspaceId: entry.workspaceId ?? null,
        actorId: actor.userId ?? null,
        action: entry.action,
        entityType: entry.entityType,
        entityId: entry.entityId ?? null,
        metadata: metadata ? (clip(metadata) as Prisma.InputJsonValue) : undefined,
        ip: actor.ip,
        userAgent: actor.userAgent,
      },
    });
  }

  async list(workspaceId: string, q: AuditQueryDto) {
    const limit = q.limit ?? 50;
    const createdAt: Prisma.DateTimeFilter = {};
    if (q.from) createdAt.gte = new Date(q.from);
    if (q.to) createdAt.lte = new Date(q.to);
    const where: Prisma.AuditLogWhereInput = {
      workspaceId,
      ...(q.category ? { action: { startsWith: `${q.category}.` } } : {}),
      ...(q.action ? { action: q.action } : {}),
      ...(q.actorId ? { actorId: q.actorId } : {}),
      ...(q.entityId ? { entityId: q.entityId } : {}),
      ...(q.from || q.to ? { createdAt } : {}),
    };
    const rows = await this.prisma.auditLog.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      include: { actor: { select: { id: true, name: true, email: true } } },
    });
    const hasMore = rows.length > limit;
    const items = hasMore ? rows.slice(0, limit) : rows;
    return { items, nextCursor: hasMore ? items[items.length - 1].id : null };
  }

  securityEvents(userId: string) {
    return this.prisma.auditLog.findMany({
      where: { actorId: userId, action: { in: SECURITY_ACTIONS } },
      orderBy: { createdAt: 'desc' },
      take: 30,
      select: { id: true, action: true, ip: true, userAgent: true, createdAt: true, metadata: true },
    });
  }
}
