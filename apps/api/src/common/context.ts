import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import { Transform } from 'class-transformer';
import type { Request } from 'express';

export interface AuthUser {
  userId: string;
  /** Set for browser sessions; absent when the request is authenticated by an API token. */
  sessionId?: string;
  emailVerified: boolean;
  tokenId?: string;
}
export interface ClientInfo {
  ip?: string;
  userAgent?: string;
}
export interface ReqCtx extends ClientInfo, AuthUser {}

export const IS_PUBLIC = 'isPublic';
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** Routes that change account security cannot be called with an API token. */
export const NO_API_TOKEN = 'noApiToken';
export const NoApiToken = () => SetMetadata(NO_API_TOKEN, true);

/** Routes that require a verified email address. */
export const REQUIRE_VERIFIED = 'requireVerified';
export const RequireVerified = () => SetMetadata(REQUIRE_VERIFIED, true);

export function clientInfo(req: Request): ClientInfo {
  return { ip: req.ip, userAgent: req.headers['user-agent']?.slice(0, 300) };
}

/** Authenticated user plus client info, for permission checks and audit entries. */
export const Ctx = createParamDecorator((_: unknown, ec: ExecutionContext): ReqCtx => {
  const req = ec.switchToHttp().getRequest<Request>();
  const user = req.user as unknown as AuthUser;
  return { ...clientInfo(req), ...user };
});

export const Trim = () => Transform(({ value }) => (typeof value === 'string' ? value.trim() : value));
