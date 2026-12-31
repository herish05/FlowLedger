import { Injectable } from '@nestjs/common';
import { and, desc, eq, inArray, ne, notInArray, sql, type SQL } from 'drizzle-orm';
import {
  createPaymentSchema,
  discountSchema,
  listPaymentsQuery,
  refundAdvanceSchema,
  undoPaymentSchema,
  type CorrectionResponse,
  type CreatePaymentResponse,
  type Paginated,
  type PaymentDto,
} from '@flowledger/contracts';
import {
  creditTransactions,
  cancelQueuedReminders,
  customerBalance,
  customers,
  loadDebitItems,
  NON_CASH_METHODS,
  paymentAllocations,
  payments,
  reevaluatePromises,
  type TenantTx,
} from '@flowledger/database';
import { allocateFifo, compareForAllocation, formatINR, validateManualAllocations } from '@flowledger/domain';
import type { z } from 'zod';
import { AuditService } from '../../common/audit';
import { DbService } from '../../common/db';
import { AppError, notFound } from '../../common/errors';
import { IdempotencyService } from '../../common/idempotency';
import { JournalService, ReferenceService } from '../../common/journal';
import type { OrgContext } from '../../common/request-context';
import { LedgerService, type CustomerRow } from '../udhaar/ledger.service';

type CreateInput = z.output<typeof createPaymentSchema>;

export async function loadPaymentDtos(
  tx: TenantTx,
  orgId: string,
  where: SQL | undefined,
  opts: { limit?: number; offset?: number } = {},
): Promise<PaymentDto[]> {
  const rows = await tx
    .select({ p: payments, customerName: customers.name })
    .from(payments)
    .innerJoin(customers, eq(customers.id, payments.customerId))
    .where(and(eq(payments.orgId, orgId), ne(payments.method, 'credit_note'), where))
    .orderBy(desc(payments.paymentDate), desc(payments.createdAt))
    .limit(opts.limit ?? 1000)
    .offset(opts.offset ?? 0);
  const ids = rows.map((r) => r.p.id);
  const allocs = ids.length
    ? await tx
        .select({ a: paymentAllocations, ref: creditTransactions.reference, kind: creditTransactions.kind })
        .from(paymentAllocations)
        .innerJoin(creditTransactions, eq(creditTransactions.id, paymentAllocations.creditTransactionId))
        .where(and(eq(paymentAllocations.orgId, orgId), inArray(paymentAllocations.paymentId, ids)))
        .orderBy(paymentAllocations.createdAt)
    : [];
  const undoneIds = rows.filter((r) => r.p.reversedAt).map((r) => r.p.id);
  const undone = undoneIds.length
    ? await tx
        .select({ paymentId: creditTransactions.reversesPaymentId, reference: creditTransactions.reference })
        .from(creditTransactions)
        .where(and(eq(creditTransactions.orgId, orgId), inArray(creditTransactions.reversesPaymentId, undoneIds)))
    : [];
  return rows.map(({ p, customerName }) => ({
    id: p.id,
    reference: p.reference,
    customerId: p.customerId,
    customerName,
    amountPaise: p.amountPaise,
    unappliedPaise: p.unappliedPaise,
    method: p.method,
    paymentDate: p.paymentDate,
    externalReference: p.externalReference,
    notes: p.notes,
    allocations: allocs
      // The line that cancels an undone payment against its own reversal is bookkeeping, not a settled entry.
      .filter((x) => x.a.paymentId === p.id && x.kind !== 'payment_reversal')
      .map(({ a, ref }) => ({
        id: a.id,
        creditTransactionId: a.creditTransactionId,
        creditReference: ref,
        amountPaise: a.amountPaise,
        voidedAt: a.voidedAt?.toISOString() ?? null,
        voidReason: a.voidReason,
        createdAt: a.createdAt.toISOString(),
      })),
    recordedBy: p.recordedBy,
    createdAt: p.createdAt.toISOString(),
    reversal: p.reversedAt
      ? { reference: undone.find((u) => u.paymentId === p.id)?.reference ?? '', reason: p.reversalReason ?? '', at: p.reversedAt.toISOString() }
      : null,
  }));
}

@Injectable()
export class PaymentsService {
  constructor(
    private readonly db: DbService,
    private readonly ledger: LedgerService,
    private readonly journal: JournalService,
    private readonly refs: ReferenceService,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
  ) {}

