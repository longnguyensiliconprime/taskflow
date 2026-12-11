import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';

/** Error bodies carry a stable `code` that the frontend translates. */
const body = (statusCode: number, code: string, message?: string) => ({ statusCode, code, message: message ?? code });

export const Errors = {
  badRequest: (code: string, message?: string) => new BadRequestException(body(400, code, message)),
  unauthorized: (code: string, message?: string) => new UnauthorizedException(body(401, code, message)),
  forbidden: (code = 'INSUFFICIENT_ROLE', message?: string) => new ForbiddenException(body(403, code, message)),
  notFound: (code = 'NOT_FOUND', message?: string) => new NotFoundException(body(404, code, message)),
  conflict: (code: string, message?: string) => new ConflictException(body(409, code, message)),
};
