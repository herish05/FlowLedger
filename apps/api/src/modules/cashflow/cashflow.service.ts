import { Injectable } from '@nestjs/common';
import { and, eq, isNull, sql } from 'drizzle-orm';
import {
  openingCashSchema,
  type CashActualResponse,
  type CashForecastResponse,
  type OpeningCashDto,
} from '@flowledger/contracts';
import { cashOpeningBalances, recurringExpenses, type TenantTx } from '@flowledger/database';
import {
  addDays,
  compareLocalDates,
  formatINR,
  localDateInZone,
  paiseFromDb,
  projectCashFlow,
  type ExpectedFlow,
  type LocalDate,
  type Paise,
} from '@flowledger/domain';
import type { z } from 'zod';
import { AuditService } from '../../common/audit';
import { DbService } from '../../common/db';
import { JournalService, type JournalLineInput } from '../../common/journal';
import type { OrgContext } from '../../common/request-context';
import { recordedPeriodsByRecurring, scheduledBetween } from '../expenses/expenses.service';
import { openBillsForOrg } from '../payables/payables.queries';

const SOURCE_LABELS: Record<string, string> = {
  payment: 'Customer collections',
  supplier_payment: 'Supplier payments',
  expense: 'Expenses',
  cash_opening: 'Opening balance',
  customer_due: 'Customer udhaar due',
  supplier_bill: 'Supplier bills due',
  recurring_expense: 'Scheduled expenses',
};
const label = (s: string) => SOURCE_LABELS[s] ?? s;

@Injectable()
export class CashflowService {
  constructor(
    private readonly db: DbService,
    private readonly journal: JournalService,
    private readonly audit: AuditService,
  ) {}

  private today(ctx: OrgContext) {
    return localDateInZone(new Date(), ctx.timezone);
  }

  // ------------------------------------------------------------------ Opening balance

  private async currentOpening(tx: TenantTx, orgId: string) {
    const [row] = await tx
      .select()
      .from(cashOpeningBalances)
      .where(and(eq(cashOpeningBalances.orgId, orgId), isNull(cashOpeningBalances.supersededAt)));
    return row ?? null;
  }

  getOpening(ctx: OrgContext): Promise<OpeningCashDto | null> {
    return this.db.tx(ctx, async (tx) => {
      const o = await this.currentOpening(tx, ctx.orgId);
      return o ? { asOfDate: o.asOfDate, cashPaise: o.cashPaise, bankPaise: o.bankPaise, setAt: o.createdAt.toISOString() } : null;
    });
  }

  /**
   * Set the cash and bank balances the business started with. Changing it later never edits history:
   * the previous opening journal is reversed on its own date and a new one is posted.
   */
  setOpening(ctx: OrgContext, input: z.output<typeof openingCashSchema>): Promise<OpeningCashDto> {
    return this.db.tx(ctx, async (tx) => {
      // Serialize concurrent edits on the org's opening balance.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`cash_opening:${ctx.orgId}`}))`);
      const prev = await this.currentOpening(tx, ctx.orgId);
      if (prev) {
        await tx.update(cashOpeningBalances).set({ supersededAt: new Date() }).where(eq(cashOpeningBalances.id, prev.id));
        const lines = this.openingLines(prev.cashPaise, prev.bankPaise, true);
        if (lines.length) {
          await this.journal.post(tx, {
            orgId: ctx.orgId,
            date: prev.asOfDate,
            description: 'Opening cash balance replaced',
            sourceType: 'cash_opening',
            sourceId: prev.id,
            userId: ctx.userId,
            lines,
          });
        }
      }
      const [row] = await tx
        .insert(cashOpeningBalances)
        .values({ orgId: ctx.orgId, asOfDate: input.asOfDate, cashPaise: input.cashPaise, bankPaise: input.bankPaise, createdBy: ctx.userId })
        .returning();
      const lines = this.openingLines(input.cashPaise, input.bankPaise, false);
      if (lines.length) {
        const journalId = await this.journal.post(tx, {
          orgId: ctx.orgId,
          date: input.asOfDate,
          description: 'Opening cash and bank balance',
          sourceType: 'cash_opening',
          sourceId: row!.id,
          userId: ctx.userId,
          lines,
        });
        await tx.update(cashOpeningBalances).set({ journalEntryId: journalId }).where(eq(cashOpeningBalances.id, row!.id));
      }
      await this.audit.record(tx, {
        orgId: ctx.orgId,
        actorType: 'user',
        actorUserId: ctx.userId,
        action: prev ? 'cash.opening_balance_replaced' : 'cash.opening_balance_set',
        entityType: 'cash_opening_balance',
        entityId: row!.id,
        summary: `Opening balance as of ${input.asOfDate}: cash ${formatINR(input.cashPaise)}, bank ${formatINR(input.bankPaise)}`,
        metadata: { previous: prev ? { asOfDate: prev.asOfDate, cashPaise: prev.cashPaise, bankPaise: prev.bankPaise } : null },
        ipHash: ctx.ipHash,
      });
      return { asOfDate: row!.asOfDate, cashPaise: row!.cashPaise, bankPaise: row!.bankPaise, setAt: row!.createdAt.toISOString() };
    });
  }

