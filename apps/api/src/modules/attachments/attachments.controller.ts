import { Controller, Delete, Get, Headers, HttpCode, Param, Post, Req, Res, StreamableFile } from '@nestjs/common';
import { uuid } from '@flowledger/contracts';
import { ATTACHMENT_ENTITY_TYPES } from '@flowledger/database';
import type { Response } from 'express';
import { z } from 'zod';
import { Ctx, parse, RequirePermission, type FlRequest, type OrgContext } from '../../common/request-context';
import { AttachmentsService } from './attachments.service';

const entityType = z.enum(ATTACHMENT_ENTITY_TYPES);

/**
 * Bills, invoices and receipts attached to records. The route needs a basic read permission; the service
 * then checks the record type's own read/write permission (e.g. payables.create for supplier bills).
 */
@Controller('orgs/:orgId/attachments')
export class AttachmentsController {
  constructor(private readonly attachments: AttachmentsService) {}

  // Declared first: 'file/:id' must not be captured by ':entityType/:entityId'.

  @Get('file/:id')
  @RequirePermission('customers.read')
  async download(@Ctx() ctx: OrgContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    const { meta, data } = await this.attachments.download(ctx, parse(uuid, id));
    res.set({
      'Content-Type': meta.contentType,
      // Always a download, never rendered in the app's origin; the CSP sandbox blocks scripts in PDFs/SVG-like content.
      'Content-Disposition': `attachment; filename="${meta.fileName.replace(/[^A-Za-z0-9._-]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(meta.fileName)}`,
      'Content-Security-Policy': "sandbox; default-src 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    });
    return new StreamableFile(data);
  }

  /** Read a supplier bill into a draft for review (never records anything). */
  @Post('file/:id/extract')
  @HttpCode(200)
  @RequirePermission('customers.read')
  extract(@Ctx() ctx: OrgContext, @Param('id') id: string) {
    return this.attachments.extract(ctx, parse(uuid, id));
  }

  @Delete('file/:id')
  @HttpCode(200)
  @RequirePermission('customers.read')
  remove(@Ctx() ctx: OrgContext, @Param('id') id: string) {
    return this.attachments.remove(ctx, parse(uuid, id));
  }

  @Get(':entityType/:entityId')
  @RequirePermission('customers.read')
  list(@Ctx() ctx: OrgContext, @Param('entityType') type: string, @Param('entityId') id: string) {
    return this.attachments.list(ctx, parse(entityType, type), parse(uuid, id));
  }

  /** Body: the raw file (application/pdf, image/jpeg, image/png or image/webp), at most 5 MB. Name in X-File-Name. */
  @Post(':entityType/:entityId')
  @RequirePermission('customers.read')
  upload(@Ctx() ctx: OrgContext, @Param('entityType') type: string, @Param('entityId') id: string, @Req() req: FlRequest, @Headers('x-file-name') name: string | undefined) {
    const body = Buffer.isBuffer(req.body) ? (req.body as Buffer) : undefined;
    return this.attachments.upload(ctx, parse(entityType, type), parse(uuid, id), body, name);
  }


}
