import { Body, Controller, Get, Headers, Param, Patch, Post, Query, Res } from '@nestjs/common';
import {
  createExpenseSchema,
  createRecurringExpenseSchema,
  listExpensesQuery,
  recordRecurringSchema,
  reverseSchema,
  updateRecurringExpenseSchema,
  uuid,
} from '@flowledger/contracts';
import type { Response } from 'express';
import { markReplay, requireIdempotencyKey } from '../../common/idempotency';
import { Ctx, parse, RequirePermission, type OrgContext } from '../../common/request-context';
import { ExpensesService } from './expenses.service';

@Controller('orgs/:orgId/expenses')
export class ExpensesController {
  constructor(private readonly expenses: ExpensesService) {}

  @Get()
  @RequirePermission('expenses.read')
  list(@Ctx() ctx: OrgContext, @Query() query: unknown) {
    return this.expenses.list(ctx, parse(listExpensesQuery, query));
  }

  @Post()
  @RequirePermission('expenses.create')
  async create(@Ctx() ctx: OrgContext, @Body() body: unknown, @Headers('idempotency-key') key: string | undefined, @Res({ passthrough: true }) res: Response) {
    return markReplay(res, await this.expenses.create(ctx, parse(createExpenseSchema, body), requireIdempotencyKey(key)));
  }

  @Get('recurring')
  @RequirePermission('expenses.read')
  listRecurring(@Ctx() ctx: OrgContext) {
    return this.expenses.listRecurring(ctx);
  }

  @Post('recurring')
  @RequirePermission('expenses.correct')
  createRecurring(@Ctx() ctx: OrgContext, @Body() body: unknown) {
    return this.expenses.createRecurring(ctx, parse(createRecurringExpenseSchema, body));
  }

  @Patch('recurring/:id')
  @RequirePermission('expenses.correct')
  updateRecurring(@Ctx() ctx: OrgContext, @Param('id') id: string, @Body() body: unknown) {
    return this.expenses.updateRecurring(ctx, parse(uuid, id), parse(updateRecurringExpenseSchema, body));
  }

  @Post('recurring/:id/record')
  @RequirePermission('expenses.create')
  record(@Ctx() ctx: OrgContext, @Param('id') id: string, @Body() body: unknown) {
    return this.expenses.recordOccurrence(ctx, parse(uuid, id), parse(recordRecurringSchema, body));
  }

  @Get(':id')
  @RequirePermission('expenses.read')
  get(@Ctx() ctx: OrgContext, @Param('id') id: string) {
    return this.expenses.get(ctx, parse(uuid, id));
  }

  @Post(':id/reverse')
  @RequirePermission('expenses.correct')
  reverse(@Ctx() ctx: OrgContext, @Param('id') id: string, @Body() body: unknown) {
    return this.expenses.reverse(ctx, parse(uuid, id), parse(reverseSchema, body).reason);
  }
}