  private openingLines(cash: Paise, bank: Paise, reverse: boolean): JournalLineInput[] {
    const total = cash + bank;
    if (total === 0) return [];
    const lines: JournalLineInput[] = [];
    if (cash > 0) lines.push(reverse ? { account: '1000', credit: cash } : { account: '1000', debit: cash });
    if (bank > 0) lines.push(reverse ? { account: '1010', credit: bank } : { account: '1010', debit: bank });
    lines.push(reverse ? { account: '3000', debit: total } : { account: '3000', credit: total });
    return lines;
  }

  // ------------------------------------------------------------------ Actuals

  /** Cash + bank balance (sum of journal lines on accounts 1000/1010) up to and including `date`. */
  private async balanceAsOf(tx: TenantTx, orgId: string, date: LocalDate, exclusive = false) {
    const res = await tx.execute<{ code: string; bal: string }>(sql`
      select fa.code, coalesce(sum(jl.debit_paise - jl.credit_paise), 0) as bal
      from journal_lines jl
      join journal_entries je on je.id = jl.journal_entry_id
      join financial_accounts fa on fa.id = jl.account_id
      where jl.org_id = ${orgId} and fa.code in ('1000', '1010')
        and ${exclusive ? sql`je.entry_date < ${date}` : sql`je.entry_date <= ${date}`}
      group by fa.code`);
    const by = new Map(res.rows.map((r) => [r.code, paiseFromDb(r.bal)]));
    const cash = by.get('1000') ?? 0;
    const bank = by.get('1010') ?? 0;
    return { cash, bank, total: cash + bank };
  }

  actual(ctx: OrgContext, from: LocalDate, to: LocalDate): Promise<CashActualResponse> {
    return this.db.tx(ctx, async (tx) => {
      const opening = await this.balanceAsOf(tx, ctx.orgId, from, true);
      const closing = await this.balanceAsOf(tx, ctx.orgId, to);
      const res = await tx.execute<{ date: string; source_type: string; d: string; c: string }>(sql`
        select je.entry_date as date, je.source_type, sum(jl.debit_paise) as d, sum(jl.credit_paise) as c
        from journal_lines jl
        join journal_entries je on je.id = jl.journal_entry_id
        join financial_accounts fa on fa.id = jl.account_id
        where jl.org_id = ${ctx.orgId} and fa.code in ('1000', '1010') and je.entry_date between ${from} and ${to}
        group by je.entry_date, je.source_type`);
      const perDay = new Map<string, { in: Paise; out: Paise }>();
      const perSource = new Map<string, { in: Paise; out: Paise }>();
      for (const r of res.rows) {
        const d = paiseFromDb(r.d);
        const c = paiseFromDb(r.c);
        const day = perDay.get(r.date) ?? { in: 0, out: 0 };
        perDay.set(r.date, { in: day.in + d, out: day.out + c });
        const src = perSource.get(r.source_type) ?? { in: 0, out: 0 };
        perSource.set(r.source_type, { in: src.in + d, out: src.out + c });
      }
      const days: CashActualResponse['days'] = [];
      let bal = opening.total;
      let totalIn = 0;
      let totalOut = 0;
      for (let d = from; compareLocalDates(d, to) <= 0; d = addDays(d, 1)) {
        const f = perDay.get(d) ?? { in: 0, out: 0 };
        bal += f.in - f.out;
        totalIn += f.in;
        totalOut += f.out;
        days.push({ date: d, inflowPaise: f.in, outflowPaise: f.out, closingPaise: bal });
      }
      if (bal !== closing.total) throw new Error('Cash actuals do not reconcile');
      return {
        kind: 'actual',
        from,
        to,
        openingPaise: opening.total,
        closingPaise: closing.total,
        totalInflowPaise: totalIn,
        totalOutflowPaise: totalOut,
        byAccount: { cashPaise: closing.cash, bankPaise: closing.bank },
        bySource: [...perSource.entries()]
          .map(([source, v]) => ({ source, label: label(source), inflowPaise: v.in, outflowPaise: v.out }))
          .sort((a, b) => b.inflowPaise + b.outflowPaise - (a.inflowPaise + a.outflowPaise)),
        days,
        openingBalanceSet: (await this.currentOpening(tx, ctx.orgId)) !== null,
      };
    });
  }