  /**
   * Record a received payment. Only staff-recorded payments are accepted here, and they are
   * treated as verified by the person recording them. Gateway payments (future) start 'pending'
   * and are never counted until the provider confirms them.
   */
  async create(ctx: OrgContext, input: CreateInput, idempotencyKey: string): Promise<CreatePaymentResponse & { replayed: boolean }> {
    const { body, replayed } = await this.db.tx(ctx, (tx) =>
      this.idempotency.run(tx, ctx.orgId, 'payments.create', idempotencyKey, input, () => this.createInTx(tx, ctx, input)),
    );
    return { ...body, replayed };
  }

  /** Used only after a payment gateway's verified confirmation (never for unverified claims). */
  recordVerifiedInTx(tx: TenantTx, ctx: OrgContext, input: CreateInput): Promise<CreatePaymentResponse> {
    return this.createInTx(tx, ctx, input);
  }

  private async createInTx(tx: TenantTx, ctx: OrgContext, input: CreateInput): Promise<CreatePaymentResponse> {
    const customer = await this.ledger.lockCustomer(tx, ctx.orgId, input.customerId);
    const items = await loadDebitItems(tx, ctx.orgId, customer.id);
    const result = input.allocations?.length
      ? validateManualAllocations(
          items,
          input.amountPaise,
          input.allocations.map((a) => ({ itemId: a.creditTransactionId, amount: a.amountPaise })),
        )
      : allocateFifo(items, input.amountPaise);

    const paymentDate = this.ledger.businessDate(ctx, input.paymentDate);
    const reference = await this.refs.next(tx, ctx.orgId, 'PAY', paymentDate);
    const [payment] = await tx
      .insert(payments)
      .values({
        orgId: ctx.orgId,
        customerId: customer.id,
        reference,
        amountPaise: input.amountPaise,
        unappliedPaise: result.unapplied,
        method: input.method,
        paymentDate,
        externalReference: input.externalReference ?? null,
        notes: input.notes ?? null,
        recordedBy: ctx.userId,
      })
      .returning();
    if (!payment) throw new Error('Failed to insert payment');
    await this.ledger.insertAllocations(tx, ctx, payment.id, result.allocations);

    const journalId = await this.journal.post(tx, {
      orgId: ctx.orgId,
      date: paymentDate,
      description: `${reference} payment from ${customer.name}`,
      sourceType: 'payment',
      sourceId: payment.id,
      userId: ctx.userId,
      lines: [
        { account: input.method === 'cash' ? '1000' : '1010', debit: input.amountPaise },
        { account: '1100', customerId: customer.id, credit: input.amountPaise },
      ],
    });
    await tx.update(payments).set({ journalEntryId: journalId }).where(eq(payments.id, payment.id));

    const discount = input.discountPaise
      ? await this.discountInTx(tx, ctx, customer, {
          amountPaise: input.discountPaise,
          date: paymentDate,
          reason: `Settled with ${reference}`,
          first: result.allocations.map((a) => a.itemId),
        })
      : null;
    await reevaluatePromises(tx, ctx.orgId, customer.id, this.ledger.today(ctx));
    const balanceAfter = await customerBalance(tx, ctx.orgId, customer.id);
    // A settled balance must never be reminded: cancel anything queued but not yet sent.
    if (balanceAfter <= 0) await cancelQueuedReminders(tx, ctx.orgId, customer.id, 'Balance settled before sending');
    await this.ledger.touchCustomer(tx, ctx.orgId, customer.id);
    await this.audit.record(tx, {
      orgId: ctx.orgId,
      actorType: 'user',
      actorUserId: ctx.userId,
      action: 'payment.recorded',
      entityType: 'payment',
      entityId: payment.id,
      summary: `Recorded ${input.method.toUpperCase()} payment ${reference} of ${formatINR(input.amountPaise)} from ${customer.name}`,
      metadata: {
        amountPaise: input.amountPaise,
        allocations: result.allocations,
        unappliedPaise: result.unapplied,
        manualAllocation: Boolean(input.allocations?.length),
      },
      ipHash: ctx.ipHash,
    });
    await this.audit.event(tx, ctx.orgId, 'payment.recorded', 'payment', payment.id, {
      customerId: customer.id,
      amountPaise: input.amountPaise,
    });

    const [dto] = await loadPaymentDtos(tx, ctx.orgId, eq(payments.id, payment.id));
    return { payment: dto!, discount, balanceAfterPaise: balanceAfter };
  }

