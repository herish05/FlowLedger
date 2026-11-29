import { Body, Controller, Get, HttpCode, Param, Post, Res, StreamableFile } from '@nestjs/common';
import { uuid } from '@flowledger/contracts';
import type { Response } from 'express';
import { z } from 'zod';
import { Ctx, parse, RequirePermission, type OrgContext } from '../../common/request-context';
import { DataService } from './data.service';

const eraseSchema = z.object({
  reason: z.string().trim().min(5, 'Say why (e.g. "customer asked to delete their details")').max(300),
  confirmName: z.string().trim().min(1).max(160),
});
export const customerEraseSchema = eraseSchema;

@Controller('orgs/:orgId')
export class DataController {
  constructor(private readonly data: DataService) {}

  @Get('export')
  @RequirePermission('settings.manage')
  manifest(@Ctx() ctx: OrgContext) {
    return this.data.manifest(ctx);
  }

  @Get('export/:dataset')
  @RequirePermission('settings.manage')
  async dataset(@Ctx() ctx: OrgContext, @Param('dataset') dataset: string, @Res({ passthrough: true }) res: Response) {
    const { filename, csv } = await this.data.exportCsv(ctx, dataset.replace(/\.csv$/, ''));
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${filename}"`, 'Cache-Control': 'private, no-store' });
    // BOM so Excel opens Hindi/Punjabi text correctly.
    return new StreamableFile(Buffer.from(`﻿${csv}`, 'utf8'));
  }

  @Post('customers/:id/erase')
  @HttpCode(200)
  @RequirePermission('settings.manage')
  erase(@Ctx() ctx: OrgContext, @Param('id') id: string, @Body() body: unknown) {
    return this.data.eraseCustomer(ctx, parse(uuid, id), parse(eraseSchema, body));
  }
}
