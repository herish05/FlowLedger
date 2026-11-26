import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import {
  createCustomerSchema,
  creditLimitsSchema,
  listCustomersQuery,
  updateCustomerSchema,
  customerReminderSettingsSchema,
  type CreditOverviewDto,
  type CustomerDetail,
  type CustomerSummary,
  type NotificationLogDto,
  type Paginated,
  type StatementResponse,
} from '@flowledger/contracts';
import {
  cancelQueuedReminders,
  organizations,
  users,
  creditTransactions,
  customerDisputes,
  customers,
  notificationLogs,
  paymentPromises,
  payments,
  type TenantTx,
} from '@flowledger/database';
import {
  creditUtilization,
  diffDays,
  buildStatement,
  computeBehaviour,
  formatINR,
  paiseFromDb,
  sub,
  type LedgerEntry,
} from '@flowledger/domain';
import type { z } from 'zod';
import { AuditService } from '../../common/audit';
import { DbService } from '../../common/db';
import { AppError, forbidden, invalidState, notFound } from '../../common/errors';
import { toNotificationDto } from '../../common/notifications';
import { utilizationDto } from '../udhaar/udhaar.service';
import type { OrgContext } from '../../common/request-context';
import { LedgerService } from '../udhaar/ledger.service';

type CreateInput = z.output<typeof createCustomerSchema>;
type UpdateInput = z.output<typeof updateCustomerSchema>;
type LimitsInput = z.output<typeof creditLimitsSchema>;
type ListQuery = z.output<typeof listCustomersQuery>;

interface BalanceRow extends Record<string, unknown> {
  id: string;
  name: string;
  phone: string | null;
  customer_type: 'individual' | 'business';
  verification_level: CustomerSummary['verificationLevel'];
  last_activity_at: Date | string | null;
  created_at: Date | string;
  balance: string;
  overdue: string;
  total: number;
}

const iso = (v: Date | string | null): string | null => (v === null ? null : new Date(v).toISOString());

@Injectable()
export class CustomersService {
  constructor(
    private readonly db: DbService,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
  ) {}

  async create(ctx: OrgContext, input: CreateInput): Promise<CustomerDetail> {
    if (input.openingBalancePaise > 0 && !ctx.permissions.has('udhaar.create')) {
      throw forbidden('Your role cannot record an opening balance');
    }
    const id = await this.db.tx(ctx, async (tx) => {
      const [c] = await tx
        .insert(customers)
        .values({
          orgId: ctx.orgId,
          name: input.name,
          phone: input.phone ?? null,
          customerType: input.customerType,
          address: input.address ?? null,
          notes: input.notes ?? null,
          preferredLanguage: input.preferredLanguage,
          customerReference: input.customerReference ?? null,
          contactConsent: input.contactConsent,
          createdBy: ctx.userId,
          lastActivityAt: new Date(),
        })
        .returning();
      if (!c) throw new Error('Failed to create customer');
      await this.audit.record(tx, {
        orgId: ctx.orgId,
        actorType: 'user',
        actorUserId: ctx.userId,
        action: 'customer.created',
        entityType: 'customer',
        entityId: c.id,
        summary: `Added customer ${c.name}`,
        ipHash: ctx.ipHash,
      });
      if (input.openingBalancePaise > 0) {
        await this.ledger.lockCustomer(tx, ctx.orgId, c.id);
        const entry = await this.ledger.postDebit(tx, ctx, {
          customerId: c.id,
          kind: 'opening_balance',
          amount: input.openingBalancePaise,
          transactionDate: input.openingBalanceDate ?? this.ledger.today(ctx),
          dueDate: null,
          description: 'Opening balance',
        });
        await this.audit.record(tx, {
          orgId: ctx.orgId,
          actorType: 'user',
          actorUserId: ctx.userId,
          action: 'udhaar.opening_balance',
          entityType: 'credit_transaction',
          entityId: entry.id,
          summary: `Opening balance ${formatINR(input.openingBalancePaise)} for ${c.name}`,
          ipHash: ctx.ipHash,
        });
      }
      return c.id;
    });
    return this.detail(ctx, id);
  }

