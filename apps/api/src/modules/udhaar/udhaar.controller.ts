import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import {
  correctUdhaarSchema,
  createUdhaarSchema,
  listUdhaarQuery,
  paiseAmount,
  uuid,
} from '@flowledger/contracts';
import { z } from 'zod';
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
  create(@Ctx() ctx: OrgContext, @Body() body: unknown) {
    return this.udhaar.create(ctx, parse(createUdhaarSchema, body));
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