  /** Current cash/bank position for the dashboard. */
  async position(tx: TenantTx, ctx: OrgContext) {
    const b = await this.balanceAsOf(tx, ctx.orgId, this.today(ctx));
    return { cashPaise: b.cash, bankPaise: b.bank, openingBalanceSet: (await this.currentOpening(tx, ctx.orgId)) !== null };
  }

  // ------------------------------------------------------------------ Forecast

  forecast(ctx: OrgContext, horizon: number): Promise<CashForecastResponse> {
    return this.db.tx(ctx, async (tx) => {
      const today = this.today(ctx);
      const end = addDays(today, horizon - 1);
      const start = await this.balanceAsOf(tx, ctx.orgId, today);

      const receivables = await tx.execute<{ id: string; customer_id: string; name: string; due_date: string | null; open: string }>(sql`
        select * from (
          select ct.id, ct.customer_id, c.name, ct.due_date,
            ct.amount_paise - coalesce((select sum(pa.amount_paise) from payment_allocations pa
                                        where pa.credit_transaction_id = ct.id and pa.voided_at is null), 0) as open
          from credit_transactions ct join customers c on c.id = ct.customer_id
          where ct.org_id = ${ctx.orgId} and ct.status = 'posted' and ct.kind in ('udhaar', 'opening_balance')
        ) x where open > 0`);
      const inflows: ExpectedFlow[] = [];
      const upcoming: CashForecastResponse['upcoming'] = [];
      let overdueReceivables: Paise = 0;
      for (const r of receivables.rows) {
        if (!r.due_date) continue;
        const amount = paiseFromDb(r.open);
        if (r.due_date < today) {
          overdueReceivables += amount;
          continue;
        }
        inflows.push({ date: r.due_date, amount, source: 'customer_due', label: r.name });
        if (r.due_date <= end) {
          upcoming.push({ date: r.due_date, direction: 'in', source: 'customer_due', label: r.name, amountPaise: amount, href: `/customers/${r.customer_id}` });
        }
      }

      const outflows: ExpectedFlow[] = [];
      let overduePayables: Paise = 0;
      for (const b of await openBillsForOrg(tx, ctx.orgId)) {
        if (!b.dueDate) continue;
        if (b.dueDate < today) {
          overduePayables += b.open;
          continue;
        }
        outflows.push({ date: b.dueDate, amount: b.open, source: 'supplier_bill', label: `${b.supplierName} · ${b.reference}` });
        if (b.dueDate <= end) {
          upcoming.push({ date: b.dueDate, direction: 'out', source: 'supplier_bill', label: `${b.supplierName} · ${b.reference}`, amountPaise: b.open, href: `/suppliers/${b.supplierId}` });
        }
      }

      const schedules = await tx.select().from(recurringExpenses).where(and(eq(recurringExpenses.orgId, ctx.orgId), eq(recurringExpenses.active, true)));
      const periods = await recordedPeriodsByRecurring(tx, ctx.orgId);
      for (const r of schedules) {
        for (const d of scheduledBetween(r, periods.get(r.id) ?? new Set(), today, end)) {
          outflows.push({ date: d, amount: r.amountPaise, source: 'recurring_expense', label: r.description });
          upcoming.push({ date: d, direction: 'out', source: 'recurring_expense', label: r.description, amountPaise: r.amountPaise, href: '/expenses?tab=recurring' });
        }
      }

      const f = projectCashFlow({
        today,
        horizonDays: horizon,
        startingBalance: start.total,
        inflows,
        outflows,
        overdueReceivables,
        overduePayables,
      });
      const openingSet = (await this.currentOpening(tx, ctx.orgId)) !== null;
      const assumptions = openingSet
        ? f.assumptions
        : ['No opening cash balance has been set, so the starting point only reflects money recorded in FlowLedger.', ...f.assumptions];
      return {
        kind: 'forecast',
        startDate: f.startDate,
        endDate: f.endDate,
        startingBalancePaise: f.startingBalance,
        endingBalancePaise: f.endingBalance,
        totalExpectedInPaise: f.totalExpectedIn,
        totalExpectedOutPaise: f.totalExpectedOut,
        lowestBalance: { date: f.lowestBalance.date, balancePaise: f.lowestBalance.balance },
        days: f.days.map((d) => ({ date: d.date, expectedInPaise: d.expectedIn, expectedOutPaise: d.expectedOut, projectedBalancePaise: d.projectedBalance })),
        bySource: Object.entries(f.bySource).map(([source, v]) => ({ source, label: label(source), inPaise: v.in, outPaise: v.out })),
        excluded: { overdueReceivablesPaise: f.excluded.overdueReceivables, overduePayablesPaise: f.excluded.overduePayables },
        upcoming: upcoming.sort((a, b) => compareLocalDates(a.date, b.date)).slice(0, 50),
        assumptions,
        openingBalanceSet: openingSet,
      };
    });
  }
}