  async list(ctx: OrgContext, q: ListQuery): Promise<Paginated<CustomerSummary>> {
    return this.db.tx(ctx, async (tx) => {
      const today = this.ledger.today(ctx);
      const search = q.search ? `%${q.search.replace(/[%_\\]/g, (m) => `\\${m}`)}%` : null;
      const filter =
        q.filter === 'outstanding'
          ? sql`where balance > 0`
          : q.filter === 'overdue'
            ? sql`where overdue > 0`
            : q.filter === 'advance'
              ? sql`where balance < 0`
              : sql``;
      const order =
        q.sort === 'name'
          ? sql`order by lower(name) asc, id`
          : q.sort === 'balance_desc'
            ? sql`order by balance desc, lower(name), id`
            : sql`order by last_activity_at desc nulls last, id`;
      const res = await tx.execute<BalanceRow>(sql`
        with bal as (
          select c.id, c.name, c.phone, c.customer_type, c.verification_level, c.last_activity_at, c.created_at,
            coalesce((select sum(case when ct.kind = 'reversal' then -ct.amount_paise else ct.amount_paise end)
                      from credit_transactions ct where ct.org_id = c.org_id and ct.customer_id = c.id), 0)
            - coalesce((select sum(p.amount_paise) from payments p
                        where p.org_id = c.org_id and p.customer_id = c.id and p.verification_status = 'verified'), 0) as balance,
            coalesce((select sum(ct.amount_paise - coalesce((select sum(pa.amount_paise) from payment_allocations pa
                                   where pa.credit_transaction_id = ct.id and pa.voided_at is null), 0))
                      from credit_transactions ct
                      where ct.org_id = c.org_id and ct.customer_id = c.id and ct.status = 'posted'
                        and ct.kind in ('udhaar', 'opening_balance') and ct.due_date < ${today}), 0) as overdue
          from customers c
          where c.org_id = ${ctx.orgId} and c.archived_at is null
            ${search ? sql`and (c.name ilike ${search} or c.phone ilike ${search} or c.customer_reference ilike ${search})` : sql``}
        )
        select *, count(*) over ()::int as total from bal ${filter} ${order}
        limit ${q.pageSize} offset ${(q.page - 1) * q.pageSize}`);
      return {
        items: res.rows.map((r) => ({
          id: r.id,
          name: r.name,
          phone: r.phone,
          customerType: r.customer_type,
          verificationLevel: r.verification_level,
          balancePaise: paiseFromDb(r.balance),
          overduePaise: paiseFromDb(r.overdue),
          lastActivityAt: iso(r.last_activity_at),
          createdAt: iso(r.created_at)!,
        })),
        page: q.page,
        pageSize: q.pageSize,
        total: res.rows[0]?.total ?? 0,
      };
    });
  }

  async detail(ctx: OrgContext, id: string): Promise<CustomerDetail> {
    return this.db.tx(ctx, (tx) => this.detailInTx(tx, ctx, id));
  }

