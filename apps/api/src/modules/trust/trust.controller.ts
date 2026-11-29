import { Body, Controller, Get, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { trustDisputeSchema, trustLangQuery, trustShareCreateSchema, trustSharePreviewQuery, uuid } from '@flowledger/contracts';
import { Ctx, parse, Public, RequirePermission, type FlRequest, type OrgContext } from '../../common/request-context';
import { PortalService } from '../portal/portal.service';
import { TrustService } from './trust.service';

/** Shop side: the shop's own records, and profiles customers chose to share with this shop. */
@Controller('orgs/:orgId')
export class TrustController {
  constructor(private readonly trust: TrustService) {}

  @Get('customers/:id/trust')
  @RequirePermission('customers.read')
  profile(@Ctx() ctx: OrgContext, @Param('id') id: string, @Query() q: unknown) {
    return this.trust.customerProfile(ctx, parse(uuid, id), parse(trustLangQuery, q).lang);
  }

  @Get('trust/overview')
  @RequirePermission('reports.read')
  overview(@Ctx() ctx: OrgContext) {
    return this.trust.overview(ctx);
  }

  @Get('trust/shared')
  @RequirePermission('customers.manage_credit')
  shared(@Ctx() ctx: OrgContext) {
    return this.trust.sharesReceived(ctx);
  }

  @Get('trust/shared/:shareId')
  @RequirePermission('customers.manage_credit')
  viewShared(@Ctx() ctx: OrgContext, @Param('shareId') id: string, @Query() q: unknown) {
    return this.trust.viewSharedAsBusiness(ctx, parse(uuid, id), parse(trustLangQuery, q).lang);
  }
}

/** Customer side (portal session cookie). */
@Public()
@Controller('portal/trust')
export class PortalTrustController {
  constructor(
    private readonly trust: TrustService,
    private readonly portal: PortalService,
  ) {}

  private user(req: FlRequest) {
    return this.portal.authenticate((req.cookies as Record<string, string> | undefined)?.fl_pt);
  }

  @Get()
  async mine(@Req() req: FlRequest, @Query() q: unknown) {
    return this.trust.portalProfile(await this.user(req), parse(trustLangQuery, q).lang);
  }

  @Get('share-preview')
  async preview(@Req() req: FlRequest, @Query() q: unknown) {
    await this.user(req);
    return this.trust.preview(parse(trustSharePreviewQuery, q).code);
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('shares')
  async share(@Req() req: FlRequest, @Body() body: unknown) {
    return this.trust.createShare(await this.user(req), parse(trustShareCreateSchema, body));
  }

  @Get('shares')
  async shares(@Req() req: FlRequest) {
    return this.trust.sharesOf(await this.user(req));
  }

  @Post('shares/:id/revoke')
  @HttpCode(200)
  async revoke(@Req() req: FlRequest, @Param('id') id: string) {
    return this.trust.revokeShare(await this.user(req), parse(uuid, id));
  }

  @Get('access-history')
  async access(@Req() req: FlRequest) {
    return this.trust.accessHistory(await this.user(req));
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('accounts/:customerId/disputes')
  async dispute(@Req() req: FlRequest, @Param('customerId') customerId: string, @Body() body: unknown) {
    return this.trust.dispute(await this.user(req), parse(uuid, customerId), parse(trustDisputeSchema, body), { ip: req.ip, userAgent: req.header('user-agent') });
  }

  @Get('corrections')
  async corrections(@Req() req: FlRequest) {
    return this.trust.corrections(await this.user(req));
  }
}

/** Anyone holding a customer's time-limited link sees the summary (access is logged; the customer can revoke). */
@Public()
@Controller('public/trust')
export class PublicTrustController {
  constructor(private readonly trust: TrustService) {}

  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Get(':token')
  view(@Param('token') token: string, @Req() req: FlRequest, @Query() q: unknown) {
    return this.trust.viewSharedByLink(token, req.ipHash ?? null, parse(trustLangQuery, q).lang);
  }
}
