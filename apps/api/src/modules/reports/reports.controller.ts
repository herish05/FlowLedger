import { Controller, Get, Query, Res, StreamableFile } from '@nestjs/common';
import { reportFormatQuery, salesReportQuery } from '@flowledger/contracts';
import type { Response } from 'express';
import { Ctx, parse, RequirePermission, type OrgContext } from '../../common/request-context';
import { paiseToRupeesString as rs, toCsv } from '../sales/sales.service';
import { ReportsService } from './reports.service';

function csv(res: Response, name: string, header: string[], rows: (string | number | null)[][]) {
  res.set({
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${name.replace(/[^A-Za-z0-9._-]/g, '_')}.csv"`,
    'Cache-Control': 'private, no-store',
  });
  return new StreamableFile(Buffer.from(toCsv(header, rows), 'utf8'));
}

const rate = (bp: number) => `${bp / 100}%`;

@Controller('orgs/:orgId')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get('reports/sales')
  @RequirePermission('reports.read')
  async sales(@Ctx() ctx: OrgContext, @Query() q: unknown, @Res({ passthrough: true }) res: Response) {
    const query = parse(salesReportQuery, q);
    const r = await this.reports.salesReport(ctx, query);
    if (query.format === 'json') return r;
    return csv(
      res,
      `sales-by-${r.groupBy}-${r.from}-${r.to}`,
      [r.groupBy === 'payment_mode' ? 'Payment mode' : r.groupBy[0]!.toUpperCase() + r.groupBy.slice(1), 'Invoices', 'Gross', 'Returns', 'Net', 'GST', 'Cash/UPI/card', 'Credit'],
      [
        ...r.rows.map((x) => [x.label, x.invoices, rs(x.grossPaise), rs(x.returnsPaise), rs(x.netPaise), rs(x.taxPaise), rs(x.cashPaise), rs(x.creditPaise)]),
        ['Total', r.totals.invoices, rs(r.totals.grossPaise), rs(r.totals.returnsPaise), rs(r.totals.netPaise), rs(r.totals.taxPaise), rs(r.totals.cashPaise), rs(r.totals.creditPaise)],
      ],
    );
  }

  @Get('reports/gst')
  @RequirePermission('reports.read')
  async gst(@Ctx() ctx: OrgContext, @Query() q: unknown, @Res({ passthrough: true }) res: Response) {
    const query = parse(reportFormatQuery, q);
    const r = await this.reports.gstSummary(ctx, query);
    if (query.format === 'json') return r;
    const rows = (label: string, list: typeof r.net) =>
      list.map((x) => [label, rate(x.gstRateBp), rs(x.taxablePaise), rs(x.cgstPaise), rs(x.sgstPaise), rs(x.igstPaise)]);
    return csv(res, `gst-summary-${r.from}-${r.to}`, ['Section', 'Rate', 'Taxable', 'CGST', 'SGST', 'IGST'], [
      ...rows('Sales', r.sales),
      ...rows('Credit notes', r.creditNotes),
      ...rows('Net', r.net),
    ]);
  }

  @Get('reports/receivables-aging')
  @RequirePermission('reports.read')
  async aging(@Ctx() ctx: OrgContext, @Query() q: unknown, @Res({ passthrough: true }) res: Response) {
    const query = parse(reportFormatQuery, q);
    const r = await this.reports.receivablesAging(ctx);
    if (query.format === 'json') return r;
    return csv(
      res,
      `receivables-aging-${r.asOf}`,
      ['Customer', 'Phone', 'Not yet due', '1-30 days', '31-60 days', '61-90 days', 'Over 90 days', 'Total', 'Oldest due', 'Last payment', 'Priority', 'Why'],
      r.customers.map((c) => [
        c.customerName,
        c.phone,
        rs(c.currentPaise),
        rs(c.d1to30Paise),
        rs(c.d31to60Paise),
        rs(c.d61to90Paise),
        rs(c.over90Paise),
        rs(c.totalPaise),
        c.oldestDueDate,
        c.lastPaymentDate,
        c.priorityScore,
        c.priorityReasons.join('; '),
      ]),
    );
  }

  @Get('reports/collections')
  @RequirePermission('reports.read')
  async collections(@Ctx() ctx: OrgContext, @Query() q: unknown, @Res({ passthrough: true }) res: Response) {
    const query = parse(reportFormatQuery, q);
    const r = await this.reports.collections(ctx, query);
    if (query.format === 'json') return r;
    return csv(res, `collections-${r.from}-${r.to}`, ['Date', 'Payments', 'Amount'], r.byDay.map((d) => [d.date, d.count, rs(d.amountPaise)]));
  }

  @Get('analytics')
  @RequirePermission('reports.read')
  analytics(@Ctx() ctx: OrgContext, @Query() q: unknown) {
    return this.reports.analytics(ctx, parse(reportFormatQuery, q));
  }
}
