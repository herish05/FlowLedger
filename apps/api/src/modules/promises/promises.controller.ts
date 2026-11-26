import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { createPromiseSchema, listPromisesQuery, reschedulePromiseSchema, uuid } from '@flowledger/contracts';
import { Ctx, parse, RequirePermission, type OrgContext } from '../../common/request-context';
import { PromisesService } from './promises.service';

@Controller('orgs/:orgId/promises')
export class PromisesController {
  constructor(private readonly promises: PromisesService) {}

  @Get()
  @RequirePermission('promises.read')
  list(@Ctx() ctx: OrgContext, @Query() query: unknown) {
    return this.promises.list(ctx, parse(listPromisesQuery, query));
  }

  @Post()
  @RequirePermission('promises.write')
  create(@Ctx() ctx: OrgContext, @Body() body: unknown) {
    return this.promises.create(ctx, parse(createPromiseSchema, body));
  }

  @Post(':id/reschedule')
  @HttpCode(200)
  @RequirePermission('promises.write')
  reschedule(@Ctx() ctx: OrgContext, @Param('id') id: string, @Body() body: unknown) {
    return this.promises.reschedule(ctx, parse(uuid, id), parse(reschedulePromiseSchema, body));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('promises.write')
  cancel(@Ctx() ctx: OrgContext, @Param('id') id: string) {
    return this.promises.cancel(ctx, parse(uuid, id));
  }
}
