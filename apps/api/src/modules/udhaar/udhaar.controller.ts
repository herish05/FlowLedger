import { Body, Controller, Get, Headers, Param, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import {
  correctUdhaarSchema,
  createUdhaarSchema,
  listUdhaarQuery,
  paiseAmount,
  uuid,
} from '@flowledger/contracts';
import { z } from 'zod';
import { markReplay, requireIdempotencyKey } from '../../common/idempotency';
import { Ctx, parse, RequirePermission, type OrgContext } from '../../common/request-context';
import { UdhaarService } from './udhaar.service';

const creditCheckQuery = z.object({ customerId: uuid, amountPaise: z.coerce.number().pipe(paiseAmount) });

@Controller('orgs/:orgId/udhaar')
export class UdhaarController {
  constructor(private readonly udhaar: UdhaarService) {}

  @Get()
  @RequirePermission('udhaar.read')
  list(@Ctx() ctx: OrgContext, @Query() query: unknown) {
    return this.udhaar.list(ctx, parse(listUdhaarQuery, query));
  }

  @Get('credit-check')
  @RequirePermission('udhaar.create')
  creditCheck(@Ctx() ctx: OrgContext, @Query() query: unknown) {
    const q = parse(creditCheckQuery, query);
    return this.udhaar.checkCredit(ctx, q.customerId, q.amountPaise);
  }

  @Post()
  @RequirePermission('udhaar.create')
  /** Requires `Idempotency-Key`: a resend after a lost reply must never double the debt. */
  async create(@Ctx() ctx: OrgContext, @Body() body: unknown, @Headers('idempotency-key') key: string | undefined, @Res({ passthrough: true }) res: Response) {
    return markReplay(res, await this.udhaar.create(ctx, parse(createUdhaarSchema, body), requireIdempotencyKey(key)));
  }

  @Get(':id')
  @RequirePermission('udhaar.read')
  get(@Ctx() ctx: OrgContext, @Param('id') id: string) {
    return this.udhaar.get(ctx, parse(uuid, id));
  }

  @Post(':id/correct')
  @RequirePermission('udhaar.correct')
  correct(@Ctx() ctx: OrgContext, @Param('id') id: string, @Body() body: unknown) {
    return this.udhaar.correct(ctx, parse(uuid, id), parse(correctUdhaarSchema, body));
  }
}
