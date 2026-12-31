import { Body, Controller, Get, Headers, Param, Post, Query, Res } from '@nestjs/common';
import {
  createBillSchema,
  createSupplierPaymentSchema,
  listBillsQuery,
  listSupplierPaymentsQuery,
  reverseSchema,
  undoPaymentSchema,
  uuid,
} from '@flowledger/contracts';
import type { Response } from 'express';
import { markReplay, requireIdempotencyKey } from '../../common/idempotency';
import { Ctx, parse, RequirePermission, type OrgContext } from '../../common/request-context';
import { PayablesService } from './payables.service';

@Controller('orgs/:orgId/payables')
export class PayablesController {
  constructor(private readonly payables: PayablesService) {}

  @Get('summary')
  @RequirePermission('payables.read')
  summary(@Ctx() ctx: OrgContext) {
    return this.payables.summary(ctx);
  }

  @Get('bills')
  @RequirePermission('payables.read')
  listBills(@Ctx() ctx: OrgContext, @Query() query: unknown) {
    return this.payables.listBills(ctx, parse(listBillsQuery, query));
  }

  @Post('bills')
  @RequirePermission('payables.create')
  async createBill(@Ctx() ctx: OrgContext, @Body() body: unknown, @Headers('idempotency-key') key: string | undefined, @Res({ passthrough: true }) res: Response) {
    return markReplay(res, await this.payables.createBill(ctx, parse(createBillSchema, body), requireIdempotencyKey(key))).bill;
  }

  @Get('bills/:id')
  @RequirePermission('payables.read')
  getBill(@Ctx() ctx: OrgContext, @Param('id') id: string) {
    return this.payables.getBill(ctx, parse(uuid, id));
  }

  @Post('bills/:id/reverse')
  @RequirePermission('payables.correct')
  reverseBill(@Ctx() ctx: OrgContext, @Param('id') id: string, @Body() body: unknown) {
    return this.payables.reverseBill(ctx, parse(uuid, id), parse(reverseSchema, body).reason);
  }

  @Get('payments')
  @RequirePermission('payables.read')
  listPayments(@Ctx() ctx: OrgContext, @Query() query: unknown) {
    return this.payables.listPayments(ctx, parse(listSupplierPaymentsQuery, query));
  }

  /** Requires `Idempotency-Key`; a retry with the same key returns the original result. */
  @Post('payments')
  @RequirePermission('payables.create')
  async createPayment(
    @Ctx() ctx: OrgContext,
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    return markReplay(res, await this.payables.createPayment(ctx, parse(createSupplierPaymentSchema, body), requireIdempotencyKey(key)));
  }

  @Post('payments/:id/undo')
  @RequirePermission('payables.correct')
  async undoPayment(@Ctx() ctx: OrgContext, @Param('id') id: string, @Body() body: unknown, @Headers('idempotency-key') key: string | undefined, @Res({ passthrough: true }) res: Response) {
    return markReplay(res, await this.payables.undoPayment(ctx, parse(uuid, id), parse(undoPaymentSchema, body), requireIdempotencyKey(key)));
  }

  @Get('payments/:id')
  @RequirePermission('payables.read')
  getPayment(@Ctx() ctx: OrgContext, @Param('id') id: string) {
    return this.payables.getPayment(ctx, parse(uuid, id));
  }
}