  private async detailInTx(tx: TenantTx, ctx: OrgContext, id: string): Promise<CustomerDetail> {
    const [c] = await tx.select().from(customers).where(and(eq(customers.orgId, ctx.orgId), eq(customers.id, id)));
    if (!c) throw notFound('Customer');
    const exposure = await this.ledger.exposure(tx, ctx, id);

    const [sums] = await tx
      .select({
        opening: sql<string>`coalesce(sum(${creditTransactions.amountPaise}) filter (where ${creditTransactions.kind} = 'opening_balance'), 0)`,
        udhaar: sql<string>`coalesce(sum(${creditTransactions.amountPaise}) filter (where ${creditTransactions.kind} = 'udhaar'), 0)`,
        reversals: sql<string>`coalesce(sum(${creditTransactions.amountPaise}) filter (where ${creditTransactions.kind} = 'reversal'), 0)`,
        pendingAcks: sql<number>`(count(*) filter (where ${creditTransactions.kind} = 'udhaar' and ${creditTransactions.status} = 'posted' and ${creditTransactions.ackStatus} = 'pending'))::int`,
        acknowledged: sql<number>`(count(*) filter (where ${creditTransactions.ackStatus} = 'acknowledged'))::int`,
      })
      .from(creditTransactions)
      .where(and(eq(creditTransactions.orgId, ctx.orgId), eq(creditTransactions.customerId, id)));
    const [pay] = await tx
      .select({
        total: sql<string>`coalesce(sum(${payments.amountPaise}), 0)`,
        last: sql<string | null>`max(${payments.paymentDate})`,
      })
      .from(payments)
      .where(and(eq(payments.orgId, ctx.orgId), eq(payments.customerId, id), eq(payments.verificationStatus, 'verified')));
    const disputes = await tx
      .select({ status: customerDisputes.status })
      .from(customerDisputes)
      .where(and(eq(customerDisputes.orgId, ctx.orgId), eq(customerDisputes.customerId, id)));
    const promises = await tx
      .select()
      .from(paymentPromises)
      .where(and(eq(paymentPromises.orgId, ctx.orgId), eq(paymentPromises.customerId, id)))
      .orderBy(asc(paymentPromises.promisedDate));
    const nextPromise = promises.find((p) => p.status === 'upcoming') ?? null;

    // Fully settled entries and the date the final payment towards them was dated.
    const settled = await tx.execute<{ due_date: string | null; settled_date: string }>(sql`
      select ct.due_date, coalesce(max(p.payment_date) filter (where p.method <> 'credit_note'), max(p.payment_date)) as settled_date
      from credit_transactions ct
      join payment_allocations pa on pa.credit_transaction_id = ct.id and pa.voided_at is null
      join payments p on p.id = pa.payment_id
      where ct.org_id = ${ctx.orgId} and ct.customer_id = ${id} and ct.status = 'posted' and ct.kind = 'udhaar'
      group by ct.id, ct.due_date, ct.amount_paise
      having sum(pa.amount_paise) = ct.amount_paise`);

    const behaviour = computeBehaviour({
      settled: settled.rows.map((r) => ({ dueDate: r.due_date, settledDate: r.settled_date })),
      acknowledgedCount: sums?.acknowledged ?? 0,
      disputedCount: disputes.length,
      promisesFulfilled: promises.filter((p) => p.status === 'fulfilled').length,
      promisesMissed: promises.filter((p) => p.status === 'missed').length,
      promisesPartial: promises.filter((p) => p.status === 'partially_fulfilled').length,
    });

    return {
      id: c.id,
      name: c.name,
      phone: c.phone,
      customerType: c.customerType,
      verificationLevel: c.verificationLevel,
      balancePaise: exposure.balance,
      overduePaise: exposure.overdueAmount,
      lastActivityAt: c.lastActivityAt?.toISOString() ?? null,
      createdAt: c.createdAt.toISOString(),
      address: c.address,
      notes: c.notes,
      preferredLanguage: c.preferredLanguage,
      customerReference: c.customerReference,
      contactConsent: c.contactConsent,
      remindersEnabled: c.remindersEnabled,
      remindersPausedUntil: c.remindersPausedUntil,
      creditLimitPaise: c.creditLimitPaise,
      maxOverdueDays: c.maxOverdueDays,
      maxOpenEntries: c.maxOpenEntries,
      paymentTermsDays: c.paymentTermsDays,
      availableCreditPaise: c.creditLimitPaise === null ? null : sub(c.creditLimitPaise, exposure.balance),
      creditEnabled: c.creditEnabled,
      allowLimitOverride: c.allowLimitOverride,
      utilization: utilizationDto(creditUtilization(c.creditLimitPaise, exposure.balance, await this.thresholds(tx, ctx.orgId))),
      email: c.email,
      reminderOffsets: c.reminderOffsets,
      reminderChannel: c.reminderChannel,
      remindersOptedOut: c.remindersOptedOutAt !== null,
      totals: {
        openingBalancePaise: paiseFromDb(sums?.opening),
        totalUdhaarPaise: paiseFromDb(sums?.udhaar),
        totalPaymentsPaise: paiseFromDb(pay?.total),
        totalReversalsPaise: paiseFromDb(sums?.reversals),
        unappliedPaise: exposure.unapplied,
        openEntries: exposure.openItems.length,
        oldestOverdueDays: exposure.oldestOverdueDays,
      },
      lastPaymentDate: pay?.last ?? null,
      nextPromise: nextPromise
        ? { id: nextPromise.id, promisedDate: nextPromise.promisedDate, promisedAmountPaise: nextPromise.promisedAmountPaise }
        : null,
      pendingAcknowledgements: sums?.pendingAcks ?? 0,
      openDisputes: disputes.filter((d) => d.status === 'open' || d.status === 'under_review').length,
      behaviour,
    };
  }

