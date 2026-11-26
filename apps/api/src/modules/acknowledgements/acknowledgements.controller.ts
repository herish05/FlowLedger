import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { publicAckActionSchema, staffAckSchema, uuid, verifyOtpSchema } from '@flowledger/contracts';
import { Ctx, parse, Public, RequirePermission, type FlRequest, type OrgContext } from '../../common/request-context';
import { Req } from '@nestjs/common';
import { AcknowledgementsService } from './acknowledgements.service';

@Controller('orgs/:orgId/udhaar/:id/ack')
export class AcknowledgementsController {
  constructor(private readonly acks: AcknowledgementsService) {}

  /** Every acknowledgement attempt for the entry (links, OTPs, staff-assisted), newest first. Tokens are never returned. */
  @Get()
  @RequirePermission('udhaar.read')
  history(@Ctx() ctx: OrgContext, @Param('id') id: string) {
    return this.acks.history(ctx, parse(uuid, id));
  }

  @Post('link')
  @RequirePermission('acknowledgements.send')
  link(@Ctx() ctx: OrgContext, @Param('id') id: string) {
    return this.acks.createLink(ctx, parse(uuid, id));
  }

  @Post('revoke')
  @HttpCode(200)
  @RequirePermission('acknowledgements.send')
  revoke(@Ctx() ctx: OrgContext, @Param('id') id: string) {
    return this.acks.revokeLinks(ctx, parse(uuid, id));
  }

  @Post('staff')
  @HttpCode(200)
  @RequirePermission('acknowledgements.staff_record')
  staff(@Ctx() ctx: OrgContext, @Param('id') id: string, @Body() body: unknown) {
    return this.acks.staffRecord(ctx, parse(uuid, id), parse(staffAckSchema, body).note);
  }

  @Post('otp')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @RequirePermission('acknowledgements.send')
  sendOtp(@Ctx() ctx: OrgContext, @Param('id') id: string) {
    return this.acks.sendOtp(ctx, parse(uuid, id));
  }

  @Post('otp/:ackId/verify')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @RequirePermission('acknowledgements.send')
  verifyOtp(@Ctx() ctx: OrgContext, @Param('id') id: string, @Param('ackId') ackId: string, @Body() body: unknown) {
    return this.acks.verifyOtp(ctx, parse(uuid, id), parse(uuid, ackId), parse(verifyOtpSchema, body).code);
  }
}

/** Customer-facing endpoints. Authorised only by the unguessable token in the link. */
@Controller('public/ack')
export class PublicAckController {
  constructor(private readonly acks: AcknowledgementsService) {}

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Get(':token')
  view(@Param('token') token: string, @Req() req: FlRequest) {
    return this.acks.publicView(token, req.ipHash ?? null);
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post(':token')
  @HttpCode(200)
  act(@Param('token') token: string, @Body() body: unknown, @Req() req: FlRequest) {
    return this.acks.publicAct(token, parse(publicAckActionSchema, body), {
      ipHash: req.ipHash ?? null,
      userAgent: req.header('user-agent')?.slice(0, 300) ?? null,
    });
  }
}
