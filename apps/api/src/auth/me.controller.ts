import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuditService } from '../audit/audit.service';
import { Throttle } from '@nestjs/throttler';
import { Ctx, NoApiToken, type ReqCtx } from '../common/context';
import { ChangePasswordDto, UpdateProfileDto } from './auth.dto';
import { AuthService } from './auth.service';

@ApiTags('me')
@ApiBearerAuth()
@Controller('me')
export class MeController {
  constructor(
    private readonly auth: AuthService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  me(@Ctx() ctx: ReqCtx) {
    return this.auth.me(ctx.userId);
  }

  @NoApiToken()
  @Patch()
  update(@Ctx() ctx: ReqCtx, @Body() dto: UpdateProfileDto) {
    return this.auth.updateProfile(ctx, dto);
  }

  @NoApiToken()
  @HttpCode(200)
  @Post('password')
  changePassword(@Ctx() ctx: ReqCtx, @Body() dto: ChangePasswordDto) {
    return this.auth.changePassword(ctx, dto);
  }

  @NoApiToken()
  @Get('sessions')
  sessions(@Ctx() ctx: ReqCtx) {
    return this.auth.sessions(ctx);
  }

  @NoApiToken()
  @HttpCode(200)
  @Post('sessions/revoke-others')
  revokeOthers(@Ctx() ctx: ReqCtx) {
    return this.auth.revokeOtherSessions(ctx);
  }

  @NoApiToken()
  @HttpCode(204)
  @Delete('sessions/:id')
  revoke(@Ctx() ctx: ReqCtx, @Param('id') id: string) {
    return this.auth.revokeSession(ctx, id);
  }

  @NoApiToken()
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @HttpCode(204)
  @Post('verify-email/resend')
  resendVerification(@Ctx() ctx: ReqCtx) {
    return this.auth.resendVerification(ctx);
  }

  @NoApiToken()
  @Get('security-events')
  securityEvents(@Ctx() ctx: ReqCtx) {
    return this.audit.securityEvents(ctx.userId);
  }
}
