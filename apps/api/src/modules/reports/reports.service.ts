import { Injectable } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import type {
  BusinessAnalyticsDto,
  CollectionsReportDto,
  GstSummaryDto,
  GstSummaryRow,
  ReceivablesAgingDto,
  SalesReportDto,
  SalesReportRow,
} from '@flowledger/contracts';
import type { TenantTx } from '@flowledger/database';
import {
  addDays,
  collectionPriority,
  collectionRatePct,
  diffDays,
  dsoDays,
  pct,
  type LocalDate,
} from '@flowledger/domain';
import { DbService } from '../../common/db';
import { AppError } from '../../common/errors';
import type { OrgContext } from '../../common/request-context';
import { LedgerService } from '../udhaar/ledger.service';

export type SalesGroup = SalesReportDto['groupBy'];
const MAX_RANGE_DAYS = 400;
const n = (v: unknown) => Number(v ?? 0);

@Injectable()
export class ReportsService {
  constructor(
    private readonly db: DbService,
    private readonly ledger: LedgerService,
  ) {}

  /** Default period: this month to date. Ranges are bounded to keep reports fast. */
  range(ctx: OrgContext, q: { from?: string; to?: string }): { from: LocalDate; to: LocalDate } {
    const today = this.ledger.today(ctx);
    const to = q.to ?? today;
    const from = q.from ?? `${to.slice(0, 7)}-01`;
    if (from > to) throw new AppError('VALIDATION_FAILED', 422, '"from" must be on or before "to"');
    if (diffDays(from, to) > MAX_RANGE_DAYS) throw new AppError('VALIDATION_FAILED', 422, `Choose a period of at most ${MAX_RANGE_DAYS} days`);
    return { from, to };
  }

  // ------------------------------------------------------------------ Sales report

  salesReport(ctx: OrgContext, q: { from?: string; to?: string; groupBy: SalesGroup }): Promise<SalesReportDto> {
    const { from, to } = this.range(ctx, q);
    return this.db.tx(ctx, async (tx) => {
      const rows = await tx.execute<Record<string, string>>(salesReportSql(ctx.orgId, from, to, q.groupBy));
      const out: SalesReportRow[] = rows.rows.map((r) => ({
        key: r.key!,
        label: r.label!,
        invoices: n(r.invoices),
        grossPaise: n(r.gross),
        returnsPaise: n(r.returns),
        netPaise: n(r.gross) - n(r.returns),
        taxPaise: n(r.tax),
        cashPaise: n(r.cash),
        creditPaise: n(r.credit),
      }));
      const totals = out.reduce(
        (t, r) => ({
          invoices: t.invoices + r.invoices,
          grossPaise: t.grossPaise + r.grossPaise,
          returnsPaise: t.returnsPaise + r.returnsPaise,
          netPaise: t.netPaise + r.netPaise,
          taxPaise: t.taxPaise + r.taxPaise,
          cashPaise: t.cashPaise + r.cashPaise,
          creditPaise: t.creditPaise + r.creditPaise,
        }),
        { invoices: 0, grossPaise: 0, returnsPaise: 0, netPaise: 0, taxPaise: 0, cashPaise: 0, creditPaise: 0 },
      );
      return { from, to, groupBy: q.groupBy, rows: out, totals };
    });
  }

  // ------------------------------------------------------------------ GST summary

