import { Injectable, OnModuleInit } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { EmailTokenType, Prisma, type User } from '@prisma/client';
import * as argon2 from 'argon2';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { AuditService } from '../audit/audit.service';
import { config } from '../common/config';
import type { ClientInfo, ReqCtx } from '../common/context';
import { Errors } from '../common/errors';
import { EventsService } from '../events/events.module';
import { MailService } from '../mail/mail.module';
import { accountLockedMail, resetPasswordMail, verifyEmailMail } from '../mail/templates';
import { PrismaService } from '../prisma/prisma.service';
import type { ChangePasswordDto, LoginDto, RegisterDto, ResetPasswordDto, UpdateProfileDto } from './auth.dto';

const REFRESH_TTL_MS = 30 * 24 * 3600 * 1000;
/** Window in which the token just rotated out is still accepted (parallel tabs refreshing at once). */
const ROTATION_GRACE_MS = 60 * 1000;
const EMAIL_TOKEN_TTL_MS: Record<EmailTokenType, number> = {
  VERIFY_EMAIL: 24 * 3600 * 1000,
  RESET_PASSWORD: 3600 * 1000,
};
const RESEND_COOLDOWN_MS = 60 * 1000;

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const safeEqual = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const newSecret = () => randomBytes(32).toString('base64url');

