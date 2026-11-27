import { Body, Controller, Get, Put, Query } from '@nestjs/common';
import { cashActualQuery, cashForecastQuery, openingCashSchema } from '@flowledger/contracts';
import { Ctx, parse, RequirePermission, type OrgContext } from '../../common/request-context';
import { CashflowService } from './cashflow.service';

@Controller('orgs/:orgId/cashflow')
export class CashflowController {
  constructor(private readonly cashflow: CashflowService) {}

  @Get('opening-balance')
  @RequirePermission('cashflow.read')
  opening(@Ctx() ctx: OrgContext) {
    return this.cashflow.getOpening(ctx).then((o) => ({ openingBalance: o }));
  }

  @Put('opening-balance')
  @RequirePermission('settings.manage')
  setOpening(@Ctx() ctx: OrgContext, @Body() body: unknown) {
    return this.cashflow.setOpening(ctx, parse(openingCashSchema, body));
  }

  @Get('actual')
  @RequirePermission('cashflow.read')
  actual(@Ctx() ctx: OrgContext, @Query() query: unknown) {
    const q = parse(cashActualQuery, query);
    return this.cashflow.actual(ctx, q.from, q.to);
  }

  @Get('forecast')
  @RequirePermission('cashflow.read')
  forecast(@Ctx() ctx: OrgContext, @Query() query: unknown) {
    return this.cashflow.forecast(ctx, parse(cashForecastQuery, query).horizon);
  }
}