  async update(ctx: OrgContext, id: string, input: UpdateInput): Promise<CustomerDetail> {
    await this.db.tx(ctx, async (tx) => {
      const [c] = await tx.select().from(customers).where(and(eq(customers.orgId, ctx.orgId), eq(customers.id, id)));
      if (!c) throw notFound('Customer');
      const patch: Partial<typeof customers.$inferInsert> = { updatedAt: new Date() };
      for (const [k, v] of Object.entries(input)) {
        if (v !== undefined) (patch as Record<string, unknown>)[k] = v;
      }
      // A verified phone stays verified only for that number.
      if (input.phone !== undefined && input.phone !== c.phone) {
        patch.phoneVerifiedAt = null;
        if (c.verificationLevel === 'contact_verified') patch.verificationLevel = 'unverified';
      }
      await tx.update(customers).set(patch).where(eq(customers.id, id));
      const changed = Object.keys(input).filter((k) => (input as Record<string, unknown>)[k] !== undefined);
      await this.audit.record(tx, {
        orgId: ctx.orgId,
        actorType: 'user',
        actorUserId: ctx.userId,
        action: 'customer.updated',
        entityType: 'customer',
        entityId: id,
        summary: `Updated ${c.name}: ${changed.join(', ')}`,
        metadata: { changed },
        ipHash: ctx.ipHash,
      });
    });
    return this.detail(ctx, id);
  }

  async setCreditLimits(ctx: OrgContext, id: string, input: LimitsInput): Promise<CustomerDetail> {
    await this.db.tx(ctx, async (tx) => {
      const c = await this.ledger.lockCustomer(tx, ctx.orgId, id);
      const before = {
        creditLimitPaise: c.creditLimitPaise,
        maxOverdueDays: c.maxOverdueDays,
        maxOpenEntries: c.maxOpenEntries,
        paymentTermsDays: c.paymentTermsDays,
        creditEnabled: c.creditEnabled,
        allowLimitOverride: c.allowLimitOverride,
      };
      await tx
        .update(customers)
        .set({
          creditLimitPaise: input.creditLimitPaise,
          maxOverdueDays: input.maxOverdueDays,
          maxOpenEntries: input.maxOpenEntries,
          ...(input.paymentTermsDays !== undefined ? { paymentTermsDays: input.paymentTermsDays } : {}),
          ...(input.creditEnabled !== undefined ? { creditEnabled: input.creditEnabled } : {}),
          ...(input.allowLimitOverride !== undefined ? { allowLimitOverride: input.allowLimitOverride } : {}),
          updatedAt: new Date(),
        })
        .where(eq(customers.id, id));
      await this.audit.record(tx, {
        orgId: ctx.orgId,
        actorType: 'user',
        actorUserId: ctx.userId,
        action: 'customer.credit_policy_changed',
        entityType: 'customer',
        entityId: id,
        summary: `Changed credit limits for ${c.name}`,
        metadata: { before, after: input },
        ipHash: ctx.ipHash,
      });
    });
    return this.detail(ctx, id);
  }

  /** Soft-delete. Only allowed when nothing is owed either way, so no money is hidden. */
  async archive(ctx: OrgContext, id: string): Promise<{ ok: true }> {
    return this.db.tx(ctx, async (tx) => {
      const c = await this.ledger.lockCustomer(tx, ctx.orgId, id);
      const exposure = await this.ledger.exposure(tx, ctx, id);
      if (exposure.balance !== 0 || exposure.unapplied !== 0) {
        throw invalidState('Customers with an outstanding balance or advance cannot be archived');
      }
      await tx.update(customers).set({ archivedAt: new Date(), updatedAt: new Date() }).where(eq(customers.id, id));
      await this.audit.record(tx, {
        orgId: ctx.orgId,
        actorType: 'user',
        actorUserId: ctx.userId,
        action: 'customer.archived',
        entityType: 'customer',
        entityId: id,
        summary: `Archived ${c.name}`,
        ipHash: ctx.ipHash,
      });
      return { ok: true as const };
    });
  }

  async statement(ctx: OrgContext, id: string): Promise<StatementResponse> {
    return this.db.tx(ctx, (tx) => customerStatementInTx(tx, ctx.orgId, id));
  }


  async notifications(ctx: OrgContext, id: string): Promise<NotificationLogDto[]> {
    return this.db.tx(ctx, async (tx) => {
      const rows = await tx
        .select()
        .from(notificationLogs)
        .where(and(eq(notificationLogs.orgId, ctx.orgId), eq(notificationLogs.customerId, id)))
        .orderBy(desc(notificationLogs.createdAt))
        .limit(100);
      const [c] = await tx.select({ name: customers.name }).from(customers).where(eq(customers.id, id));
      return rows.map((n) => toNotificationDto(n, c?.name ?? null));
    });
  }

