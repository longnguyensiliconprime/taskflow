import { ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import type { Request } from 'express';
import { IS_PUBLIC, NO_API_TOKEN, REQUIRE_VERIFIED, type AuthUser } from '../common/context';
import { Errors } from '../common/errors';
import { API_TOKEN_PREFIX, TokensService } from '../tokens/tokens.service';

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: TokensService,
  ) {
    super();
  }

  private meta(key: string, ctx: ExecutionContext) {
    return this.reflector.getAllAndOverride<boolean>(key, [ctx.getHandler(), ctx.getClass()]);
  }

  async canActivate(ctx: ExecutionContext) {
    if (this.meta(IS_PUBLIC, ctx)) return true;
    const req = ctx.switchToHttp().getRequest<Request>();
    const bearer = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];

    if (bearer?.startsWith(API_TOKEN_PREFIX)) {
      if (this.meta(NO_API_TOKEN, ctx)) throw Errors.forbidden('API_TOKEN_NOT_ALLOWED');
      const t = await this.tokens.authenticate(bearer);
      // Read-only tokens may only call safe methods; role checks in services still apply on top.
      if (t.scope === 'READ' && !READ_METHODS.has(req.method)) throw Errors.forbidden('TOKEN_READ_ONLY');
      (req as unknown as { user: AuthUser }).user = { userId: t.userId, emailVerified: t.emailVerified, tokenId: t.id };
    } else {
      await (super.canActivate(ctx) as Promise<boolean>);
    }

    const user = (req as unknown as { user: AuthUser }).user;
    if (this.meta(REQUIRE_VERIFIED, ctx) && !user.emailVerified) throw Errors.forbidden('EMAIL_NOT_VERIFIED');
    return true;
  }

  handleRequest<T>(err: unknown, user: T): T {
    if (err) throw err;
    if (!user) throw Errors.unauthorized('UNAUTHENTICATED');
    return user;
  }
}