  gstSummary(ctx: OrgContext, q: { from?: string; to?: string }): Promise<GstSummaryDto> {
    const { from, to } = this.range(ctx, q);
    return this.db.tx(ctx, async (tx) => {
      const sales = await tx.execute<Record<string, string>>(sql`
        select si.gst_rate_bp as rate, sum(si.taxable_paise) as taxable, sum(si.cgst_paise) as cgst, sum(si.sgst_paise) as sgst, sum(si.igst_paise) as igst
        from sale_items si join sales s on s.id = si.sale_id
        where s.org_id = ${ctx.orgId} and s.sale_date between ${from} and ${to}
        group by si.gst_rate_bp order by si.gst_rate_bp`);
      const notes = await tx.execute<Record<string, string>>(sql`
        select si.gst_rate_bp as rate, sum(cni.taxable_paise) as taxable, sum(cni.cgst_paise) as cgst, sum(cni.sgst_paise) as sgst, sum(cni.igst_paise) as igst
        from credit_note_items cni join credit_notes cn on cn.id = cni.credit_note_id join sale_items si on si.id = cni.sale_item_id
        where cn.org_id = ${ctx.orgId} and cn.note_date between ${from} and ${to}
        group by si.gst_rate_bp order by si.gst_rate_bp`);
      const [counts] = (
        await tx.execute<Record<string, string>>(sql`
          select count(*) filter (where buyer_gstin is not null) as b2b, count(*) filter (where buyer_gstin is null) as b2c
          from sales where org_id = ${ctx.orgId} and sale_date between ${from} and ${to}`)
      ).rows;
      const toRow = (r: Record<string, string>): GstSummaryRow => ({
        gstRateBp: n(r.rate),
        taxablePaise: n(r.taxable),
        cgstPaise: n(r.cgst),
        sgstPaise: n(r.sgst),
        igstPaise: n(r.igst),
      });
      const s = sales.rows.map(toRow);
      const c = notes.rows.map(toRow);
      const rates = [...new Set([...s, ...c].map((r) => r.gstRateBp))].sort((a, b) => a - b);
      const net = rates.map((rate) => {
        const a = s.find((r) => r.gstRateBp === rate);
        const b = c.find((r) => r.gstRateBp === rate);
        const d = (k: keyof Omit<GstSummaryRow, 'gstRateBp'>) => (a?.[k] ?? 0) - (b?.[k] ?? 0);
        return { gstRateBp: rate, taxablePaise: d('taxablePaise'), cgstPaise: d('cgstPaise'), sgstPaise: d('sgstPaise'), igstPaise: d('igstPaise') };
      });
      return {
        from,
        to,
        sales: s,
        creditNotes: c,
        net,
        totals: {
          taxablePaise: net.reduce((t, r) => t + r.taxablePaise, 0),
          taxPaise: net.reduce((t, r) => t + r.cgstPaise + r.sgstPaise + r.igstPaise, 0),
        },
        b2bInvoices: n(counts?.b2b),
        b2cInvoices: n(counts?.b2c),
      };
    });
  }

  // ------------------------------------------------------------------ Receivables aging + collection priority

  receivablesAging(ctx: OrgContext): Promise<ReceivablesAgingDto> {
    const today = this.ledger.today(ctx);
    return this.db.tx(ctx, async (tx) => {
      const items = await tx.execute<Record<string, string>>(sql`
        select ct.customer_id, ct.due_date,
               ct.amount_paise - coalesce((select sum(pa.amount_paise) from payment_allocations pa
                 where pa.credit_transaction_id = ct.id and pa.voided_at is null), 0) as open
        from credit_transactions ct join customers c on c.id = ct.customer_id
        where ct.org_id = ${ctx.orgId} and ct.status = 'posted' and ct.kind in ('udhaar', 'opening_balance') and c.archived_at is null`);
      const customers = await tx.execute<Record<string, string | null>>(sql`
        select c.id, c.name, c.phone,
          (coalesce((select sum(case when kind = 'reversal' then -amount_paise else amount_paise end) from credit_transactions where customer_id = c.id), 0)
           - coalesce((select sum(amount_paise) from payments where customer_id = c.id and verification_status = 'verified'), 0)) as balance,
          (select max(payment_date) from payments where customer_id = c.id and verification_status = 'verified' and reversed_at is null and method not in ('credit_note', 'waiver')) as last_payment,
          (select count(*) from payment_promises where customer_id = c.id and status = 'missed') as missed,
          (select count(*) from customer_disputes where customer_id = c.id and status in ('open', 'under_review')) as disputes
        from customers c where c.org_id = ${ctx.orgId} and c.archived_at is null`);

      type Buckets = { currentPaise: number; d1to30Paise: number; d31to60Paise: number; d61to90Paise: number; over90Paise: number; totalPaise: number };
      const empty = (): Buckets => ({ currentPaise: 0, d1to30Paise: 0, d31to60Paise: 0, d61to90Paise: 0, over90Paise: 0, totalPaise: 0 });
      const per = new Map<string, Buckets & { oldestDue: string | null; overdue: number; oldestDays: number }>();
      for (const it of items.rows) {
        const open = n(it.open);
        if (open <= 0) continue;
        const b = per.get(it.customer_id!) ?? { ...empty(), oldestDue: null, overdue: 0, oldestDays: 0 };
        const days = it.due_date ? diffDays(it.due_date, today) : 0;
        if (days <= 0) b.currentPaise += open;
        else if (days <= 30) b.d1to30Paise += open;
        else if (days <= 60) b.d31to60Paise += open;
        else if (days <= 90) b.d61to90Paise += open;
        else b.over90Paise += open;
        if (days > 0) {
          b.overdue += open;
          b.oldestDays = Math.max(b.oldestDays, days);
          if (!b.oldestDue || it.due_date! < b.oldestDue) b.oldestDue = it.due_date!;
        }
        b.totalPaise += open;
        per.set(it.customer_id!, b);
      }

      const totals = { ...empty(), advancesPaise: 0, customersWithBalance: 0 };
      const list: ReceivablesAgingDto['customers'] = [];
      for (const c of customers.rows) {
        const balance = n(c.balance);
        if (balance < 0) totals.advancesPaise += -balance;
        const b = per.get(c.id!);
        if (!b || balance <= 0) continue;
        const lastPayment = c.last_payment as string | null;
        const priority = collectionPriority({
          overduePaise: b.overdue,
          oldestOverdueDays: b.oldestDays,
          missedPromises: n(c.missed),
          openDisputes: n(c.disputes),
          daysSinceLastPayment: lastPayment ? diffDays(lastPayment, today) : null,
          balancePaise: balance,
        });
        list.push({
          customerId: c.id!,
          customerName: c.name!,
          phone: c.phone ?? null,
          currentPaise: b.currentPaise,
          d1to30Paise: b.d1to30Paise,
          d31to60Paise: b.d31to60Paise,
          d61to90Paise: b.d61to90Paise,
          over90Paise: b.over90Paise,
          totalPaise: b.totalPaise,
          oldestDueDate: b.oldestDue,
          lastPaymentDate: lastPayment,
          priorityScore: priority.score,
          priorityReasons: priority.reasons,
        });
        for (const k of ['currentPaise', 'd1to30Paise', 'd31to60Paise', 'd61to90Paise', 'over90Paise', 'totalPaise'] as const) totals[k] += b[k];
        totals.customersWithBalance += 1;
      }
      list.sort((a, b) => b.priorityScore - a.priorityScore || b.totalPaise - a.totalPaise || a.customerName.localeCompare(b.customerName));
      return { asOf: today, totals, customers: list };
    });
  }

