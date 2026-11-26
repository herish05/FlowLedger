import { Body, Controller, Get, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  changePasswordSchema,
  verifyEmailSchema,
  loginSchema,
  mfaDisableSchema,
  mfaEnableSchema,
  mfaLoginSchema,
  passwordResetConfirmSchema,
  passwordResetRequestSchema,
  registerSchema,
  type LoginResponse,
  type SessionResponse,
} from '@flowledger/contracts';
import type { CookieOptions, Response } from 'express';
import { APP_CONFIG, type AppConfig } from '../../common/config';
import { AppError } from '../../common/errors';
import { CurrentUser, parse, Public, type AuthUser, type FlRequest } from '../../common/request-context';
import { ACCESS_TTL_SECONDS, AuthService, REFRESH_TTL_SECONDS, type IssuedTokens } from './auth.service';
import { SecurityService } from './security.service';

const REFRESH_COOKIE_PATH = '/api/v1/auth';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly security: SecurityService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  private cookieBase(): CookieOptions {
    return { httpOnly: true, sameSite: 'lax', secure: this.config.COOKIE_SECURE };
  }

  private setCookies(res: Response, tokens: IssuedTokens): void {
    res.cookie('fl_at', tokens.accessToken, { ...this.cookieBase(), path: '/', maxAge: ACCESS_TTL_SECONDS * 1000 });
    res.cookie('fl_rt', tokens.refreshToken, {
      ...this.cookieBase(),
      path: REFRESH_COOKIE_PATH,
      maxAge: REFRESH_TTL_SECONDS * 1000,
    });
  }

  private clearCookies(res: Response): void {
    res.clearCookie('fl_at', { ...this.cookieBase(), path: '/' });
    res.clearCookie('fl_rt', { ...this.cookieBase(), path: REFRESH_COOKIE_PATH });
  }

  private client(req: FlRequest) {
    return { ip: req.ip, userAgent: req.header('user-agent') };
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('register')
  async register(@Body() body: unknown, @Req() req: FlRequest, @Res({ passthrough: true }) res: Response): Promise<SessionResponse> {
    const input = parse(registerSchema, body);
    const { userId, ...tokens } = await this.auth.register(input, this.client(req));
    this.setCookies(res, tokens);
    await this.security.sendEmailVerification(userId);
    return this.auth.session(userId);
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('login')
  @HttpCode(200)
  async login(@Body() body: unknown, @Req() req: FlRequest, @Res({ passthrough: true }) res: Response): Promise<LoginResponse> {
    const input = parse(loginSchema, body);
    const result = await this.auth.login(input, this.client(req));
    // With two-step verification on, the password alone never creates a session.
    if (result.mfaRequired) return this.security.createChallenge(result.userId);
    this.setCookies(res, result);
    return this.auth.session(result.userId);
  }

  /** Second sign-in step: a code from the authenticator app, or a one-time recovery code. */
  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('login/mfa')
  @HttpCode(200)
  async loginMfa(@Body() body: unknown, @Req() req: FlRequest, @Res({ passthrough: true }) res: Response): Promise<SessionResponse> {
    const { userId, ...tokens } = await this.security.completeChallenge(parse(mfaLoginSchema, body), this.client(req));
    this.setCookies(res, tokens);
    return this.auth.session(userId);
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('password-reset/request')
  @HttpCode(200)
  requestReset(@Body() body: unknown, @Req() req: FlRequest) {
    return this.security.requestPasswordReset(parse(passwordResetRequestSchema, body).email, this.client(req));
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('password-reset/confirm')
  @HttpCode(200)
  confirmReset(@Body() body: unknown, @Req() req: FlRequest) {
    const input = parse(passwordResetConfirmSchema, body);
    return this.security.confirmPasswordReset(input.token, input.password, this.client(req));
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('verify-email')
  @HttpCode(200)
  verifyEmail(@Body() body: unknown) {
    return this.security.verifyEmail(parse(verifyEmailSchema, body).token);
  }

  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @Post('verify-email/resend')
  @HttpCode(200)
  resendVerification(@CurrentUser() user: AuthUser) {
    return this.security.sendEmailVerification(user.userId);
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('password')
  @HttpCode(200)
  changePassword(@CurrentUser() user: AuthUser, @Body() body: unknown, @Req() req: FlRequest) {
    const input = parse(changePasswordSchema, body);
    return this.security.changePassword(user.userId, user.sessionFamilyId, input.currentPassword, input.newPassword, this.client(req));
  }

  @Get('mfa')
  mfaStatus(@CurrentUser() user: AuthUser) {
    return this.security.mfaStatus(user.userId);
  }

  @Post('mfa/setup')
  @HttpCode(200)
  mfaSetup(@CurrentUser() user: AuthUser) {
    return this.security.mfaSetup(user.userId);
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('mfa/enable')
  @HttpCode(200)
  mfaEnable(@CurrentUser() user: AuthUser, @Body() body: unknown, @Req() req: FlRequest) {
    return this.security.mfaEnable(user.userId, parse(mfaEnableSchema, body).code, this.client(req));
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('mfa/disable')
  @HttpCode(200)
  mfaDisable(@CurrentUser() user: AuthUser, @Body() body: unknown, @Req() req: FlRequest) {
    const input = parse(mfaDisableSchema, body);
    return this.security.mfaDisable(user.userId, input.password, input.code, this.client(req));
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('mfa/recovery-codes')
  @HttpCode(200)
  regenerateCodes(@CurrentUser() user: AuthUser, @Body() body: unknown, @Req() req: FlRequest) {
    return this.security.regenerateRecoveryCodes(user.userId, parse(mfaEnableSchema, body).code, this.client(req));
  }

  @Get('security-events')
  securityEvents(@CurrentUser() user: AuthUser) {
    return this.security.recentEvents(user.userId);
  }

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('refresh')
  @HttpCode(200)
  async refresh(@Req() req: FlRequest, @Res({ passthrough: true }) res: Response): Promise<{ ok: true }> {
    const token = (req.cookies as Record<string, string> | undefined)?.fl_rt;
    if (!token) throw new AppError('UNAUTHENTICATED', 401, 'Please sign in');
    try {
      this.setCookies(res, await this.auth.refresh(token, this.client(req)));
    } catch (e) {
      this.clearCookies(res);
      throw e;
    }
    return { ok: true };
  }

  @Public()
  @Post('logout')
  @HttpCode(200)
  async logout(@Req() req: FlRequest, @Res({ passthrough: true }) res: Response): Promise<{ ok: true }> {
    const token = (req.cookies as Record<string, string> | undefined)?.fl_rt;
    if (token) await this.auth.logoutByRefreshToken(token);
    this.clearCookies(res);
    return { ok: true };
  }

  @Get('session')
  session(@CurrentUser() user: AuthUser): Promise<SessionResponse> {
    return this.auth.session(user.userId);
  }

  /** Sign out everywhere: revokes every session of this user immediately. */
  @Post('sessions/revoke-all')
  @HttpCode(200)
  async revokeAll(@CurrentUser() user: AuthUser, @Res({ passthrough: true }) res: Response): Promise<{ ok: true }> {
    await this.auth.revokeAllForUser(user.userId);
    this.clearCookies(res);
    return { ok: true };
  }
}
