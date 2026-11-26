import { Body, Controller, Get, Headers, Param, Post, Query, Res, StreamableFile } from '@nestjs/common';
import { createPaymentSchema, listPaymentsQuery, uuid } from '@flowledger/contracts';
import type { Response } from 'express';
import { requireIdempotencyKey } from '../../common/idempotency';
import { Ctx, parse, RequirePermission, type OrgContext } from '../../common/request-context';
import { DbService } from '../../common/db';
import { loadReceiptData } from '../portal/portal.service';
import { renderReceiptPdf } from './receipt-pdf';
import { PaymentsService } from './payments.service';

@Controller('orgs/:orgId/payments')
export class PaymentsController {
  constructor(
    private readonly payments: PaymentsService,
    private readonly db: DbService,
  ) {}

  @Get(':id/receipt')
  @RequirePermission('payments.read')
  async receipt(@Ctx() ctx: OrgContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    const data = await this.db.tx(ctx, (tx) => loadReceiptData(tx, ctx.orgId, parse(uuid, id)));
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="receipt-${data.reference.replace(/[^A-Za-z0-9-]/g, '_')}.pdf"`, 'Cache-Control': 'private, no-store' });
    return new StreamableFile(await renderReceiptPdf(data));
  }

  @Get()
  @RequirePermission('payments.read')
  list(@Ctx() ctx: OrgContext, @Query() query: unknown) {
    return this.payments.list(ctx, parse(listPaymentsQuery, query));
  }

  /** Requires `Idempotency-Key`. A retried request with the same key returns the original result (200, `Idempotent-Replayed: true`). */
  @Post()
  @RequirePermission('payments.create')
  async create(
    @Ctx() ctx: OrgContext,
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const input = parse(createPaymentSchema, body);
    const { replayed, ...result } = await this.payments.create(ctx, input, requireIdempotencyKey(key));
    if (replayed) {
      res.status(200).setHeader('Idempotent-Replayed', 'true');
    }
    return result;
  }

  @Get(':id')
  @RequirePermission('payments.read')
  get(@Ctx() ctx: OrgContext, @Param('id') id: string) {
    return this.payments.get(ctx, parse(uuid, id));
  }
}
