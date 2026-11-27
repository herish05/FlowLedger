import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res, StreamableFile } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { createStatementSchema, listStatementsQuery, publicStatementQuerySchema, shareStatementSchema, uuid } from '@flowledger/contracts';
import type { Response } from 'express';
import { Ctx, parse, Public, RequirePermission, type FlRequest, type OrgContext } from '../../common/request-context';
import { StatementsService } from './statements.service';

function pdfResponse(res: Response, file: { filename: string; data: Buffer }) {
  res.set({
    'Content-Type': 'application/pdf',
    'Content-Disposition': `attachment; filename="${file.filename.replace(/[^A-Za-z0-9._-]/g, '_')}"`,
    'Cache-Control': 'no-store',
  });
  return new StreamableFile(file.data);
}

@Controller('orgs/:orgId')
export class StatementsController {
  constructor(private readonly statements: StatementsService) {}

  @Post('customers/:customerId/statements')
  @RequirePermission('customers.write')
  create(@Ctx() ctx: OrgContext, @Param('customerId') customerId: string, @Body() body: unknown) {
    return this.statements.create(ctx, parse(uuid, customerId), parse(createStatementSchema, body));
  }

  @Get('statements')
  @RequirePermission('udhaar.read')
  list(@Ctx() ctx: OrgContext, @Query() query: unknown) {
    return this.statements.list(ctx, parse(listStatementsQuery, query));
  }

  @Get('statements/:id')
  @RequirePermission('udhaar.read')
  get(@Ctx() ctx: OrgContext, @Param('id') id: string) {
    return this.statements.get(ctx, parse(uuid, id));
  }

  @Get('statements/:id/pdf')
  @RequirePermission('udhaar.read')
  async pdf(@Ctx() ctx: OrgContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return pdfResponse(res, await this.statements.pdf(ctx, parse(uuid, id)));
  }

  @Post('statements/:id/share')
  @RequirePermission('customers.write')
  share(@Ctx() ctx: OrgContext, @Param('id') id: string, @Body() body: unknown) {
    return this.statements.share(ctx, parse(uuid, id), parse(shareStatementSchema, body ?? {}));
  }

  @Post('statements/:id/revoke-links')
  @HttpCode(200)
  @RequirePermission('customers.write')
  revoke(@Ctx() ctx: OrgContext, @Param('id') id: string) {
    return this.statements.revokeLinks(ctx, parse(uuid, id));
  }
}

/** Customer access to one statement via an expiring, revocable link. */
@Controller('public/statements')
export class PublicStatementsController {
  constructor(private readonly statements: StatementsService) {}

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Get(':token')
  view(@Param('token') token: string) {
    return this.statements.publicView(token);
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Get(':token/pdf')
  async pdf(@Param('token') token: string, @Res({ passthrough: true }) res: Response) {
    return pdfResponse(res, await this.statements.publicPdf(token));
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post(':token/query')
  @HttpCode(200)
  query(@Param('token') token: string, @Body() body: unknown, @Req() req: FlRequest) {
    return this.statements.publicQuery(token, parse(publicStatementQuerySchema, body), req.ipHash ?? null);
  }
}
