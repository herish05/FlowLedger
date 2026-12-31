import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { listRemindersQuery, upcomingRemindersQuery, uuid } from '@flowledger/contracts';
import { z } from 'zod';
import { Ctx, parse, Public, RequirePermission, type FlRequest, type OrgContext } from '../../common/request-context';
import { RemindersService } from './reminders.service';

@Controller('orgs/:orgId/reminders')
export class RemindersController {
  constructor(private readonly reminders: RemindersService) {}

  @Get()
  @RequirePermission('customers.read')
  list(@Ctx() ctx: OrgContext, @Query() query: unknown) {
    return this.reminders.list(ctx, parse(listRemindersQuery, query));
  }

  @Get('upcoming')
  @RequirePermission('customers.read')
  upcoming(@Ctx() ctx: OrgContext, @Query() query: unknown) {
    return this.reminders.upcoming(ctx, parse(upcomingRemindersQuery, query).days);
  }

  /** Reminders the shop sends from its own WhatsApp, because no automatic channel is connected. */
  @Get('to-send')
  @RequirePermission('customers.read')
  toSend(@Ctx() ctx: OrgContext) {
    return this.reminders.toSend(ctx);
  }

  @Post('to-send/:customerId/opened')
  @HttpCode(200)
  @RequirePermission('acknowledgements.send')
  opened(@Ctx() ctx: OrgContext, @Param('customerId') customerId: string) {
    return this.reminders.openedByShop(ctx, parse(uuid, customerId));
  }

  @Post('pause')
  @HttpCode(200)
  @RequirePermission('reminders.manage')
  pause(@Ctx() ctx: OrgContext) {
    return this.reminders.setPaused(ctx, true);
  }

  @Post('resume')
  @HttpCode(200)
  @RequirePermission('reminders.manage')
  resume(@Ctx() ctx: OrgContext) {
    return this.reminders.setPaused(ctx, false);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('reminders.manage')
  cancel(@Ctx() ctx: OrgContext, @Param('id') id: string) {
    return this.reminders.cancel(ctx, parse(uuid, id));
  }

  @Post(':id/retry')
  @HttpCode(200)
  @RequirePermission('reminders.manage')
  retry(@Ctx() ctx: OrgContext, @Param('id') id: string) {
    return this.reminders.retry(ctx, parse(uuid, id));
  }
}

/** Provider delivery callbacks. Authenticated by signature, not session; exempt from the CSRF header. */
@Controller('public/webhooks/messaging')
export class MessagingWebhookController {
  constructor(private readonly reminders: RemindersService) {}

  @Public()
  @Throttle({ default: { limit: 600, ttl: 60_000 } })
  @Post(':provider')
  @HttpCode(200)
  receive(
    @Param('provider') provider: string,
    @Headers('x-flowledger-timestamp') timestamp: string | undefined,
    @Headers('x-flowledger-signature') signature: string | undefined,
    @Req() req: FlRequest & { rawBody?: Buffer },
    @Body() body: unknown,
  ) {
    return this.reminders.webhook(parse(z.string().regex(/^[a-z0-9_-]{1,40}$/), provider), { timestamp, signature }, req.rawBody, body);
  }
}
