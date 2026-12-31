import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { Permission } from '@flowledger/contracts';
import { addDays, diffDays, matchCustomers, nameKey } from '@flowledger/domain';
import { DbService } from '../../common/db';
import type { OrgContext } from '../../common/request-context';
import { CashflowService } from '../cashflow/cashflow.service';
import { PayablesService } from '../payables/payables.service';
import { PromisesService } from '../promises/promises.service';
import { ReportsService } from '../reports/reports.service';
import { LedgerService } from '../udhaar/ledger.service';

/** JSON-schema property types the tools use. */
type Schema = { type: 'object'; properties: Record<string, unknown>; required?: string[]; additionalProperties: false };

export interface AssistantTool {
  name: string;
  description: string;
  inputSchema: Schema;
  permission: Permission;
  run(ctx: OrgContext, input: Record<string, unknown>): Promise<Record<string, unknown>>;
}

const dateProp = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Local date YYYY-MM-DD' };
const limitProp = { type: 'integer', minimum: 1, maximum: 20, description: 'How many to return (default 5)' };
const clampLimit = (v: unknown) => Math.min(20, Math.max(1, Number.isInteger(v) ? (v as number) : 5));

/**
 * Read-only, tenant-scoped tools. Every tool runs inside the caller's RLS context and checks the caller's
 * own permission, so the assistant can never see more than the person asking. There are no write tools.
 */
@Injectable()
export class AssistantTools {
  readonly all: AssistantTool[];

