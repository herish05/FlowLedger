import { Controller, Get } from '@nestjs/common';
import { Ctx, RequirePermission, type OrgContext } from '../../common/request-context';
import { DashboardService } from './dashboard.service';

@Controller('orgs/:orgId/dashboard')
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  @Get()
  @RequirePermission('dashboard.read')
  get(@Ctx() ctx: OrgContext) {
    return this.dashboard.get(ctx);
  }
}
