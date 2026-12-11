import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import { Transform } from 'class-transformer';
import type { Request } from 'express';

export interface AuthUser {
  userId: string;
  sessionId: string;
}
export interface ClientInfo {
  ip?: string;
  userAgent?: string;
}
export interface ReqCtx extends ClientInfo, AuthUser {}

export const IS_PUBLIC = 'isPublic';
export const Public = () => SetMetadata(IS_PUBLIC, true);

export function clientInfo(req: Request): ClientInfo {
  return { ip: req.ip, userAgent: req.headers['user-agent']?.slice(0, 300) };
}

/** Authenticated user plus client info, for permission checks and audit entries. */
export const Ctx = createParamDecorator((_: unknown, ec: ExecutionContext): ReqCtx => {
  const req = ec.switchToHttp().getRequest<Request>();
  const user = req.user as unknown as AuthUser;
  return { ...clientInfo(req), userId: user.userId, sessionId: user.sessionId };
});

export const Trim = () => Transform(({ value }) => (typeof value === 'string' ? value.trim() : value));