  private async thresholds(tx: TenantTx, orgId: string) {
    const [o] = await tx
      .select({ warnPct: organizations.creditWarnPct, nearPct: organizations.creditNearPct })
      .from(organizations)
      .where(eq(organizations.id, orgId));
    return { warnPct: o?.warnPct ?? 70, nearPct: o?.nearPct ?? 90 };
  }

  /** Credit overview: limit, utilisation, overdue, oldest open entry and recent overrides. */
  creditOverview(ctx: OrgContext, id: string): Promise<CreditOverviewDto> {
    return this.db.tx(ctx, async (tx) => {
      const [c] = await tx.select().from(customers).where(and(eq(customers.orgId, ctx.orgId), eq(customers.id, id)));
      if (!c) throw notFound('Customer');
      const today = this.ledger.today(ctx);
      const exposure = await this.ledger.exposure(tx, ctx, id);
      const thresholds = await this.thresholds(tx, ctx.orgId);
      const oldest = [...exposure.openItems].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.createdAt.localeCompare(b.createdAt)))[0];
      let oldestOutstanding: CreditOverviewDto['oldestOutstanding'] = null;
      if (oldest) {
        const [ref] = await tx.select({ reference: creditTransactions.reference }).from(creditTransactions).where(eq(creditTransactions.id, oldest.id));
        oldestOutstanding = {
          creditTransactionId: oldest.id,
          reference: ref?.reference ?? '',
          transactionDate: oldest.date,
          dueDate: oldest.dueDate,
          openPaise: sub(oldest.amount, oldest.allocated),
          daysOutstanding: diffDays(oldest.date, today),
        };
      }
      const overrides = await tx
        .select({ t: creditTransactions, byName: users.name })
        .from(creditTransactions)
        .leftJoin(users, eq(users.id, sql`(${creditTransactions.creditOverride}->>'byUserId')::uuid`))
        .where(and(eq(creditTransactions.orgId, ctx.orgId), eq(creditTransactions.customerId, id), sql`${creditTransactions.creditOverride} is not null`))
        .orderBy(desc(creditTransactions.createdAt))
        .limit(10);
      return {
        customerId: id,
        creditEnabled: c.creditEnabled,
        allowLimitOverride: c.allowLimitOverride,
        creditLimitPaise: c.creditLimitPaise,
        outstandingPaise: exposure.balance,
        overduePaise: exposure.overdueAmount,
        maxOverdueDays: c.maxOverdueDays,
        maxOpenEntries: c.maxOpenEntries,
        openEntries: exposure.openItems.length,
        paymentTermsDays: c.paymentTermsDays,
        utilization: utilizationDto(creditUtilization(c.creditLimitPaise, exposure.balance, thresholds)),
        thresholds,
        oldestOutstanding,
        recentOverrides: overrides.map(({ t, byName }) => {
          const o = t.creditOverride as { mode: string; reason: string };
          return {
            creditTransactionId: t.id,
            reference: t.reference,
            amountPaise: t.amountPaise,
            mode: o.mode,
            reason: o.reason,
            byUserName: byName,
            createdAt: t.createdAt.toISOString(),
          };
        }),
      };
    });
  }

  /**
   * Customer reminder preferences. Opting out, pausing or switching reminders off cancels any
   * reminder that has not gone out yet. Only staff can record an opt-out or undo one (audited).
   */
  async reminderSettings(ctx: OrgContext, id: string, input: z.output<typeof customerReminderSettingsSchema>): Promise<CustomerDetail> {
    await this.db.tx(ctx, async (tx) => {
      const c = await this.ledger.lockCustomer(tx, ctx.orgId, id);
      const patch: Partial<typeof customers.$inferInsert> = { updatedAt: new Date() };
      if (input.remindersEnabled !== undefined) patch.remindersEnabled = input.remindersEnabled;
      if (input.remindersPausedUntil !== undefined) patch.remindersPausedUntil = input.remindersPausedUntil;
      if (input.reminderOffsets !== undefined) patch.reminderOffsets = input.reminderOffsets;
      if (input.reminderChannel !== undefined) patch.reminderChannel = input.reminderChannel;
      if (input.email !== undefined) patch.email = input.email;
      if (input.contactConsent !== undefined) patch.contactConsent = input.contactConsent;
      if (input.optedOut !== undefined) patch.remindersOptedOutAt = input.optedOut ? (c.remindersOptedOutAt ?? new Date()) : null;
      const channel = input.reminderChannel ?? c.reminderChannel;
      const email = input.email !== undefined ? input.email : c.email;
      if (channel === 'email' && !email) throw new AppError('VALIDATION_FAILED', 400, 'Add an email address to send reminders by email');
      await tx.update(customers).set(patch).where(eq(customers.id, id));
      const stops = input.optedOut === true || input.remindersEnabled === false || input.contactConsent === false || Boolean(input.remindersPausedUntil);
      const cancelled = stops
        ? await cancelQueuedReminders(tx, ctx.orgId, id, input.optedOut ? 'Customer opted out of reminders' : 'Reminders paused or switched off')
        : 0;
      await this.audit.record(tx, {
        orgId: ctx.orgId,
        actorType: 'user',
        actorUserId: ctx.userId,
        action: input.optedOut === true ? 'customer.reminders_opted_out' : input.optedOut === false ? 'customer.reminders_opt_out_removed' : 'customer.reminder_settings_changed',
        entityType: 'customer',
        entityId: id,
        summary: `Changed reminder settings for ${c.name}`,
        metadata: { changed: Object.keys(input), cancelledQueued: cancelled },
        ipHash: ctx.ipHash,
      });
    });
    return this.detail(ctx, id);
  }

  /** Used by other modules to ensure a set of customers belongs to this org. */
  async assertExist(tx: TenantTx, orgId: string, ids: string[]): Promise<void> {
    const found = await tx.select({ id: customers.id }).from(customers).where(and(eq(customers.orgId, orgId), inArray(customers.id, ids)));
    if (found.length !== new Set(ids).size) throw notFound('Customer');
  }
}

