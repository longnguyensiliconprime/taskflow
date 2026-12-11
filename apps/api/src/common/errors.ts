import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';

/** Error bodies carry a stable `code` that the frontend translates. */
const body = (statusCode: number, code: string, message?: string, extra?: Record<string, unknown>) => ({
  statusCode,
  code,
  message: message ?? code,
  ...extra,
});

export const Errors = {
  badRequest: (code: string, message?: string, extra?: Record<string, unknown>) => new BadRequestException(body(400, code, message, extra)),
  unauthorized: (code: string, message?: string) => new UnauthorizedException(body(401, code, message)),
  forbidden: (code = 'INSUFFICIENT_ROLE', message?: string) => new ForbiddenException(body(403, code, message)),
  notFound: (code = 'NOT_FOUND', message?: string) => new NotFoundException(body(404, code, message)),
  conflict: (code: string, message?: string) => new ConflictException(body(409, code, message)),
  tooLarge: (code: string, extra?: Record<string, unknown>) => new HttpException(body(413, code, undefined, extra), 413),
  locked: (code: string, extra?: Record<string, unknown>) => new HttpException(body(423, code, undefined, extra), 423),
};
