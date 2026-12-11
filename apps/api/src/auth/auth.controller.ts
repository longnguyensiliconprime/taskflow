import { Body, Controller, HttpCode, Post, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { CookieOptions, Request, Response } from 'express';
import { clientInfo, Public } from '../common/context';
import { ForgotPasswordDto, LoginDto, RegisterDto, ResetPasswordDto, VerifyEmailDto } from './auth.dto';
import { AuthService, type AuthResult } from './auth.service';

export const REFRESH_COOKIE = 'tf_refresh';

const cookieOptions = (): CookieOptions => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  // Strict + a narrow path means the refresh cookie is never sent cross-site, so /auth needs no CSRF token.
  sameSite: 'strict',
  path: '/api/auth',
});

function issue(res: Response, r: AuthResult) {
  res.cookie(REFRESH_COOKIE, r.refreshToken, { ...cookieOptions(), expires: r.refreshExpiresAt });
  return { accessToken: r.accessToken, user: r.user };
}

@ApiTags('auth')
@Public()
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('register')
  async register(@Body() dto: RegisterDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return issue(res, await this.auth.register(dto, clientInfo(req)));
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200)
  @Post('login')
  async login(@Body() dto: LoginDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return issue(res, await this.auth.login(dto, clientInfo(req)));
  }

  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @HttpCode(200)
  @Post('refresh')
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    try {
      return issue(res, await this.auth.refresh(req.cookies?.[REFRESH_COOKIE], clientInfo(req)));
    } catch (e) {
      // A lost race between two tabs leaves the cookie the other tab just received valid.
      const code = (e as { getResponse?: () => { code?: string } }).getResponse?.().code;
      if (code !== 'SESSION_CONFLICT') res.clearCookie(REFRESH_COOKIE, cookieOptions());
      throw e;
    }
  }

  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(204)
  @Post('forgot-password')
  async forgotPassword(@Body() dto: ForgotPasswordDto, @Req() req: Request) {
    await this.auth.forgotPassword(dto.email, clientInfo(req));
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(204)
  @Post('reset-password')
  async resetPassword(@Body() dto: ResetPasswordDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.auth.resetPassword(dto, clientInfo(req));
    res.clearCookie(REFRESH_COOKIE, cookieOptions());
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(204)
  @Post('verify-email')
  async verifyEmail(@Body() dto: VerifyEmailDto, @Req() req: Request) {
    await this.auth.verifyEmail(dto.token, clientInfo(req));
  }

  @HttpCode(204)
  @Post('logout')
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(req.cookies?.[REFRESH_COOKIE], clientInfo(req));
    res.clearCookie(REFRESH_COOKIE, cookieOptions());
  }
}
