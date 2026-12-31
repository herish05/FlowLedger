import { Body, Controller, Get, Headers, HttpCode, Param, Patch, Post, Put, Query, Res } from '@nestjs/common';
import {
  createCustomerSchema,
  customerReminderSettingsSchema,
  creditLimitsSchema,
  listCustomersQuery,
  updateCustomerSchema,
  uuid,
} from '@flowledger/contracts';
import type { Response } from 'express';
import { markReplay, requireIdempotencyKey } from '../../common/idempotency';
import { Ctx, parse, RequirePermission, type OrgContext } from '../../common/request-context';
import { CustomersService } from './customers.service';

@Controller('orgs/:orgId/customers')
export class CustomersController {
  constructor(private readonly customers: CustomersService) {}

  @Get()
  @RequirePermission('customers.read')
  list(@Ctx() ctx: OrgContext, @Query() query: unknown) {
    return this.customers.list(ctx, parse(listCustomersQuery, query));
  }

  @Post()
  @RequirePermission('customers.write')
  async create(@Ctx() ctx: OrgContext, @Body() body: unknown, @Headers('idempotency-key') key: string | undefined, @Res({ passthrough: true }) res: Response) {
    return markReplay(res, await this.customers.create(ctx, parse(createCustomerSchema, body), requireIdempotencyKey(key)));
  }

  @Get(':id')
  @RequirePermission('customers.read')
  detail(@Ctx() ctx: OrgContext, @Param('id') id: string) {
    return this.customers.detail(ctx, parse(uuid, id));
  }

  @Patch(':id')
  @RequirePermission('customers.write')
  update(@Ctx() ctx: OrgContext, @Param('id') id: string, @Body() body: unknown) {
    return this.customers.update(ctx, parse(uuid, id), parse(updateCustomerSchema, body));
  }

  @Put(':id/credit-limits')
  @RequirePermission('customers.manage_credit')
  setLimits(@Ctx() ctx: OrgContext, @Param('id') id: string, @Body() body: unknown) {
    return this.customers.setCreditLimits(ctx, parse(uuid, id), parse(creditLimitsSchema, body));
  }

  @Get(':id/credit')
  @RequirePermission('customers.read')
  credit(@Ctx() ctx: OrgContext, @Param('id') id: string) {
    return this.customers.creditOverview(ctx, parse(uuid, id));
  }

  @Put(':id/reminder-settings')
  @RequirePermission('customers.write')
  reminderSettings(@Ctx() ctx: OrgContext, @Param('id') id: string, @Body() body: unknown) {
    return this.customers.reminderSettings(ctx, parse(uuid, id), parse(customerReminderSettingsSchema, body));
  }

  @Post(':id/archive')
  @HttpCode(200)
  @RequirePermission('customers.write')
  archive(@Ctx() ctx: OrgContext, @Param('id') id: string) {
    return this.customers.archive(ctx, parse(uuid, id));
  }

  @Get(':id/statement')
  @RequirePermission('udhaar.read')
  statement(@Ctx() ctx: OrgContext, @Param('id') id: string) {
    return this.customers.statement(ctx, parse(uuid, id));
  }

  @Get(':id/notifications')
  @RequirePermission('customers.read')
  notifications(@Ctx() ctx: OrgContext, @Param('id') id: string) {
    return this.customers.notifications(ctx, parse(uuid, id));
  }
}