  constructor(
    private readonly db: DbService,
    private readonly ledger: LedgerService,
    private readonly reports: ReportsService,
    private readonly promises: PromisesService,
    private readonly cashflow: CashflowService,
    private readonly payables: PayablesService,
  ) {
    const today = (ctx: OrgContext) => this.ledger.today(ctx);
    const range = (ctx: OrgContext, input: Record<string, unknown>) => {
      const to = typeof input.to === 'string' ? input.to : today(ctx);
      const from = typeof input.from === 'string' ? input.from : `${to.slice(0, 7)}-01`;
      return this.reports.range(ctx, { from, to });
    };

    this.all = [
      {
        name: 'receivables_summary',
        description: 'Total money customers owe the shop right now: outstanding, overdue, not yet due, advances, and how many customers owe.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        permission: 'reports.read',
        run: async (ctx) => {
          const a = await this.reports.receivablesAging(ctx);
          const t = a.totals;
          return {
            asOf: a.asOf,
            outstandingPaise: t.totalPaise,
            notYetDuePaise: t.currentPaise,
            overduePaise: t.totalPaise - t.currentPaise,
            overdueOver60DaysPaise: t.d61to90Paise + t.over90Paise,
            advancesHeldPaise: t.advancesPaise,
            customersWithBalance: t.customersWithBalance,
          };
        },
      },
      {
        name: 'overdue_customers',
        description: 'Customers with overdue balances, most urgent first, with the overdue amount, oldest due date and the reasons for the priority.',
        inputSchema: { type: 'object', properties: { limit: limitProp }, additionalProperties: false },
        permission: 'reports.read',
        run: async (ctx, input) => {
          const a = await this.reports.receivablesAging(ctx);
          const rows = a.customers
            .map((c) => ({ ...c, overduePaise: c.totalPaise - c.currentPaise }))
            .filter((c) => c.overduePaise > 0)
            .sort((x, y) => y.priorityScore - x.priorityScore || y.overduePaise - x.overduePaise);
          return {
            asOf: a.asOf,
            count: rows.length,
            customers: rows.slice(0, clampLimit(input.limit)).map((c) => ({
              customerName: c.customerName,
              overduePaise: c.overduePaise,
              totalOwedPaise: c.totalPaise,
              oldestDueDate: c.oldestDueDate,
              daysOverdue: c.oldestDueDate ? diffDays(c.oldestDueDate, a.asOf) : 0,
              priorityReasons: c.priorityReasons,
            })),
          };
        },
      },
      {
        name: 'top_outstanding',
        description: 'Customers with the highest outstanding balances, with their share of all receivables.',
        inputSchema: { type: 'object', properties: { limit: limitProp }, additionalProperties: false },
        permission: 'reports.read',
        run: async (ctx, input) => {
          const a = await this.reports.receivablesAging(ctx);
          const rows = [...a.customers].sort((x, y) => y.totalPaise - x.totalPaise).slice(0, clampLimit(input.limit));
          return {
            asOf: a.asOf,
            totalOutstandingPaise: a.totals.totalPaise,
            customers: rows.map((c) => ({
              customerName: c.customerName,
              balancePaise: c.totalPaise,
              overduePaise: c.totalPaise - c.currentPaise,
              sharePct: a.totals.totalPaise ? Math.round((c.totalPaise * 1000) / a.totals.totalPaise) / 10 : 0,
            })),
          };
        },
      },
      {
        name: 'promises_due',
        description: 'Payment promises (commitments) due on a date (default today), and earlier promises still unpaid.',
        inputSchema: { type: 'object', properties: { date: dateProp }, additionalProperties: false },
        permission: 'promises.read',
        run: async (ctx, input) => {
          const date = typeof input.date === 'string' ? input.date : today(ctx);
          const list = await this.promises.list(ctx, { page: 1, pageSize: 100, status: 'upcoming', dueOnOrBefore: date });
          const shape = (p: (typeof list.items)[number]) => ({
            customerName: p.customerName,
            promisedPaise: p.promisedAmountPaise,
            paidTowardsPaise: p.paidTowardsPaise,
            promisedDate: p.promisedDate,
          });
          return {
            date,
            dueOnDate: list.items.filter((p) => p.promisedDate === date).map(shape),
            earlierStillOpen: list.items.filter((p) => p.promisedDate < date).map(shape),
          };
        },
      },
      {
        name: 'expected_collections',
        description:
          'Money expected to come in over the next N days (1-90): customer dues falling due and promised payments. A forecast, not money received. Overdue amounts are reported separately, not counted.',
        inputSchema: { type: 'object', properties: { days: { type: 'integer', minimum: 1, maximum: 90 } }, additionalProperties: false },
        permission: 'cashflow.read',
        run: async (ctx, input) => {
          const days = Math.min(90, Math.max(1, Number.isInteger(input.days) ? (input.days as number) : 7));
          const f = await this.cashflow.forecast(ctx, days);
          return {
            from: f.startDate,
            to: f.endDate,
            expectedInPaise: f.totalExpectedInPaise,
            expectedInBySource: f.bySource.filter((s) => s.inPaise > 0).map((s) => ({ label: s.label, amountPaise: s.inPaise })),
            overdueReceivablesNotCountedPaise: f.excluded.overdueReceivablesPaise,
            largestExpected: f.upcoming
              .filter((u) => u.direction === 'in')
              .sort((a, b) => b.amountPaise - a.amountPaise)
              .slice(0, 5)
              .map((u) => ({ date: u.date, label: u.label, amountPaise: u.amountPaise })),
            assumptions: f.assumptions,
          };
        },
      },
      {
        name: 'collections',
        description: 'Money actually received from customers between two dates (default this month), by payment method. Credit notes are not collections.',
        inputSchema: { type: 'object', properties: { from: dateProp, to: dateProp }, additionalProperties: false },
        permission: 'reports.read',
        run: async (ctx, input) => {
          const r = await this.reports.collections(ctx, range(ctx, input));
          return { from: r.from, to: r.to, collectedPaise: r.totalPaise, payments: r.byMethod.reduce((n, m) => n + m.count, 0), byMethod: r.byMethod };
        },
      },
      {
        name: 'supplier_dues',
        description: 'What the shop owes suppliers: overdue bills and bills falling due in the next N days (default 14).',
        inputSchema: { type: 'object', properties: { days: { type: 'integer', minimum: 1, maximum: 90 } }, additionalProperties: false },
        permission: 'payables.read',
        run: async (ctx, input) => {
          const days = Math.min(90, Math.max(1, Number.isInteger(input.days) ? (input.days as number) : 14));
          const s = await this.payables.summary(ctx);
          const until = addDays(s.today, days);
          const upcoming = s.upcoming.filter((u) => u.dueDate <= until);
          return {
            today: s.today,
            totalPayablePaise: s.totalPayablePaise,
            overduePaise: s.overduePaise,
            dueWithinDays: days,
            dueWithinPeriodPaise: upcoming.filter((u) => u.dueDate >= s.today).reduce((n, u) => n + u.openPaise, 0),
            bills: upcoming.slice(0, 10).map((u) => ({ supplierName: u.supplierName, reference: u.reference, dueDate: u.dueDate, openPaise: u.openPaise })),
          };
        },
      },
      {
        name: 'cash_movement',
        description:
          'Actual cash and bank movement for the last 30 days compared with the 30 days before: money in and out by source. Use it to explain why cash went up or down.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        permission: 'cashflow.read',
        run: async (ctx) => {
          const end = today(ctx);
          const cur = await this.cashflow.actual(ctx, addDays(end, -29), end);
          const prev = await this.cashflow.actual(ctx, addDays(end, -59), addDays(end, -30));
          const bySource = (r: typeof cur) => r.bySource.map((s) => ({ label: s.label, inPaise: s.inflowPaise, outPaise: s.outflowPaise }));
          return {
            openingBalanceSet: cur.openingBalanceSet,
            last30Days: { from: cur.from, to: cur.to, openingPaise: cur.openingPaise, closingPaise: cur.closingPaise, inPaise: cur.totalInflowPaise, outPaise: cur.totalOutflowPaise, bySource: bySource(cur) },
            previous30Days: { from: prev.from, to: prev.to, inPaise: prev.totalInflowPaise, outPaise: prev.totalOutflowPaise, bySource: bySource(prev) },
          };
        },
      },
      {
        name: 'sales_summary',
        description: 'Invoiced sales between two dates (default this month): net sales, invoices, cash vs credit, and gross profit only when cost data is complete.',
        inputSchema: { type: 'object', properties: { from: dateProp, to: dateProp }, additionalProperties: false },
        permission: 'reports.read',
        run: async (ctx, input) => {
          const a = await this.reports.analytics(ctx, range(ctx, input));
          return { from: a.from, to: a.to, ...a.sales, grossProfit: a.grossProfit, notes: a.notes };
        },
      },
      {
        name: 'customer_balance',
        description: "One customer's balance by name (any script: English, Hindi or Punjabi): what they owe, overdue amount and last payment. Returns candidates if the name is ambiguous.",
        inputSchema: { type: 'object', properties: { name: { type: 'string', minLength: 2, maxLength: 80 } }, required: ['name'], additionalProperties: false },
        permission: 'customers.read',
        run: async (ctx, input) => this.customerBalance(ctx, String(input.name ?? '')),
      },
    ];
  }

