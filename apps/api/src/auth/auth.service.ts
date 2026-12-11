import { Injectable, OnModuleInit } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Prisma, type User } from '@prisma/client';
import * as argon2 from 'argon2';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { AuditService } from '../audit/audit.service';
import type { ClientInfo, ReqCtx } from '../common/context';
import { Errors } from '../common/errors';
import { PrismaService } from '../prisma/prisma.service';
import type { ChangePasswordDto, LoginDto, RegisterDto, UpdateProfileDto } from './auth.dto';

const REFRESH_TTL_MS = 30 * 24 * 3600 * 1000;
/** Window in which the token just rotated out is still accepted (parallel tabs refreshing at once). */
const ROTATION_GRACE_MS = 60 * 1000;

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const safeEqual = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const newSecret = () => randomBytes(32).toString('base64url');

export const publicUser = (u: User) => ({ id: u.id, email: u.email, name: u.name, locale: u.locale, createdAt: u.createdAt });
export type PublicUser = ReturnType<typeof publicUser>;

export interface AuthResult {
  user: PublicUser;
  accessToken: string;
  /** `<sessionId>.<secret>`; only a SHA-256 of the secret is stored. */
  refreshToken: string;
  refreshExpiresAt: Date;
}

@Injectable()
export class AuthService implements OnModuleInit {
  private dummyHash = '';

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly audit: AuditService,
  ) {}

  async onModuleInit() {
    // Verifying against a throwaway hash for unknown emails keeps login timing uniform.
    this.dummyHash = await argon2.hash(newSecret());
  }

  async register(dto: RegisterDto, client: ClientInfo): Promise<AuthResult> {
    const email = dto.email.toLowerCase();
    if (await this.prisma.user.findUnique({ where: { email } })) throw Errors.conflict('EMAIL_TAKEN');
    const passwordHash = await argon2.hash(dto.password, { type: argon2.argon2id });
    let user: User;
    try {
      user = await this.prisma.user.create({ data: { email, name: dto.name, passwordHash, locale: dto.locale ?? 'vi' } });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw Errors.conflict('EMAIL_TAKEN');
      throw e;
    }
    await this.audit.log({ action: 'auth.register', entityType: 'user', entityId: user.id }, { ...client, userId: user.id });
    return this.startSession(user, client);
  }

  async login(dto: LoginDto, client: ClientInfo): Promise<AuthResult> {
    const email = dto.email.toLowerCase();
    const user = await this.prisma.user.findUnique({ where: { email } });
    const ok = await argon2.verify(user?.passwordHash ?? this.dummyHash, dto.password).catch(() => false);
    if (!user || !ok) {
      await this.audit.log(
        { action: 'auth.login_failed', entityType: 'user', entityId: user?.id ?? null, metadata: { email } },
        { ...client, userId: user?.id ?? null },
      );
      throw Errors.unauthorized('INVALID_CREDENTIALS');
    }
    return this.startSession(user, client);
  }

  private async startSession(user: User, client: ClientInfo): Promise<AuthResult> {
    const secret = newSecret();
    const session = await this.prisma.session.create({
      data: {
        userId: user.id,
        tokenHash: sha256(secret),
        ip: client.ip,
        userAgent: client.userAgent,
        expiresAt: new Date(Date.now() + REFRESH_TTL_MS),
      },
    });
    await this.audit.log({ action: 'auth.login', entityType: 'session', entityId: session.id }, { ...client, userId: user.id });
    return {
      user: publicUser(user),
      accessToken: this.signAccess(user.id, session.id),
      refreshToken: `${session.id}.${secret}`,
      refreshExpiresAt: session.expiresAt,
    };
  }

  private signAccess(userId: string, sessionId: string) {
    return this.jwt.sign({ sub: userId, sid: sessionId });
  }

  private parseRefresh(raw?: string) {
    if (!raw) return null;
    const i = raw.indexOf('.');
    if (i <= 0 || i === raw.length - 1) return null;
    return { sid: raw.slice(0, i), secret: raw.slice(i + 1) };
  }

  async refresh(raw: string | undefined, client: ClientInfo): Promise<AuthResult> {
    const parsed = this.parseRefresh(raw);
    if (!parsed) throw Errors.unauthorized('NO_SESSION');
    const session = await this.prisma.session.findUnique({ where: { id: parsed.sid }, include: { user: true } });
    if (!session || session.revokedAt || session.expiresAt <= new Date()) throw Errors.unauthorized('SESSION_EXPIRED');

    const presented = sha256(parsed.secret);
    const isCurrent = safeEqual(presented, session.tokenHash);
    const isRecentPrevious =
      !!session.prevTokenHash &&
      !!session.rotatedAt &&
      safeEqual(presented, session.prevTokenHash) &&
      Date.now() - session.rotatedAt.getTime() < ROTATION_GRACE_MS;
    if (!isCurrent && !isRecentPrevious) {
      // An old refresh token came back: assume it was stolen and kill the session.
      await this.prisma.session.update({ where: { id: session.id }, data: { revokedAt: new Date() } });
      await this.audit.log(
        { action: 'auth.refresh_token_reuse', entityType: 'session', entityId: session.id },
        { ...client, userId: session.userId },
      );
      throw Errors.unauthorized('SESSION_REVOKED');
    }

    const secret = newSecret();
    const now = new Date();
    const updated = await this.prisma.session.updateMany({
      where: { id: session.id, tokenHash: session.tokenHash, revokedAt: null },
      data: {
        tokenHash: sha256(secret),
        prevTokenHash: session.tokenHash,
        rotatedAt: now,
        lastUsedAt: now,
        ip: client.ip,
        userAgent: client.userAgent,
      },
    });
    if (updated.count === 0) throw Errors.unauthorized('SESSION_CONFLICT');
    return {
      user: publicUser(session.user),
      accessToken: this.signAccess(session.userId, session.id),
      refreshToken: `${session.id}.${secret}`,
      refreshExpiresAt: session.expiresAt,
    };
  }

  async logout(raw: string | undefined, client: ClientInfo) {
    const parsed = this.parseRefresh(raw);
    if (!parsed) return;
    const session = await this.prisma.session.findUnique({ where: { id: parsed.sid } });
    if (!session || session.revokedAt || !safeEqual(sha256(parsed.secret), session.tokenHash)) return;
    await this.prisma.session.update({ where: { id: session.id }, data: { revokedAt: new Date() } });
    await this.audit.log({ action: 'auth.logout', entityType: 'session', entityId: session.id }, { ...client, userId: session.userId });
  }

  async me(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw Errors.unauthorized('UNAUTHENTICATED');
    return publicUser(user);
  }

  async updateProfile(ctx: ReqCtx, dto: UpdateProfileDto) {
    const user = await this.prisma.user.update({ where: { id: ctx.userId }, data: { name: dto.name, locale: dto.locale } });
    return publicUser(user);
  }

  async changePassword(ctx: ReqCtx, dto: ChangePasswordDto) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: ctx.userId } });
    if (!(await argon2.verify(user.passwordHash, dto.currentPassword).catch(() => false))) {
      await this.audit.log({ action: 'auth.password_change_failed', entityType: 'user', entityId: user.id }, ctx);
      throw Errors.badRequest('INVALID_CURRENT_PASSWORD');
    }
    const passwordHash = await argon2.hash(dto.newPassword, { type: argon2.argon2id });
    return this.prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: user.id }, data: { passwordHash } });
      const revoked = await tx.session.updateMany({
        where: { userId: user.id, revokedAt: null, id: { not: ctx.sessionId } },
        data: { revokedAt: new Date() },
      });
      await this.audit.log(
        { action: 'auth.password_changed', entityType: 'user', entityId: user.id, metadata: { revokedSessions: revoked.count } },
        ctx,
        tx,
      );
      return { revokedSessions: revoked.count };
    });
  }

  async sessions(ctx: ReqCtx) {
    const rows = await this.prisma.session.findMany({
      where: { userId: ctx.userId, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { lastUsedAt: 'desc' },
      select: { id: true, userAgent: true, ip: true, createdAt: true, lastUsedAt: true, expiresAt: true },
    });
    return rows.map((s) => ({ ...s, current: s.id === ctx.sessionId }));
  }

  async revokeSession(ctx: ReqCtx, id: string) {
    const s = await this.prisma.session.findFirst({ where: { id, userId: ctx.userId } });
    if (!s) throw Errors.notFound('SESSION_NOT_FOUND');
    if (s.revokedAt) return;
    await this.prisma.session.update({ where: { id }, data: { revokedAt: new Date() } });
    await this.audit.log(
      { action: 'session.revoked', entityType: 'session', entityId: id, metadata: { current: id === ctx.sessionId } },
      ctx,
    );
  }

  async revokeOtherSessions(ctx: ReqCtx) {
    const r = await this.prisma.session.updateMany({
      where: { userId: ctx.userId, revokedAt: null, id: { not: ctx.sessionId } },
      data: { revokedAt: new Date() },
    });
    await this.audit.log({ action: 'session.revoked_others', entityType: 'session', metadata: { count: r.count } }, ctx);
    return { revoked: r.count };
  }
}
