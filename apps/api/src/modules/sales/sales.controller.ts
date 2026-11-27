import { Body, Controller, Get, Headers, Param, Patch, Post, Query, Res, StreamableFile } from '@nestjs/common';
import {
  createCreditNoteSchema,
  createProductSchema,
  createSaleSchema,
  invoiceSettingsSchema,
  listProductsQuery,
  listSalesQuery,
  paginationQuery,
  updateProductSchema,
  uuid,
  dateRangeQuery,
} from '@flowledger/contracts';
import type { Response } from 'express';
import { requireIdempotencyKey } from '../../common/idempotency';
import { Ctx, parse, RequirePermission, type OrgContext } from '../../common/request-context';
import { renderCreditNotePdf, renderInvoicePdf } from './invoice-pdf';
import { paiseToRupeesString, SalesService, toCsv } from './sales.service';

const fileName = (number: string) => number.replace(/[^A-Za-z0-9-]/g, '-');

function sendFile(res: Response, type: string, filename: string, data: Buffer | string) {
  res.set({
    'Content-Type': type,
    'Content-Disposition': `attachment; filename="${filename}"`,
    'Cache-Control': 'private, no-store',
  });
  return new StreamableFile(typeof data === 'string' ? Buffer.from(data, 'utf8') : data);
}

@Controller('orgs/:orgId')
export class SalesController {
  constructor(private readonly sales: SalesService) {}

  // ---------- Invoice settings
  @Get('sales/settings')
  @RequirePermission('sales.read')
  settings(@Ctx() ctx: OrgContext) {
    return this.sales.settings(ctx);
  }

  @Patch('sales/settings')
  @RequirePermission('settings.manage')
  updateSettings(@Ctx() ctx: OrgContext, @Body() body: unknown) {
    return this.sales.updateSettings(ctx, parse(invoiceSettingsSchema, body));
  }

  // ---------- Products
  @Get('products')
  @RequirePermission('products.read')
  listProducts(@Ctx() ctx: OrgContext, @Query() q: unknown) {
    return this.sales.listProducts(ctx, parse(listProductsQuery, q));
  }

  @Post('products')
  @RequirePermission('products.write')
  createProduct(@Ctx() ctx: OrgContext, @Body() body: unknown) {
    return this.sales.createProduct(ctx, parse(createProductSchema, body));
  }

  @Patch('products/:id')
  @RequirePermission('products.write')
  updateProduct(@Ctx() ctx: OrgContext, @Param('id') id: string, @Body() body: unknown) {
    return this.sales.updateProduct(ctx, parse(uuid, id), parse(updateProductSchema, body));
  }

  // ---------- Sales / invoices
  @Get('sales')
  @RequirePermission('sales.read')
  list(@Ctx() ctx: OrgContext, @Query() q: unknown) {
    return this.sales.list(ctx, parse(listSalesQuery, q));
  }

  /** Requires `Idempotency-Key`. A credit sale also creates the customer's udhaar entry. */
  @Post('sales')
  @RequirePermission('sales.create')
  async create(
    @Ctx() ctx: OrgContext,
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { replayed, ...result } = await this.sales.create(ctx, parse(createSaleSchema, body), requireIdempotencyKey(key));
    if (replayed) res.status(200).setHeader('Idempotent-Replayed', 'true');
    return result;
  }

  @Get('sales/export')
  @RequirePermission('sales.read')
  async export(@Ctx() ctx: OrgContext, @Query() q: unknown, @Res({ passthrough: true }) res: Response) {
    const query = parse(listSalesQuery, q);
    const rows = await this.sales.exportRows(ctx, query);
    const csv = toCsv(
      ['Invoice', 'Date', 'Customer', 'Buyer GSTIN', 'Payment', 'Taxable', 'CGST', 'SGST', 'IGST', 'Round off', 'Total', 'Returned', 'Outstanding', 'Status'],
      rows.map((s) => [
        s.invoiceNumber,
        s.saleDate,
        s.customerName ?? s.buyerName ?? 'Walk-in',
        s.buyerGstin,
        s.paymentMode,
        paiseToRupeesString(s.taxablePaise),
        paiseToRupeesString(s.cgstPaise),
        paiseToRupeesString(s.sgstPaise),
        paiseToRupeesString(s.igstPaise),
        paiseToRupeesString(s.roundOffPaise),
        paiseToRupeesString(s.totalPaise),
        paiseToRupeesString(s.returnedPaise),
        paiseToRupeesString(s.outstandingPaise),
        s.paymentStatus,
      ]),
    );
    return sendFile(res, 'text/csv; charset=utf-8', `sales-${query.from ?? 'all'}-${query.to ?? 'today'}.csv`, csv);
  }

  @Get('sales/:id')
  @RequirePermission('sales.read')
  get(@Ctx() ctx: OrgContext, @Param('id') id: string) {
    return this.sales.get(ctx, parse(uuid, id));
  }

  @Get('sales/:id/pdf')
  @RequirePermission('sales.read')
  async pdf(@Ctx() ctx: OrgContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    const { sale, seller } = await this.sales.pdfData(ctx, parse(uuid, id));
    return sendFile(res, 'application/pdf', `${fileName(sale.invoiceNumber)}.pdf`, await renderInvoicePdf(sale, seller));
  }

  /** Return goods / correct an invoice. Requires `Idempotency-Key`. */
  @Post('sales/:id/credit-notes')
  @RequirePermission('sales.return')
  async createCreditNote(
    @Ctx() ctx: OrgContext,
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { replayed, ...result } = await this.sales.createCreditNote(ctx, parse(uuid, id), parse(createCreditNoteSchema, body), requireIdempotencyKey(key));
    if (replayed) res.status(200).setHeader('Idempotent-Replayed', 'true');
    return result;
  }

  // ---------- Credit notes
  @Get('credit-notes')
  @RequirePermission('sales.read')
  listCreditNotes(@Ctx() ctx: OrgContext, @Query() q: unknown) {
    const page = parse(paginationQuery, q);
    const range = parse(dateRangeQuery, q);
    return this.sales.listCreditNotes(ctx, { ...page, ...range });
  }

  @Get('credit-notes/:id')
  @RequirePermission('sales.read')
  getCreditNote(@Ctx() ctx: OrgContext, @Param('id') id: string) {
    return this.sales.getCreditNote(ctx, parse(uuid, id));
  }

  @Get('credit-notes/:id/pdf')
  @RequirePermission('sales.read')
  async creditNotePdf(@Ctx() ctx: OrgContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    const { note, sale, seller } = await this.sales.creditNotePdfData(ctx, parse(uuid, id));
    return sendFile(res, 'application/pdf', `${fileName(note.noteNumber)}.pdf`, await renderCreditNotePdf(note, sale, seller));
  }
}