  // ------------------------------------------------------------------ Collections

  collections(ctx: OrgContext, q: { from?: string; to?: string }): Promise<CollectionsReportDto> {
    const { from, to } = this.range(ctx, q);
    return this.db.tx(ctx, async (tx) => {
      // Money received less money that went back, each on its own day; only real payments are counted as payments.
      const base = sql`from customer_collections p where p.org_id = ${ctx.orgId} and p.collected_on between ${from} and ${to}`;
      const byMethod = await tx.execute<Record<string, string>>(
        sql`select p.method, sum(p.amount_paise) as amount, count(*) filter (where p.entry = 'payment') as cnt ${base} group by p.method order by sum(p.amount_paise) desc`,
      );
      const byDay = await tx.execute<Record<string, string>>(
        sql`select p.collected_on::text as d, sum(p.amount_paise) as amount, count(*) filter (where p.entry = 'payment') as cnt ${base} group by p.collected_on order by p.collected_on`,
      );
      const recent = await tx.execute<Record<string, string>>(sql`
        select p.source_id as id, p.reference, c.name, p.amount_paise, p.method, p.collected_on::text as d
        from customer_collections p join customers c on c.id = p.customer_id
        where p.org_id = ${ctx.orgId} and p.collected_on between ${from} and ${to}
        order by p.collected_on desc, p.created_at desc limit 25`);
      const methods = byMethod.rows.map((r) => ({ method: r.method!, amountPaise: n(r.amount), count: n(r.cnt) }));
      return {
        from,
        to,
        totalPaise: methods.reduce((t, m) => t + m.amountPaise, 0),
        byMethod: methods,
        byDay: byDay.rows.map((r) => ({ date: r.d!, amountPaise: n(r.amount), count: n(r.cnt) })),
        recent: recent.rows.map((r) => ({
          id: r.id!,
          reference: r.reference!,
          customerName: r.name!,
          amountPaise: n(r.amount_paise),
          method: r.method!,
          paymentDate: r.d!,
        })),
      };
    });
  }

  // ------------------------------------------------------------------ Business analytics