export const publicUser = (u: User) => ({
  id: u.id,
  email: u.email,
  name: u.name,
  locale: u.locale,
  createdAt: u.createdAt,
  emailVerified: !!u.emailVerifiedAt,
});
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
    private readonly mail: MailService,
    private readonly events: EventsService,
  ) {}

  /** Lets realtime connections of revoked sessions be closed right away. */
  private sessionsRevoked(userId: string, opts: { sessionIds?: string[]; exceptSessionId?: string }) {
    return this.events.publish({ type: 'session.revoked', actorId: userId, data: { userId, ...opts } });
  }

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
    await this.sendVerification(user);
    return this.startSession(user, client);
  }

  async login(dto: LoginDto, client: ClientInfo): Promise<AuthResult> {
    const email = dto.email.toLowerCase();
    const user = await this.prisma.user.findUnique({ where: { email } });
    const actor = { ...client, userId: user?.id ?? null };

    if (user && !(await this.claimAttempt(user.id))) {
      const row = await this.prisma.user.findUnique({ where: { id: user.id }, select: { lockedUntil: true } });
      const until = row?.lockedUntil && row.lockedUntil > new Date() ? row.lockedUntil : new Date(Date.now() + config.lockout().lockMinutes * 60_000);
      await this.audit.log({ action: 'auth.login_blocked', entityType: 'user', entityId: user.id }, actor);
      throw Errors.locked('ACCOUNT_LOCKED', { retryAfter: Math.ceil((until.getTime() - Date.now()) / 1000) });
    }

    const ok = await argon2.verify(user?.passwordHash ?? this.dummyHash, dto.password).catch(() => false);
    if (!user || !ok) {
      await this.audit.log({ action: 'auth.login_failed', entityType: 'user', entityId: user?.id ?? null, metadata: { email } }, actor);
      if (user) await this.recordFailure(user, client);
      throw Errors.unauthorized('INVALID_CREDENTIALS');
    }
    await this.prisma.user.update({ where: { id: user.id }, data: { failedLoginCount: 0, lockedUntil: null } });
    return this.startSession(user, client);
  }

  /**
   * Reserves one password attempt before the (slow) hash check. Each step is a
   * single conditional UPDATE, so concurrent guesses cannot exceed the limit:
   * Postgres re-evaluates the WHERE clause after waiting on the row lock.
   */
  private async claimAttempt(userId: string) {
    const { maxAttempts } = config.lockout();
    await this.prisma.user.updateMany({ where: { id: userId, lockedUntil: { lte: new Date() } }, data: { lockedUntil: null, failedLoginCount: 0 } });
    const claimed = await this.prisma.user.updateMany({
      where: { id: userId, lockedUntil: null, failedLoginCount: { lt: maxAttempts } },
      data: { failedLoginCount: { increment: 1 } },
    });
    return claimed.count === 1;
  }

  /** The attempt was already counted by claimAttempt; the one that reached the limit locks the account. */
  private async recordFailure(user: User, client: ClientInfo) {
    const { maxAttempts, lockMinutes } = config.lockout();
    const lockedUntil = new Date(Date.now() + lockMinutes * 60_000);
    const locked = await this.prisma.user.updateMany({
      where: { id: user.id, lockedUntil: null, failedLoginCount: { gte: maxAttempts } },
      data: { lockedUntil },
    });
    if (locked.count === 0) return;
    await this.audit.log(
      { action: 'auth.account_locked', entityType: 'user', entityId: user.id, metadata: { until: lockedUntil, attempts: maxAttempts } },
      { ...client, userId: user.id },
    );
    await this.mail.send(accountLockedMail(user.email, user.name, user.locale, lockMinutes, `${config.appUrl()}/forgot-password`));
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
      await this.sessionsRevoked(session.userId, { sessionIds: [session.id] });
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
    await this.sessionsRevoked(session.userId, { sessionIds: [session.id] });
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
    const result = await this.prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: user.id }, data: { passwordHash } });
      const revoked = await tx.session.updateMany({
        where: { userId: user.id, revokedAt: null, id: { not: ctx.sessionId } },
        data: { revokedAt: new Date() },
      });
      // A token minted from a hijacked session must not outlive the password change.
      const tokens = await tx.apiToken.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } });
      await this.audit.log(
        { action: 'auth.password_changed', entityType: 'user', entityId: user.id, metadata: { revokedSessions: revoked.count, revokedTokens: tokens.count } },
        ctx,
        tx,
      );
      return { revokedSessions: revoked.count, revokedTokens: tokens.count };
    });
    await this.sessionsRevoked(user.id, { exceptSessionId: ctx.sessionId });
    return result;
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
    await this.sessionsRevoked(ctx.userId, { sessionIds: [id] });
  }

  async revokeOtherSessions(ctx: ReqCtx) {
    const r = await this.prisma.session.updateMany({
      where: { userId: ctx.userId, revokedAt: null, id: { not: ctx.sessionId } },
      data: { revokedAt: new Date() },
    });
    await this.audit.log({ action: 'session.revoked_others', entityType: 'session', metadata: { count: r.count } }, ctx);
    await this.sessionsRevoked(ctx.userId, { exceptSessionId: ctx.sessionId });
    return { revoked: r.count };
  }

  // ---- Email tokens -------------------------------------------------------

  /** Issues a fresh single-use token and invalidates earlier unused ones of the same type. */
  private async issueEmailToken(userId: string, type: EmailTokenType) {
    const token = newSecret();
    await this.prisma.$transaction([
      this.prisma.emailToken.updateMany({ where: { userId, type, usedAt: null }, data: { usedAt: new Date() } }),
      this.prisma.emailToken.create({
        data: { userId, type, tokenHash: sha256(token), expiresAt: new Date(Date.now() + EMAIL_TOKEN_TTL_MS[type]) },
      }),
    ]);
    return token;
  }

  private async sendVerification(user: User) {
    const token = await this.issueEmailToken(user.id, 'VERIFY_EMAIL');
    await this.mail.send(verifyEmailMail(user.email, user.locale, `${config.appUrl()}/verify-email?token=${token}`));
  }

  /**
   * Marks the token used with a conditional update so two concurrent requests
   * cannot both consume it.
   */
  private async consumeEmailToken(tx: Prisma.TransactionClient, raw: string, type: EmailTokenType) {
    const row = await tx.emailToken.findUnique({ where: { tokenHash: sha256(raw) } });
    if (!row || row.type !== type || row.usedAt || row.expiresAt <= new Date()) throw Errors.badRequest('INVALID_OR_EXPIRED_TOKEN');
    const claimed = await tx.emailToken.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } });
    if (claimed.count === 0) throw Errors.badRequest('INVALID_OR_EXPIRED_TOKEN');
    return row;
  }

  async resendVerification(ctx: ReqCtx) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: ctx.userId } });
    if (user.emailVerifiedAt) throw Errors.conflict('ALREADY_VERIFIED');
    const last = await this.prisma.emailToken.findFirst({ where: { userId: user.id, type: 'VERIFY_EMAIL' }, orderBy: { createdAt: 'desc' } });
    if (last && Date.now() - last.createdAt.getTime() < RESEND_COOLDOWN_MS) {
      throw Errors.badRequest('RESEND_TOO_SOON', undefined, {
        retryAfter: Math.ceil((RESEND_COOLDOWN_MS - (Date.now() - last.createdAt.getTime())) / 1000),
      });
    }
    await this.sendVerification(user);
  }

  async verifyEmail(token: string, client: ClientInfo) {
    await this.prisma.$transaction(async (tx) => {
      const row = await this.consumeEmailToken(tx, token, 'VERIFY_EMAIL');
      await tx.user.update({ where: { id: row.userId }, data: { emailVerifiedAt: new Date() } });
      await this.audit.log({ action: 'auth.email_verified', entityType: 'user', entityId: row.userId }, { ...client, userId: row.userId }, tx);
    });
  }

  /** Always resolves the same way so the response does not reveal whether the email exists. */
  async forgotPassword(emailRaw: string, client: ClientInfo) {
    const user = await this.prisma.user.findUnique({ where: { email: emailRaw.toLowerCase() } });
    if (!user) return;
    // Silent per-account cooldown: stops inbox flooding and repeated invalidation of a link the owner is about to use.
    const last = await this.prisma.emailToken.findFirst({ where: { userId: user.id, type: 'RESET_PASSWORD' }, orderBy: { createdAt: 'desc' } });
    if (last && Date.now() - last.createdAt.getTime() < RESEND_COOLDOWN_MS) return;
    const token = await this.issueEmailToken(user.id, 'RESET_PASSWORD');
    await this.audit.log({ action: 'auth.password_reset_requested', entityType: 'user', entityId: user.id }, { ...client, userId: user.id });
    await this.mail.send(resetPasswordMail(user.email, user.name, user.locale, `${config.appUrl()}/reset-password?token=${token}`));
  }

  async resetPassword(dto: ResetPasswordDto, client: ClientInfo) {
    const passwordHash = await argon2.hash(dto.newPassword, { type: argon2.argon2id });
    const userId = await this.prisma.$transaction(async (tx) => {
      const row = await this.consumeEmailToken(tx, dto.token, 'RESET_PASSWORD');
      const user = await tx.user.findUniqueOrThrow({ where: { id: row.userId } });
      await tx.user.update({
        where: { id: user.id },
        // Following the emailed link proves ownership of the address, and clears any lockout.
        data: { passwordHash, failedLoginCount: 0, lockedUntil: null, emailVerifiedAt: user.emailVerifiedAt ?? new Date() },
      });
      const revoked = await tx.session.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } });
      const tokens = await tx.apiToken.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } });
      await tx.emailToken.updateMany({ where: { userId: user.id, type: 'RESET_PASSWORD', usedAt: null }, data: { usedAt: new Date() } });
      await this.audit.log(
        { action: 'auth.password_reset', entityType: 'user', entityId: user.id, metadata: { revokedSessions: revoked.count, revokedTokens: tokens.count } },
        { ...client, userId: user.id },
        tx,
      );
      return user.id;
    });
    await this.sessionsRevoked(userId, {});
  }
}
