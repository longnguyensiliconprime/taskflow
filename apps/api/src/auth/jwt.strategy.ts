import { Injectable } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import type { AuthUser } from '../common/context';
import { Errors } from '../common/errors';
import { PrismaService } from '../prisma/prisma.service';
import { jwtSecret } from './jwt-secret';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(private readonly prisma: PrismaService) {
    super({ jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(), secretOrKey: jwtSecret(), ignoreExpiration: false });
  }

  /** Checking the session on every request makes revocation (logout, password change) take effect immediately. */
  async validate(payload: { sub: string; sid: string }): Promise<AuthUser> {
    return validateSession(this.prisma, payload);
  }
}

export async function validateSession(prisma: PrismaService, payload: { sub: string; sid: string }): Promise<AuthUser> {
  const s = await prisma.session.findUnique({
    where: { id: payload.sid },
    select: { userId: true, revokedAt: true, expiresAt: true, user: { select: { emailVerifiedAt: true } } },
  });
  if (!s || s.revokedAt || s.expiresAt <= new Date() || s.userId !== payload.sub) throw Errors.unauthorized('SESSION_REVOKED');
  return { userId: payload.sub, sessionId: payload.sid, emailVerified: !!s.user.emailVerifiedAt };
}
