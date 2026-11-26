import { Injectable } from '@nestjs/common';
import { and, eq, lte, sql } from 'drizzle-orm';
import type { DashboardResponse } from '@flowledger/contracts';
import { paymentPromises, type TenantTx } from '@flowledger/database';
import { ageItems, formatINR, paiseFromDb, type OpenItem } from '@flowledger/domain';
import { DbService } from '../../common/db';
import type { OrgContext } from '../../common/request-context';
import { LedgerService } from '../udhaar/ledger.service';
import { loadPromiseDtos } from '../promises/promises.service';
import { PayablesService } from '../payables/payables.service';
import { CashflowService } from '../cashflow/cashflow.service';

@Injectable()
export class DashboardService {
  constructor(
    private readonly db: DbService,
    private readonly ledger: LedgerService,
    private readonly payables: PayablesService,
    private readonly cashflow: CashflowService,
  ) {}

  get(ctx: OrgContext): Promise<DashboardResponse> {
    return this.db.tx(ctx, (tx) => this.build(tx, ctx));
  }

  private async build(tx: TenantTx, ctx: OrgContext): Promise<DashboardResponse> {
    const orgId = ctx.orgId;
    const today = this.ledger.today(ctx);
    const monthStart = `${today.slice(0, 7)}-01`;

    const balances = await tx.execute<{ id: string; name: string; balance: string; overdue: string }>(sql`
      select c.id, c.name,
        coalesce((select sum(case when ct.kind = 'reversal' then -ct.amount_paise else ct.amount_paise end)
                  from credit_transactions ct where ct.org_id = c.org_id and ct.customer_id = c.id), 0)
        - coalesce((select sum(p.amount_paise) from payments p
                    where p.org_id = c.org_id and p.customer_id = c.id and p.verification_status = 'verified'), 0) as balance,
        coalesce((select sum(ct.amount_paise - coalesce((select sum(pa.amount_paise) from payment_allocations pa
                               where pa.credit_transaction_id = ct.id and pa.voided_at is null), 0))
                  from credit_transactions ct
                  where ct.org_id = c.org_id and ct.customer_id = c.id and ct.status = 'posted'
                    and ct.kind in ('udhaar', 'opening_balance') and ct.due_date < ${today}), 0) as overdue
      from customers c where c.org_id = ${orgId}`);
    const bal = balances.rows.map((r) => ({ id: r.id, name: r.name, balance: paiseFromDb(r.balance), overdue: paiseFromDb(r.overdue) }));
    let totalOutstanding = 0;
    let advances = 0;
    let overdue = 0;
    for (const b of bal) {
      if (b.balance > 0) totalOutstanding += b.balance;
      if (b.balance < 0) advances -= b.balance;
      overdue += b.overdue;
    }

    const [flows] = await tx.execute<{
      udhaar_today: string;
      collected_today: string;
      collected_month: string;
      pending_acks: number;
      open_disputes: number;
      missed: number;
    }>(sql`
      select
        coalesce((select sum(amount_paise) from credit_transactions where org_id = ${orgId} and kind = 'udhaar' and transaction_date = ${today}), 0) as udhaar_today,
        coalesce((select sum(amount_paise) from payments where org_id = ${orgId} and verification_status = 'verified' and method <> 'credit_note' and payment_date = ${today}), 0) as collected_today,
        coalesce((select sum(amount_paise) from payments where org_id = ${orgId} and verification_status = 'verified' and method <> 'credit_note' and payment_date >= ${monthStart} and payment_date <= ${today}), 0) as collected_month,
        (select count(*) from credit_transactions where org_id = ${orgId} and kind = 'udhaar' and status = 'posted' and ack_status = 'pending')::int as pending_acks,
        (select count(*) from customer_disputes where org_id = ${orgId} and status in ('open', 'under_review'))::int as open_disputes,
        (select count(*) from payment_promises where org_id = ${orgId}
           and (status = 'missed' or (status = 'upcoming' and promised_date < ${today} and paid_towards_paise = 0)))::int as missed
    `).then((r) => r.rows);

    const openItems = await tx.execute<{ id: string; amount: string; allocated: string; due_date: string | null; transaction_date: string }>(sql`
      select ct.id, ct.amount_paise as amount, ct.due_date, ct.transaction_date,
        coalesce((select sum(pa.amount_paise) from payment_allocations pa where pa.credit_transaction_id = ct.id and pa.voided_at is null), 0) as allocated
      from credit_transactions ct
      where ct.org_id = ${orgId} and ct.status = 'posted' and ct.kind in ('udhaar', 'opening_balance')`);
    const items: OpenItem[] = openItems.rows.map((r) => ({
      id: r.id,
      amount: paiseFromDb(r.amount),
      allocated: paiseFromDb(r.allocated),
      dueDate: r.due_date,
      date: r.transaction_date,
      createdAt: '',
    }));

    const promisesDueToday = await loadPromiseDtos(
      tx,
      orgId,
      and(eq(paymentPromises.status, 'upcoming'), lte(paymentPromises.promisedDate, today)),
      today,
      20,
    );

    const recent = await tx.execute<{
      id: string;
      type: 'udhaar' | 'payment' | 'reversal';
      reference: string;
      customer_id: string;
      customer_name: string;
      amount: string;
      date: string;
      created_at: Date;
    }>(sql`
      (select ct.id, case when ct.kind = 'reversal' then 'reversal' else 'udhaar' end as type, ct.reference,
              ct.customer_id, c.name as customer_name, ct.amount_paise as amount, ct.transaction_date as date, ct.created_at
         from credit_transactions ct join customers c on c.id = ct.customer_id
        where ct.org_id = ${orgId} and ct.kind <> 'opening_balance'
        order by ct.created_at desc limit 10)
      union all
      (select p.id, 'payment', p.reference, p.customer_id, c.name, p.amount_paise, p.payment_date, p.created_at
         from payments p join customers c on c.id = p.customer_id
        where p.org_id = ${orgId} and p.method <> 'credit_note'
        order by p.created_at desc limit 10)
      order by created_at desc limit 10`);

    const alerts: DashboardResponse['alerts'] = [];
    const overdueCustomers = bal.filter((b) => b.overdue > 0).length;
    if (flows && flows.open_disputes > 0) {
      alerts.push({ severity: 'critical', message: `${flows.open_disputes} customer ${flows.open_disputes === 1 ? 'query needs' : 'queries need'} a response`, href: '/disputes' });
    }
    if (overdue > 0) {
      alerts.push({
        severity: 'warning',
        message: `${formatINR(overdue)} is overdue across ${overdueCustomers} ${overdueCustomers === 1 ? 'customer' : 'customers'}`,
        href: '/customers?filter=overdue',
      });
    }
    if (flows && flows.missed > 0) {
      alerts.push({ severity: 'warning', message: `${flows.missed} payment ${flows.missed === 1 ? 'promise was' : 'promises were'} missed`, href: '/promises?status=missed' });
    }
    if (flows && flows.pending_acks > 0) {
      alerts.push({ severity: 'info', message: `${flows.pending_acks} udhaar ${flows.pending_acks === 1 ? 'entry is' : 'entries are'} not yet acknowledged by the customer`, href: '/udhaar?ackStatus=pending' });
    }

    // Money-out sections are included only for roles that may see them.
    let payables: DashboardResponse['payables'] = null;
    if (ctx.permissions.has('payables.read')) {
      const p = await this.payables.summaryInTx(tx, ctx);
      payables = { totalPayablePaise: p.totalPayablePaise, overduePaise: p.overduePaise, dueNext7DaysPaise: p.dueNext7DaysPaise };
      if (p.overduePaise > 0) {
        alerts.push({ severity: 'warning', message: `${formatINR(p.overduePaise)} of supplier bills are past due`, href: '/payables?status=overdue' });
      }
    }
    const cash = ctx.permissions.has('cashflow.read') ? await this.cashflow.position(tx, ctx) : null;
    let expensesThisMonthPaise: number | null = null;
    if (ctx.permissions.has('expenses.read')) {
      const r = await tx.execute<{ net: string }>(sql`
        select coalesce(sum(case when kind = 'reversal' then -amount_paise else amount_paise end), 0) as net
        from expenses where org_id = ${orgId} and expense_date >= ${monthStart} and expense_date <= ${today}`);
      expensesThisMonthPaise = paiseFromDb(r.rows[0]?.net);
    }

    return {
      payables,
      cash,
      expensesThisMonthPaise,
      today,
      totalOutstandingPaise: totalOutstanding,
      overduePaise: overdue,
      overdueCustomers,
      customersWithBalance: bal.filter((b) => b.balance > 0).length,
      advancesPaise: advances,
      udhaarGivenTodayPaise: paiseFromDb(flows?.udhaar_today),
      collectedTodayPaise: paiseFromDb(flows?.collected_today),
      collectedThisMonthPaise: paiseFromDb(flows?.collected_month),
      pendingAcknowledgements: flows?.pending_acks ?? 0,
      openDisputes: flows?.open_disputes ?? 0,
      promisesDueToday,
      missedPromises: flows?.missed ?? 0,
      aging: ageItems(items, today),
      topOutstanding: bal
        .filter((b) => b.balance > 0)
        .sort((a, b) => b.balance - a.balance)
        .slice(0, 5)
        .map((b) => ({ customerId: b.id, name: b.name, balancePaise: b.balance, overduePaise: b.overdue })),
      recentActivity: recent.rows.map((r) => ({
        id: r.id,
        type: r.type,
        reference: r.reference,
        customerId: r.customer_id,
        customerName: r.customer_name,
        amountPaise: paiseFromDb(r.amount),
        date: r.date,
        createdAt: new Date(r.created_at).toISOString(),
      })),
      alerts,
    };
  }
}
