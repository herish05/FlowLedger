import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import {
  createDisputeSchema,
  disputeCommentSchema,
  listDisputesQuery,
  resolveDisputeSchema,
  uuid,
} from '@flowledger/contracts';
import { Ctx, parse, RequirePermission, type OrgContext } from '../../common/request-context';
import { DisputesService } from './disputes.service';

@Controller('orgs/:orgId/disputes')
export class DisputesController {
  constructor(private readonly disputes: DisputesService) {}

  @Get()
  @RequirePermission('disputes.read')
  list(@Ctx() ctx: OrgContext, @Query() query: unknown) {
    return this.disputes.list(ctx, parse(listDisputesQuery, query));
  }

  @Post()
  @RequirePermission('disputes.comment')
  create(@Ctx() ctx: OrgContext, @Body() body: unknown) {
    return this.disputes.create(ctx, parse(createDisputeSchema, body));
  }

  @Get(':id')
  @RequirePermission('disputes.read')
  get(@Ctx() ctx: OrgContext, @Param('id') id: string) {
    return this.disputes.get(ctx, parse(uuid, id));
  }

  @Post(':id/messages')
  @RequirePermission('disputes.comment')
  comment(@Ctx() ctx: OrgContext, @Param('id') id: string, @Body() body: unknown) {
    return this.disputes.comment(ctx, parse(uuid, id), parse(disputeCommentSchema, body).message);
  }

  @Post(':id/resolve')
  @HttpCode(200)
  @RequirePermission('disputes.resolve')
  resolve(@Ctx() ctx: OrgContext, @Param('id') id: string, @Body() body: unknown) {
    return this.disputes.resolve(ctx, parse(uuid, id), parse(resolveDisputeSchema, body));
  }
}
