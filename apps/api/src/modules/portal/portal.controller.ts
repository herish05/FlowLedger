import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Req, Res, StreamableFile } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { abuseReportSchema, portalContactSchema, portalCorrectionSchema, portalDisputeSchema, portalOtpRequestSchema, portalOtpVerifySchema } from '@flowledger/contracts';
import type { Response } from 'express';
import { APP_CONFIG, type AppConfig } from '../../common/config';
import { parse, Public, type FlRequest } from '../../common/request-context';
import { PORTAL_SESSION_TTL_S, PortalService } from './portal.service';

const COOKIE = 'fl_pt';
const COOKIE_PATH = '/api/v1/portal';

/**
 * Customer portal. Customers are not staff: they sign in with an OTP to the phone number the shop has on
 * record and get a separate, httpOnly portal cookie that only works under /api/v1/portal.
 */
@Public()
@Controller('portal')
export class PortalController {
  constructor(
    private readonly portal: PortalService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  private token(req: FlRequest) {
    return (req.cookies as Record<string, string> | undefined)?.[COOKIE];
  }
  private client(req: FlRequest) {
    return { ip: req.ip, userAgent: req.header('user-agent') };
  }
  private user(req: FlRequest) {
    return this.portal.authenticate(this.token(req));
  }

  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @Post('auth/request-otp')
  @HttpCode(200)
  requestOtp(@Body() body: unknown, @Req() req: FlRequest) {
    return this.portal.requestOtp(parse(portalOtpRequestSchema, body).phone, this.client(req));
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('auth/verify')
  @HttpCode(200)
  async verify(@Body() body: unknown, @Req() req: FlRequest, @Res({ passthrough: true }) res: Response) {
    const input = parse(portalOtpVerifySchema, body);
    const { token, session } = await this.portal.verifyOtp(input.phone, input.code, this.client(req));
    res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: this.config.COOKIE_SECURE, path: COOKIE_PATH, maxAge: PORTAL_SESSION_TTL_S * 1000 });
    return session;
  }

  @Post('auth/logout')
  @HttpCode(200)
  async logout(@Req() req: FlRequest, @Res({ passthrough: true }) res: Response) {
    await this.portal.logout(this.token(req));
    res.clearCookie(COOKIE, { httpOnly: true, sameSite: 'lax', secure: this.config.COOKIE_SECURE, path: COOKIE_PATH });
    return { ok: true };
  }

  @Get('session')
  async session(@Req() req: FlRequest) {
    return this.portal.session(await this.user(req));
  }

  @Get('accounts/:customerId')
  async ledger(@Req() req: FlRequest, @Param('customerId') customerId: string) {
    return this.portal.ledger(await this.user(req), customerId);
  }

  @Post('accounts/:customerId/entries/:entryId/acknowledge')
  @HttpCode(200)
  async acknowledge(@Req() req: FlRequest, @Param('customerId') customerId: string, @Param('entryId') entryId: string) {
    return this.portal.acknowledge(await this.user(req), customerId, entryId, this.client(req));
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('accounts/:customerId/entries/:entryId/dispute')
  @HttpCode(200)
  async dispute(@Req() req: FlRequest, @Param('customerId') customerId: string, @Param('entryId') entryId: string, @Body() body: unknown) {
    return this.portal.query(await this.user(req), customerId, entryId, parse(portalDisputeSchema, body), this.client(req));
  }

  /** "Request correction of inaccurate records": sent to the shop as a clarification request on the entry. */
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('accounts/:customerId/entries/:entryId/correction')
  @HttpCode(200)
  async correction(@Req() req: FlRequest, @Param('customerId') customerId: string, @Param('entryId') entryId: string, @Body() body: unknown) {
    const { message } = parse(portalCorrectionSchema, body);
    return this.portal.query(await this.user(req), customerId, entryId, { reason: 'clarification_requested', message }, this.client(req));
  }

  @Patch('accounts/:customerId/contact')
  async contact(@Req() req: FlRequest, @Param('customerId') customerId: string, @Body() body: unknown) {
    return this.portal.updateContact(await this.user(req), customerId, parse(portalContactSchema, body), this.client(req));
  }

  /** Report a shop for harassment, threats or wrong records. Goes to FlowLedger, not to the shop. */
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('abuse-reports')
  @HttpCode(201)
  async abuse(@Req() req: FlRequest, @Body() body: unknown) {
    return this.portal.reportAbuse(await this.user(req), parse(abuseReportSchema, body));
  }

  @Get('accounts/:customerId/payments/:paymentId/receipt')
  async receipt(@Req() req: FlRequest, @Param('customerId') customerId: string, @Param('paymentId') paymentId: string, @Res({ passthrough: true }) res: Response) {
    const file = await this.portal.receipt(await this.user(req), customerId, paymentId);
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${file.filename.replace(/[^A-Za-z0-9._-]/g, '_')}"`, 'Cache-Control': 'private, no-store' });
    return new StreamableFile(file.data);
  }
}