  /** Discount or bad debt: the shop gives up part of the balance. It settles entries but is never counted as money. */
  private async discountInTx(
    tx: TenantTx,
    ctx: OrgContext,
    customer: CustomerRow,
    input: { amountPaise: number; date: string; reason: string; first: string[] },
  ): Promise<PaymentDto> {
    if (!ctx.permissions.has('payments.waive')) throw new AppError('FORBIDDEN', 403, 'You are not allowed to give a discount. Ask a manager or owner.');
    const balance = await customerBalance(tx, ctx.orgId, customer.id);
    if (input.amountPaise > balance) {
      throw new AppError('VALIDATION_FAILED', 422, balance > 0 ? `The discount cannot be more than the ${formatINR(balance)} still owed` : 'Nothing is owed on this account');
    }
    // Entries named by the caller first, then oldest due first.
    const items = (await loadDebitItems(tx, ctx.orgId, customer.id)).sort(compareForAllocation);
    let left = input.amountPaise;
    const allocations: { itemId: string; amount: number }[] = [];
    for (const i of [...items.filter((x) => input.first.includes(x.id)), ...items.filter((x) => !input.first.includes(x.id))]) {
      const take = Math.min(left, i.amount - i.allocated);
      if (take > 0) allocations.push({ itemId: i.id, amount: take });
      left -= take;
      if (left === 0) break;
    }
    const reference = await this.refs.next(tx, ctx.orgId, 'DSC', input.date);
    const [row] = await tx
      .insert(payments)
      .values({
        orgId: ctx.orgId,
        customerId: customer.id,
        reference,
        amountPaise: input.amountPaise,
        unappliedPaise: 0,
        method: 'waiver',
        paymentDate: input.date,
        notes: input.reason,
        recordedBy: ctx.userId,
      })
      .returning();
    if (!row) throw new Error('Failed to insert discount');
    await this.ledger.insertAllocations(tx, ctx, row.id, allocations);
    const journalEntryId = await this.journal.post(tx, {
      orgId: ctx.orgId,
      date: input.date,
      description: `${reference} discount to ${customer.name}`,
      sourceType: 'discount',
      sourceId: row.id,
      userId: ctx.userId,
      lines: [
        { account: '5200', debit: input.amountPaise },
        { account: '1100', customerId: customer.id, credit: input.amountPaise },
      ],
    });
    await tx.update(payments).set({ journalEntryId }).where(eq(payments.id, row.id));
    await this.audit.record(tx, {
      orgId: ctx.orgId,
      actorType: 'user',
      actorUserId: ctx.userId,
      action: 'payment.discount_given',
      entityType: 'payment',
      entityId: row.id,
      summary: `Gave ${customer.name} a discount of ${formatINR(input.amountPaise)} (${reference})`,
      metadata: { reason: input.reason, allocations },
      ipHash: ctx.ipHash,
    });
    const [dto] = await loadPaymentDtos(tx, ctx.orgId, eq(payments.id, row.id));
    return dto!;
  }

  async discount(ctx: OrgContext, input: z.output<typeof discountSchema>, key: string) {
    const { body, replayed } = await this.db.tx(ctx, (tx) =>
      this.idempotency.run(tx, ctx.orgId, 'payments.discount', key, input, async () => {
        const date = this.ledger.businessDate(ctx, input.discountDate);
        const customer = await this.ledger.lockCustomer(tx, ctx.orgId, input.customerId);
        const discount = await this.discountInTx(tx, ctx, customer, {
          amountPaise: input.amountPaise,
          date,
          reason: input.reason,
          first: input.creditTransactionId ? [input.creditTransactionId] : [],
        });
        await reevaluatePromises(tx, ctx.orgId, customer.id, this.ledger.today(ctx));
        const balanceAfterPaise = await customerBalance(tx, ctx.orgId, customer.id);
        if (balanceAfterPaise <= 0) await cancelQueuedReminders(tx, ctx.orgId, customer.id, 'Balance settled before sending');
        await this.ledger.touchCustomer(tx, ctx.orgId, customer.id);
        return { discount, balanceAfterPaise };
      }),
    );
    return { ...body, replayed };
  }

