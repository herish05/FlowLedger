import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { addMemberSchema, auditQuery, orgSettingsSchema, uuid } from '@flowledger/contracts';
import { Ctx, parse, RequirePermission, type OrgContext } from '../../common/request-context';
import { OrgsService, updateMemberSchema } from './orgs.service';

@Controller('orgs/:orgId')
export class OrgsController {
  constructor(private readonly orgs: OrgsService) {}

  /** Every role can read basic business settings (name, timezone, today's business date). */
  @Get()
  @RequirePermission('customers.read')
  settings(@Ctx() ctx: OrgContext) {
    return this.orgs.settings(ctx);
  }

  @Patch()
  @RequirePermission('settings.manage')
  update(@Ctx() ctx: OrgContext, @Body() body: unknown) {
    return this.orgs.updateSettings(ctx, parse(orgSettingsSchema, body));
  }

  @Get('members')
  @RequirePermission('team.manage')
  members(@Ctx() ctx: OrgContext) {
    return this.orgs.members(ctx);
  }

  @Post('members')
  @RequirePermission('team.manage')
  addMember(@Ctx() ctx: OrgContext, @Body() body: unknown) {
    return this.orgs.addMember(ctx, parse(addMemberSchema, body));
  }

  @Patch('members/:userId')
  @RequirePermission('team.manage')
  updateMember(@Ctx() ctx: OrgContext, @Param('userId') userId: string, @Body() body: unknown) {
    return this.orgs.updateMember(ctx, parse(uuid, userId), parse(updateMemberSchema, body));
  }

  @Get('audit')
  @RequirePermission('audit.read')
  audit(@Ctx() ctx: OrgContext, @Query() query: unknown) {
    return this.orgs.auditLog(ctx, parse(auditQuery, query));
  }
}