  analytics(ctx: OrgContext, q: { from?: string; to?: string }): Promise<BusinessAnalyticsDto> {
    const { from, to } = this.range(ctx, q);
    const today = this.ledger.today(ctx);
    return this.db.tx(ctx, async (tx) => {
      const one = async (query: SQL) => (await tx.execute<Record<string, string | null>>(query)).rows[0] ?? {};
      const org = ctx.orgId;

      const s = await one(sql`
        select
          coalesce((select sum(total_paise) from sales where org_id = ${org} and sale_date between ${from} and ${to}), 0) as gross,
          coalesce((select count(*) from sales where org_id = ${org} and sale_date between ${from} and ${to}), 0) as invoices,
          coalesce((select sum(total_paise) from sales where org_id = ${org} and sale_date between ${from} and ${to} and payment_mode <> 'credit'), 0) as cash,
          coalesce((select sum(total_paise) from sales where org_id = ${org} and sale_date between ${from} and ${to} and payment_mode = 'credit'), 0) as credit,
          coalesce((select sum(total_paise) from credit_notes where org_id = ${org} and note_date between ${from} and ${to}), 0) as returns,
          coalesce((select sum(total_paise - cgst_paise - sgst_paise - igst_paise) from sales where org_id = ${org} and sale_date between ${from} and ${to}), 0) as ex_tax,
          coalesce((select sum(total_paise - cgst_paise - sgst_paise - igst_paise) from credit_notes where org_id = ${org} and note_date between ${from} and ${to}), 0) as returns_ex_tax,
          (select count(*) from sales where org_id = ${org} and sale_date between ${from} and ${to} and cost_paise is null) as sales_without_cost,
          (select count(*) from credit_notes where org_id = ${org} and note_date between ${from} and ${to} and cost_paise is null) as notes_without_cost,
          coalesce((select sum(cost_paise) from sales where org_id = ${org} and sale_date between ${from} and ${to}), 0) as cost,
          coalesce((select sum(cost_paise) from credit_notes where org_id = ${org} and note_date between ${from} and ${to}), 0) as returns_cost,
          coalesce((select sum(ct.amount_paise) from credit_transactions ct where ct.org_id = ${org} and ct.kind = 'udhaar' and ct.status = 'posted'
            and ct.transaction_date between ${from} and ${to}
            and not exists (select 1 from sales x where x.credit_transaction_id = ct.id)), 0) as udhaar_without_invoice`);

      const daily = await tx.execute<Record<string, string>>(sql`
        select d::date::text as d,
          coalesce((select sum(total_paise) from sales where org_id = ${org} and sale_date = d::date), 0)
          - coalesce((select sum(total_paise) from credit_notes where org_id = ${org} and note_date = d::date), 0) as net
        from generate_series(${from}::date, ${to}::date, interval '1 day') d order by d`);
      const monthFrom = `${addDays(`${to.slice(0, 7)}-01`, -335).slice(0, 7)}-01`;
      const monthly = await tx.execute<Record<string, string>>(sql`
        select to_char(m, 'YYYY-MM') as m,
          coalesce((select sum(total_paise) from sales where org_id = ${org} and date_trunc('month', sale_date) = m), 0)
          - coalesce((select sum(total_paise) from credit_notes where org_id = ${org} and date_trunc('month', note_date) = m), 0) as net
        from generate_series(${monthFrom}::date, ${to}::date, interval '1 month') m order by m`);

      // Receivables: per-customer balances (positive = owed to the shop).
      const balances = await tx.execute<Record<string, string>>(sql`
        select c.id, c.name,
          coalesce((select sum(case when kind = 'reversal' then -amount_paise else amount_paise end) from credit_transactions where customer_id = c.id), 0)
          - coalesce((select sum(amount_paise) from payments where customer_id = c.id and verification_status = 'verified'), 0) as balance
        from customers c where c.org_id = ${org}`);
      const positive = balances.rows.map((r) => ({ id: r.id!, name: r.name!, balance: n(r.balance) })).filter((r) => r.balance > 0);
      const outstanding = positive.reduce((t, r) => t + r.balance, 0);
      const overdue = await one(sql`
        select coalesce(sum(ct.amount_paise - coalesce((select sum(pa.amount_paise) from payment_allocations pa
          where pa.credit_transaction_id = ct.id and pa.voided_at is null), 0)), 0) as overdue
        from credit_transactions ct
        where ct.org_id = ${org} and ct.status = 'posted' and ct.kind in ('udhaar', 'opening_balance') and ct.due_date < ${today}`);

      // Collection rate and DSO (receivables measured from the sub-ledger, as of the period boundaries).
      const arAt = (date: LocalDate) =>
        sql`(coalesce((select sum(case when kind = 'reversal' then -amount_paise else amount_paise end) from credit_transactions
              where org_id = ${org} and transaction_date <= ${date}), 0)
           - coalesce((select sum(amount_paise) from payments where org_id = ${org} and verification_status = 'verified' and payment_date <= ${date}), 0))`;
      const flows = await one(sql`
        select ${arAt(addDays(from, -1))} as opening_ar, ${arAt(to)} as closing_ar,
          coalesce((select sum(amount_paise) from credit_transactions where org_id = ${org} and kind in ('udhaar', 'opening_balance') and status = 'posted'
            and transaction_date between ${from} and ${to}), 0) as credit_given,
          coalesce((select sum(amount_paise) from credit_transactions where org_id = ${org} and kind = 'udhaar' and status = 'posted'
            and transaction_date between ${from} and ${to}), 0) as credit_sales,
          coalesce((select sum(amount_paise) from customer_collections where org_id = ${org}
            and collected_on between ${from} and ${to}), 0) as collected`);

      const ap = await one(sql`
        select
          coalesce(sum(p.amount_paise - coalesce((select sum(a.amount_paise) from supplier_payment_allocations a
            where a.purchase_id = p.id and a.voided_at is null), 0)), 0) as outstanding,
          coalesce(sum(p.amount_paise - coalesce((select sum(a.amount_paise) from supplier_payment_allocations a
            where a.purchase_id = p.id and a.voided_at is null), 0)) filter (where p.due_date <= ${addDays(today, 30)}), 0) as due30
        from purchases p where p.org_id = ${org} and p.status = 'posted' and p.kind = 'bill'`);
      const expenses = await one(sql`
        select coalesce(sum(case when kind = 'reversal' then -amount_paise else amount_paise end), 0) as total
        from expenses where org_id = ${org} and expense_date between ${from} and ${to}`);

      const gross = n(s.gross);
      const returns = n(s.returns);
      const netSales = gross - returns;
      const invoices = n(s.invoices);
      const netExTax = n(s.ex_tax) - n(s.returns_ex_tax);
      const missingCost = n(s.sales_without_cost) + n(s.notes_without_cost);
      const costAvailable = invoices > 0 && missingCost === 0;
      const cost = costAvailable ? n(s.cost) - n(s.returns_cost) : null;
      const top = [...positive].sort((a, b) => b.balance - a.balance).slice(0, 5);
      const periodDays = diffDays(from, to) + 1;

      const notes: string[] = [];
      if (n(s.udhaar_without_invoice) > 0) {
        notes.push(
          `Udhaar entered without an invoice (₹${(n(s.udhaar_without_invoice) / 100).toFixed(2)} in this period) is counted in receivables and collections, but not in sales or profit.`,
        );
      }
      if (!costAvailable && invoices > 0) {
        notes.push('Gross profit is not shown because some sold items have no cost price. Add cost prices to products to see it.');
      }
      notes.push('Sales figures include GST. Gross profit uses sales without GST and the cost price recorded at the time of sale.');

      return {
        from,
        to,
        sales: {
          netPaise: netSales,
          invoices,
          averageInvoicePaise: invoices ? Math.round(gross / invoices) : 0,
          cashPaise: n(s.cash),
          creditPaise: n(s.credit),
        },
        dailySales: daily.rows.map((r) => ({ date: r.d!, netPaise: n(r.net) })),
        monthlySales: monthly.rows.map((r) => ({ month: r.m!, netPaise: n(r.net) })),
        receivables: { outstandingPaise: outstanding, overduePaise: n(overdue.overdue) },
        collectionRatePct: collectionRatePct(n(flows.collected), n(flows.opening_ar), n(flows.credit_given)),
        dsoDays: dsoDays(n(flows.closing_ar), n(flows.credit_sales), periodDays),
        concentration: {
          top5SharePct: outstanding ? pct(top.reduce((t, r) => t + r.balance, 0), outstanding) : null,
          top: top.map((r) => ({ customerId: r.id, customerName: r.name, balancePaise: r.balance, sharePct: pct(r.balance, outstanding) ?? 0 })),
        },
        supplierObligations: { outstandingPaise: n(ap.outstanding), dueNext30DaysPaise: n(ap.due30) },
        expensesPaise: n(expenses.total),
        grossProfit: costAvailable
          ? {
              available: true,
              netSalesExTaxPaise: netExTax,
              costPaise: cost,
              grossProfitPaise: netExTax - cost!,
              marginPct: pct(netExTax - cost!, netExTax),
              reason: null,
            }
          : {
              available: false,
              netSalesExTaxPaise: netExTax,
              costPaise: null,
              grossProfitPaise: null,
              marginPct: null,
              reason: invoices === 0 ? 'No invoices in this period.' : `${missingCost} invoice(s) or return(s) in this period include items without a cost price.`,
            },
        notes,
      };
    });
  }
}