  /** Undo a payment or a discount. */
  async undo(ctx: OrgContext, id: string, input: z.output<typeof undoPaymentSchema>, key: string): Promise<CorrectionResponse & { replayed: boolean }> {
    const { body, replayed } = await this.db.tx(ctx, (tx) =>
      this.idempotency.run(tx, ctx.orgId, `payments.undo:${id}`, key, input, async () => {
        const [peek] = await tx.select({ customerId: payments.customerId }).from(payments).where(and(eq(payments.orgId, ctx.orgId), eq(payments.id, id)));
        if (!peek) throw notFound('Payment');
        const customer = await this.ledger.lockCustomer(tx, ctx.orgId, peek.customerId);
        const [payment] = await tx.select().from(payments).where(eq(payments.id, id));
        const today = this.ledger.today(ctx);
        const entry = await this.ledger.reversePayment(tx, ctx, payment!, input.reason, input.cause === 'returned' ? today : payment!.paymentDate);
        const what = payment!.method === 'waiver' ? 'discount' : 'payment';
        await this.audit.record(tx, {
          orgId: ctx.orgId,
          actorType: 'user',
          actorUserId: ctx.userId,
          action: `payment.${what === 'discount' ? 'discount_undone' : 'reversed'}`,
          entityType: 'payment',
          entityId: id,
          summary: `Undid ${what} ${payment!.reference} of ${formatINR(payment!.amountPaise)} from ${customer.name}`,
          metadata: { reason: input.reason, cause: input.cause, reversalId: entry.id },
          ipHash: ctx.ipHash,
        });
        await this.audit.event(tx, ctx.orgId, 'payment.reversed', 'payment', id, { customerId: customer.id, amountPaise: payment!.amountPaise });
        return { reference: entry.reference, entryId: entry.id, customerId: customer.id, balanceAfterPaise: await customerBalance(tx, ctx.orgId, customer.id) };
      }),
    );
    return { ...body, replayed };
  }

  async refund(ctx: OrgContext, input: z.output<typeof refundAdvanceSchema>, key: string): Promise<CorrectionResponse & { replayed: boolean }> {
    const { body, replayed } = await this.db.tx(ctx, (tx) =>
      this.idempotency.run(tx, ctx.orgId, 'payments.refund', key, input, async () => {
        const date = this.ledger.businessDate(ctx, input.refundDate);
        const customer = await this.ledger.lockCustomer(tx, ctx.orgId, input.customerId);
        const entry = await this.ledger.refundAdvance(tx, ctx, { ...input, customerId: customer.id, amount: input.amountPaise, date });
        await this.audit.record(tx, {
          orgId: ctx.orgId,
          actorType: 'user',
          actorUserId: ctx.userId,
          action: 'payment.refunded',
          entityType: 'credit_transaction',
          entityId: entry.id,
          summary: `Returned an advance of ${formatINR(entry.amountPaise)} to ${customer.name} (${entry.reference})`,
          metadata: { method: input.method, notes: input.notes },
          ipHash: ctx.ipHash,
        });
        return { reference: entry.reference, entryId: entry.id, customerId: customer.id, balanceAfterPaise: await customerBalance(tx, ctx.orgId, customer.id) };
      }),
    );
    return { ...body, replayed };
  }

  async undoRefund(ctx: OrgContext, id: string, reason: string, key: string): Promise<CorrectionResponse & { replayed: boolean }> {
    const { body, replayed } = await this.db.tx(ctx, (tx) =>
      this.idempotency.run(tx, ctx.orgId, `payments.undo_refund:${id}`, key, { reason }, async () => {
        const mine = and(eq(creditTransactions.orgId, ctx.orgId), eq(creditTransactions.id, id), eq(creditTransactions.kind, 'refund'));
        const [peek] = await tx.select({ customerId: creditTransactions.customerId }).from(creditTransactions).where(mine);
        if (!peek) throw notFound('Refund');
        await this.ledger.lockCustomer(tx, ctx.orgId, peek.customerId);
        const [entry] = await tx.select().from(creditTransactions).where(mine);
        const { reversal } = await this.ledger.reverseEntry(tx, ctx, entry!, reason);
        return { reference: reversal.reference, entryId: reversal.id, customerId: peek.customerId, balanceAfterPaise: await customerBalance(tx, ctx.orgId, peek.customerId) };
      }),
    );
    return { ...body, replayed };
  }

  list(ctx: OrgContext, query: z.output<typeof listPaymentsQuery>): Promise<Paginated<PaymentDto>> {
    return this.db.tx(ctx, async (tx) => {
      const where = and(
        query.includeAdjustments ? undefined : notInArray(payments.method, [...NON_CASH_METHODS]),
        query.customerId ? eq(payments.customerId, query.customerId) : undefined,
        query.method ? eq(payments.method, query.method) : undefined,
      );
      const [count] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(payments)
        .where(and(eq(payments.orgId, ctx.orgId), where));
      const items = await loadPaymentDtos(tx, ctx.orgId, where, {
        limit: query.pageSize,
        offset: (query.page - 1) * query.pageSize,
      });
      return { items, page: query.page, pageSize: query.pageSize, total: count?.n ?? 0 };
    });
  }

  get(ctx: OrgContext, id: string): Promise<PaymentDto> {
    return this.db.tx(ctx, async (tx) => {
      const [dto] = await loadPaymentDtos(tx, ctx.orgId, eq(payments.id, id));
      if (!dto) throw notFound('Payment');
      return dto;
    });
  }
}