  get(name: string): AssistantTool | undefined {
    return this.all.find((t) => t.name === name);
  }

  /** Run a tool for this user, refusing (not throwing) when they lack its permission. */
  async run(ctx: OrgContext, name: string, input: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const tool = this.get(name);
    if (!tool) return { error: `Unknown tool ${name}` };
    if (!ctx.permissions.has(tool.permission)) {
      return { error: 'not_permitted', message: `Your role cannot see this information (${tool.permission}).` };
    }
    return tool.run(ctx, input);
  }

  /**
   * Customers named in a free-text question ("how much does Rahul owe?", "राहुल का बकाया"): every word of
   * the customer's name appears in the question, or their first name does and no other customer shares it.
   */
  async customersNamedIn(ctx: OrgContext, question: string): Promise<{ id: string; name: string }[]> {
    const words = new Set(nameKey(question).split(' '));
    const list = await this.activeCustomers(ctx);
    const keyed = list.map((c) => ({ ...c, tokens: nameKey(c.name).split(' ').filter(Boolean) }));
    const full = keyed.filter((c) => c.tokens.length && c.tokens.every((t) => words.has(t)));
    if (full.length) {
      // Prefer the longest names ("Rahul Sharma" over "Rahul") when several match.
      const longest = Math.max(...full.map((c) => c.tokens.length));
      return full.filter((c) => c.tokens.length === longest).map(({ id, name }) => ({ id, name }));
    }
    const byFirst = keyed.filter((c) => c.tokens[0] && c.tokens[0].length >= 3 && words.has(c.tokens[0]));
    return byFirst.map(({ id, name }) => ({ id, name }));
  }

  private activeCustomers(ctx: OrgContext) {
    return this.db.tx(ctx, async (tx) =>
      (await tx.execute<{ id: string; name: string }>(sql`select id, name from customers where org_id = ${ctx.orgId} and archived_at is null`)).rows,
    );
  }

  private async customerBalance(ctx: OrgContext, name: string): Promise<Record<string, unknown>> {
    const list = await this.activeCustomers(ctx);
    const m = matchCustomers(name, list);
    if (!m.matches.length) return { found: false, message: `No customer matches "${name}".` };
    if (m.requiresSelection) {
      return { found: false, ambiguous: true, candidates: m.matches.slice(0, 5).map((c) => c.name), message: 'More than one customer could match. Ask which one.' };
    }
    const id = m.selectedId!;
    const today = this.ledger.today(ctx);
    return this.db.tx(ctx, async (tx) => {
      const [row] = (
        await tx.execute<Record<string, string | null>>(sql`
          select c.name,
            coalesce((select sum(case when kind = 'reversal' then -amount_paise else amount_paise end) from credit_transactions where customer_id = c.id), 0)
            - coalesce((select sum(amount_paise) from payments where customer_id = c.id and verification_status = 'verified'), 0) as balance,
            coalesce((select sum(ct.amount_paise - coalesce((select sum(pa.amount_paise) from payment_allocations pa
              where pa.credit_transaction_id = ct.id and pa.voided_at is null), 0))
              from credit_transactions ct where ct.customer_id = c.id and ct.status = 'posted' and ct.kind in ('udhaar', 'opening_balance')
                and ct.due_date < ${today}), 0) as overdue,
            (select max(payment_date)::text from payments where customer_id = c.id and verification_status = 'verified' and reversed_at is null and method not in ('credit_note', 'waiver')) as last_payment,
            (select amount_paise from payments where customer_id = c.id and verification_status = 'verified' and reversed_at is null and method not in ('credit_note', 'waiver')
              order by payment_date desc, created_at desc limit 1) as last_payment_amount
          from customers c where c.id = ${id}`)
      ).rows;
      const balance = Number(row?.balance ?? 0);
      return {
        found: true,
        customerName: row?.name,
        balancePaise: balance,
        owesShop: balance > 0,
        overduePaise: Number(row?.overdue ?? 0),
        lastPaymentDate: row?.last_payment ?? null,
        lastPaymentPaise: row?.last_payment_amount ? Number(row.last_payment_amount) : null,
      };
    });
  }
}