/** Running-balance statement of one customer (staff app and customer portal). */
export async function customerStatementInTx(tx: TenantTx, orgId: string, id: string): Promise<StatementResponse> {
  {
      const [c] = await tx.select({ id: customers.id }).from(customers).where(and(eq(customers.orgId, orgId), eq(customers.id, id)));
      if (!c) throw notFound('Customer');
      const txs = await tx
        .select()
        .from(creditTransactions)
        .where(and(eq(creditTransactions.orgId, orgId), eq(creditTransactions.customerId, id)));
      const pays = await tx
        .select()
        .from(payments)
        .where(and(eq(payments.orgId, orgId), eq(payments.customerId, id), eq(payments.verificationStatus, 'verified')));
      const ack = new Map(txs.map((t) => [t.id, t.ackStatus]));
      const entries: LedgerEntry[] = [
        ...txs.map((t) => ({
          id: t.id,
          kind: t.kind,
          date: t.transactionDate,
          createdAt: t.createdAt.toISOString(),
          reference: t.reference,
          description: t.description,
          amount: t.amountPaise,
          reversed: t.status === 'reversed',
        })),
        ...pays.map((p) => ({
          id: p.id,
          // Sales credit notes reduce the balance as adjustments, not as money received.
          kind: p.method === 'credit_note' ? ('reversal' as const) : ('payment' as const),
          date: p.paymentDate,
          createdAt: p.createdAt.toISOString(),
          reference: p.reference,
          description:
            p.method === 'credit_note'
              ? (p.notes ?? 'Credit note (goods returned)')
              : `${p.method.replace('_', ' ').toUpperCase()} payment${p.externalReference ? ` (ref ${p.externalReference})` : ''}`,
          amount: p.amountPaise,
        })),
      ];
      const { rows, totals } = buildStatement(entries);
      return {
        customerId: id,
        rows: rows.map((r) => ({
          id: r.id,
          kind: r.kind,
          date: r.date,
          createdAt: r.createdAt,
          reference: r.reference,
          description: r.description,
          debitPaise: r.debit,
          creditPaise: r.credit,
          balancePaise: r.balance,
          reversed: Boolean(r.reversed),
          ackStatus: r.kind === 'payment' ? null : (ack.get(r.id) ?? null),
        })),
        totals: {
          openingBalancePaise: totals.openingBalance,
          totalUdhaarPaise: totals.totalUdhaar,
          totalPaymentsPaise: totals.totalPayments,
          totalReversalsPaise: totals.totalReversals,
          closingBalancePaise: totals.closingBalance,
        },
      };
    }
}