/** One query per grouping; returns are attributed to the credit note's date (when the money went back). */
function salesReportSql(org: string, from: LocalDate, to: LocalDate, groupBy: SalesGroup): SQL {
  if (groupBy === 'product') {
    return sql`
      with x as (
        select coalesce(si.product_id::text, 'item:' || lower(si.name)) as key, min(si.name) as label,
          count(distinct s.id) as invoices, sum(si.total_paise) as gross, 0 as returns,
          sum(si.cgst_paise + si.sgst_paise + si.igst_paise) as tax,
          sum(si.total_paise) filter (where s.payment_mode <> 'credit') as cash,
          sum(si.total_paise) filter (where s.payment_mode = 'credit') as credit
        from sale_items si join sales s on s.id = si.sale_id
        where s.org_id = ${org} and s.sale_date between ${from} and ${to}
        group by 1
        union all
        select coalesce(si.product_id::text, 'item:' || lower(si.name)), min(si.name), 0, 0, sum(cni.total_paise),
          -sum(cni.cgst_paise + cni.sgst_paise + cni.igst_paise), 0, 0
        from credit_note_items cni join credit_notes cn on cn.id = cni.credit_note_id join sale_items si on si.id = cni.sale_item_id
        where cn.org_id = ${org} and cn.note_date between ${from} and ${to}
        group by 1)
      select key, min(label) as label, sum(invoices) as invoices, sum(gross) as gross, sum(returns) as returns, sum(tax) as tax,
        coalesce(sum(cash), 0) as cash, coalesce(sum(credit), 0) as credit
      from x group by key order by sum(gross) - sum(returns) desc, min(label)`;
  }
  const key = {
    day: [sql`s.sale_date::text`, sql`s.sale_date::text`, sql`cn.note_date::text`, sql`cn.note_date::text`],
    month: [sql`to_char(s.sale_date, 'YYYY-MM')`, sql`to_char(s.sale_date, 'YYYY-MM')`, sql`to_char(cn.note_date, 'YYYY-MM')`, sql`to_char(cn.note_date, 'YYYY-MM')`],
    customer: [
      sql`coalesce(s.customer_id::text, 'walk-in')`,
      sql`coalesce(c.name, 'Walk-in customers')`,
      sql`coalesce(s.customer_id::text, 'walk-in')`,
      sql`coalesce(c.name, 'Walk-in customers')`,
    ],
    payment_mode: [sql`s.payment_mode`, sql`s.payment_mode`, sql`s.payment_mode`, sql`s.payment_mode`],
  }[groupBy];
  const order = groupBy === 'customer' ? sql`sum(gross) - sum(returns) desc, min(label)` : sql`key`;
  return sql`
    with x as (
      select ${key[0]} as key, ${key[1]} as label, count(*) as invoices, sum(s.total_paise) as gross, 0 as returns,
        sum(s.cgst_paise + s.sgst_paise + s.igst_paise) as tax,
        sum(s.total_paise) filter (where s.payment_mode <> 'credit') as cash,
        sum(s.total_paise) filter (where s.payment_mode = 'credit') as credit
      from sales s left join customers c on c.id = s.customer_id
      where s.org_id = ${org} and s.sale_date between ${from} and ${to}
      group by 1, 2
      union all
      select ${key[2]}, ${key[3]}, 0, 0, sum(cn.total_paise), -sum(cn.cgst_paise + cn.sgst_paise + cn.igst_paise), 0, 0
      from credit_notes cn join sales s on s.id = cn.sale_id left join customers c on c.id = s.customer_id
      where cn.org_id = ${org} and cn.note_date between ${from} and ${to}
      group by 1, 2)
    select key, min(label) as label, sum(invoices) as invoices, sum(gross) as gross, sum(returns) as returns, sum(tax) as tax,
      coalesce(sum(cash), 0) as cash, coalesce(sum(credit), 0) as credit
    from x group by key order by ${order}`;
}
