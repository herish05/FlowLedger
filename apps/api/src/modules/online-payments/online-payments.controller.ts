import { Body, Controller, Get, Headers, HttpCode, Inject, Param, Post, Req } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { paiseAmount, uuid } from '@flowledger/contracts';
import { z } from 'zod';
import { APP_CONFIG, type AppConfig } from '../../common/config';
import { AppError } from '../../common/errors';
import { parse, Public, type FlRequest } from '../../common/request-context';
import { PortalService } from '../portal/portal.service';
import { MockGateway, PAYMENT_GATEWAY, type PaymentGateway } from './gateway';
import { OnlinePaymentsService } from './online-payments.service';

export const payOnlineSchema = z.object({ amountPaise: paiseAmount });

@Public()
@Controller()
export class OnlinePaymentsController {
  constructor(
    private readonly online: OnlinePaymentsService,
    private readonly portal: PortalService,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway | null,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  private user(req: FlRequest) {
    return this.portal.authenticate((req.cookies as Record<string, string> | undefined)?.fl_pt);
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('portal/accounts/:customerId/pay')
  async pay(@Req() req: FlRequest, @Param('customerId') customerId: string, @Body() body: unknown) {
    return this.online.createIntent(await this.user(req), parse(uuid, customerId), parse(payOnlineSchema, body).amountPaise);
  }

  @Get('portal/accounts/:customerId/online-payments')
  async history(@Req() req: FlRequest, @Param('customerId') customerId: string) {
    return this.online.history(await this.user(req), parse(uuid, customerId));
  }

  @Get('portal/payments/:intentId')
  async status(@Req() req: FlRequest, @Param('intentId') intentId: string) {
    return this.online.intentStatus(await this.user(req), parse(uuid, intentId));
  }

  /** Signed server-to-server confirmation from the payment provider (no CSRF header, no cookies). */
  @Post('public/webhooks/payments/:provider')
  @HttpCode(200)
  webhook(
    @Param('provider') provider: string,
    @Req() req: FlRequest & { rawBody?: Buffer },
    @Headers('x-flowledger-signature') signature: string | undefined,
    @Headers('x-flowledger-timestamp') timestamp: string | undefined,
  ) {
    return this.online.handleWebhook(provider, req.rawBody, { signature, timestamp });
  }

  /**
   * DEVELOPMENT ONLY: stands in for the provider's hosted checkout. It sends the same signed webhook a real
   * provider would. Disabled unless PAYMENT_PROVIDER=mock and NODE_ENV is not production.
   */
  @Post('portal/pay/mock/:intentId/:outcome')
  @HttpCode(200)
  async mockComplete(@Req() req: FlRequest, @Param('intentId') intentId: string, @Param('outcome') outcome: string) {
    if (!(this.gateway instanceof MockGateway) || this.config.NODE_ENV === 'production') throw new AppError('NOT_FOUND', 404, 'Not found');
    const user = await this.user(req);
    const intent = await this.online.intentStatus(user, parse(uuid, intentId));
    const order = await this.online.orderIdFor(user, intentId);
    const body = JSON.stringify({
      orderId: order,
      status: outcome === 'success' ? 'paid' : 'failed',
      providerPaymentId: outcome === 'success' ? `mock_pay_${intentId.slice(0, 8)}` : null,
      amountPaise: intent.amountPaise,
      failureReason: outcome === 'success' ? null : 'Declined in the mock checkout',
    });
    const ts = String(Date.now());
    return this.online.handleWebhook('mock', Buffer.from(body), { timestamp: ts, signature: this.gateway.sign(body, ts) });
  }
}
