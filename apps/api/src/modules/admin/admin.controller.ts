import { Body, Controller, Get, HttpCode, Param, Patch, Post, Put, Query, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import {
  abuseReportSchema,
  abuseResolveSchema,
  adminOrgStatusSchema,
  adminPlanSchema,
  adminSearchQuery,
  adminSupportRequestSchema,
  adminUserStatusSchema,
  featureFlagKey,
  featureFlagSchema,
  platformSettingSchema,
  supportDecisionSchema,
  uuid,
} from '@flowledger/contracts';
import { Ctx, parse, RequirePermission, type OrgContext } from '../../common/request-context';
import { CurrentAdmin, PlatformAdminGuard, SuperAdminOnly, type PlatformAdmin } from './admin.guard';
import { AdminService, OrgPlatformService } from './admin.service';

/** Internal platform administration. Metadata and counts only; business records need an owner-approved grant. */
@Controller('admin')
@UseGuards(PlatformAdminGuard)
export class AdminController {
  constructor(private readonly admin: AdminService) {}

  @Get('me')
  me(@CurrentAdmin() a: PlatformAdmin) {
    return { userId: a.userId, role: a.role };
  }

  @Get('orgs')
  orgs(@Query() q: unknown) {
    return this.admin.orgs(parse(adminSearchQuery, q));
  }

  @Post('orgs/:orgId/status')
  @HttpCode(200)
  @SuperAdminOnly()
  orgStatus(@CurrentAdmin() a: PlatformAdmin, @Param('orgId') orgId: string, @Body() body: unknown) {
    const input = parse(adminOrgStatusSchema, body);
    return this.admin.setOrgStatus(a, parse(uuid, orgId), input.status, input.reason);
  }

  @Get('plans')
  plans() {
    return this.admin.plans();
  }

  @Put('orgs/:orgId/subscription')
  @SuperAdminOnly()
  subscription(@CurrentAdmin() a: PlatformAdmin, @Param('orgId') orgId: string, @Body() body: unknown) {
    return this.admin.setPlan(a, parse(uuid, orgId), parse(adminPlanSchema, body));
  }

  @Get('users')
  users(@Query() q: unknown) {
    return this.admin.users(parse(adminSearchQuery, q));
  }

  @Post('users/:userId/status')
  @HttpCode(200)
  @SuperAdminOnly()
  userStatus(@CurrentAdmin() a: PlatformAdmin, @Param('userId') userId: string, @Body() body: unknown) {
    const input = parse(adminUserStatusSchema, body);
    return this.admin.setUserStatus(a, parse(uuid, userId), input.status, input.reason);
  }

  @Get('usage')
  usage(@Query('days') days: string | undefined) {
    return this.admin.usage(parse(z.coerce.number().int().min(1).max(90).default(30), days));
  }

  @Get('health')
  health() {
    return this.admin.health();
  }

  @Get('feature-flags')
  flags() {
    return this.admin.flags();
  }

  @Put('feature-flags/:key')
  @SuperAdminOnly()
  putFlag(@CurrentAdmin() a: PlatformAdmin, @Param('key') key: string, @Body() body: unknown) {
    return this.admin.upsertFlag(a, parse(featureFlagKey, key), parse(featureFlagSchema, body));
  }

  @Get('settings')
  settings() {
    return this.admin.settings();
  }

  @Put('settings/:key')
  @SuperAdminOnly()
  putSetting(@CurrentAdmin() a: PlatformAdmin, @Param('key') key: string, @Body() body: unknown) {
    return this.admin.putSetting(a, parse(featureFlagKey, key), parse(platformSettingSchema, body).value);
  }

  @Get('abuse-reports')
  abuse(@Query('status') status: string | undefined) {
    return this.admin.abuseReports(parse(z.enum(['open', 'reviewing', 'resolved', 'dismissed']).optional(), status));
  }

  @Post('abuse-reports/:id')
  @HttpCode(200)
  resolveAbuse(@CurrentAdmin() a: PlatformAdmin, @Param('id') id: string, @Body() body: unknown) {
    return this.admin.resolveAbuse(a, parse(uuid, id), parse(abuseResolveSchema, body));
  }

  @Post('support-access')
  requestSupport(@CurrentAdmin() a: PlatformAdmin, @Body() body: unknown) {
    return this.admin.requestSupport(a, parse(adminSupportRequestSchema, body));
  }

  @Get('support-access')
  myGrants(@CurrentAdmin() a: PlatformAdmin) {
    return this.admin.myGrants(a);
  }

  @Get('support-access/:id/overview')
  supportOverview(@CurrentAdmin() a: PlatformAdmin, @Param('id') id: string) {
    return this.admin.supportOverview(a, parse(uuid, id));
  }

  @Get('audit')
  audit() {
    return this.admin.platformAudit();
  }
}

/** Business-side: support access decisions, feature flags, plan and abuse reports. */
@Controller('orgs/:orgId')
export class OrgPlatformController {
  constructor(private readonly platform: OrgPlatformService) {}

  @Get('support-access')
  @RequirePermission('team.manage')
  grants(@Ctx() ctx: OrgContext) {
    return this.platform.grants(ctx);
  }

  @Post('support-access/:id/approve')
  @HttpCode(200)
  @RequirePermission('team.manage')
  approve(@Ctx() ctx: OrgContext, @Param('id') id: string, @Body() body: unknown) {
    return this.platform.decide(ctx, parse(uuid, id), 'approve', parse(supportDecisionSchema, body ?? {}).hours);
  }

  @Post('support-access/:id/deny')
  @HttpCode(200)
  @RequirePermission('team.manage')
  deny(@Ctx() ctx: OrgContext, @Param('id') id: string) {
    return this.platform.decide(ctx, parse(uuid, id), 'deny');
  }

  @Post('support-access/:id/revoke')
  @HttpCode(200)
  @RequirePermission('team.manage')
  revoke(@Ctx() ctx: OrgContext, @Param('id') id: string) {
    return this.platform.decide(ctx, parse(uuid, id), 'revoke');
  }

  @Get('features')
  @RequirePermission('customers.read')
  features(@Ctx() ctx: OrgContext) {
    return this.platform.features(ctx);
  }

  @Get('subscription')
  @RequirePermission('settings.manage')
  subscription(@Ctx() ctx: OrgContext) {
    return this.platform.subscription(ctx);
  }

  @Post('abuse-reports')
  @HttpCode(201)
  @RequirePermission('customers.read')
  report(@Ctx() ctx: OrgContext, @Body() body: unknown) {
    const input = parse(abuseReportSchema, body);
    return this.platform.reportAbuseByUser(ctx, input);
  }
}
