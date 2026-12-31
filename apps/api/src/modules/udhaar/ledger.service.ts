import { Injectable } from '@nestjs/common';
import { and, asc, eq, gt, isNull, sql } from 'drizzle-orm';
import {
  creditTransactionItems,
  creditTransactions,
  customers,
  customerExposure,
  loadDebitItems,
  paymentAllocations,
  payments,
  sales,
  reopenPromisesFor,
  reevaluatePromises,
  type SystemAccountCode,
  type TenantTx,
} from '@flowledger/database';
import {
  allocateFifo,
  formatINR,
  localDateInZone,
  sub,
  type Allocation,
  type CustomerCreditLimits,
  type LocalDate,
  type Paise,
} from '@flowledger/domain';
import { AuditService } from '../../common/audit';
import { AppError, invalidState, notFound } from '../../common/errors';
import { JournalService, ReferenceService } from '../../common/journal';
import type { OrgContext } from '../../common/request-context';

export type CreditTxRow = typeof creditTransactions.$inferSelect;
export type PaymentRow = typeof payments.$inferSelect;
export type CustomerRow = typeof customers.$inferSelect;

export interface PostDebitInput {
  customerId: string;
  kind: 'udhaar' | 'opening_balance';
  amount: Paise;
  transactionDate: LocalDate;
  dueDate: LocalDate | null;
  description: string;
  invoiceNumber?: string | null;
  notes?: string | null;
  items?: { name: string; quantity: string; unit?: string | null; amountPaise: Paise }[];
  creditOverride?: Record<string, unknown> | null;
  /**
   * Credit side of the journal when it is not a single line to Sales/Opening equity — e.g. a GST
   * invoice on credit credits Sales (taxable value) and GST output payable (tax). Must sum to `amount`.
   */
  journalCredits?: { account: SystemAccountCode; credit: Paise }[];
}

/**
 * The only code path that writes customer money movements. Every method expects to run
 * inside a tenant transaction in which the customer row is already locked (lockCustomer),
 * so concurrent payments and entries for one customer are serialized.
 */
@Injectable()
export class LedgerService {
  constructor(
    private readonly journal: JournalService,
    private readonly refs: ReferenceService,
    private readonly audit: AuditService,
  ) {}

  today(ctx: Pick<OrgContext, 'timezone'>): LocalDate {
    return localDateInZone(new Date(), ctx.timezone);
  }

  /** Money is recorded when it moves: a business date can be in the past, never in the future. */
  businessDate(ctx: Pick<OrgContext, 'timezone'>, given: LocalDate | undefined): LocalDate {
    const today = this.today(ctx);
    if (given && given > today) throw new AppError('VALIDATION_FAILED', 422, 'The date cannot be in the future');
    return given ?? today;
  }

  /** SELECT … FOR UPDATE on the customer: the serialization point for all of its money movements. */
  async lockCustomer(tx: TenantTx, orgId: string, customerId: string): Promise<CustomerRow> {
    const [c] = await tx
      .select()
      .from(customers)
      .where(and(eq(customers.orgId, orgId), eq(customers.id, customerId), isNull(customers.archivedAt)))
      .for('update');
    if (!c) throw notFound('Customer');
    return c;
  }

  limitsOf(c: CustomerRow): CustomerCreditLimits {
    return {
      creditLimit: c.creditLimitPaise,
      maxOverdueDays: c.maxOverdueDays,
      maxOpenEntries: c.maxOpenEntries,
      creditEnabled: c.creditEnabled,
      allowOverride: c.allowLimitOverride,
    };
  }

  exposure(tx: TenantTx, ctx: OrgContext, customerId: string) {
    return customerExposure(tx, ctx.orgId, customerId, this.today(ctx));
  }

  async postDebit(tx: TenantTx, ctx: OrgContext, input: PostDebitInput): Promise<CreditTxRow> {
    const ref = await this.refs.next(tx, ctx.orgId, input.kind === 'udhaar' ? 'UDH' : 'OPN', input.transactionDate);
    const [entry] = await tx
      .insert(creditTransactions)
      .values({
        orgId: ctx.orgId,
        customerId: input.customerId,
        reference: ref,
        kind: input.kind,
        amountPaise: input.amount,
        transactionDate: input.transactionDate,
        dueDate: input.dueDate,
        description: input.description,
        invoiceNumber: input.invoiceNumber ?? null,
        notes: input.notes ?? null,
        creditOverride: input.creditOverride ?? null,
        createdBy: ctx.userId,
      })
      .returning();
    if (!entry) throw new Error('Failed to insert credit transaction');

    if (input.items?.length) {
      await tx.insert(creditTransactionItems).values(
        input.items.map((it, i) => ({
          orgId: ctx.orgId,
          creditTransactionId: entry.id,
          lineNo: i + 1,
          name: it.name,
          quantity: it.quantity,
          unit: it.unit ?? null,
          amountPaise: it.amountPaise,
        })),
      );
    }

    const journalId = await this.journal.post(tx, {
      orgId: ctx.orgId,
      date: input.transactionDate,
      description: `${ref} ${input.description}`,
      sourceType: 'credit_transaction',
      sourceId: entry.id,
      userId: ctx.userId,
      lines: [
        { account: '1100', customerId: input.customerId, debit: input.amount },
        ...(input.journalCredits?.filter((l) => l.credit > 0) ?? [{ account: input.kind === 'udhaar' ? '4000' : '3000', credit: input.amount }]),
      ],
    });
    await tx.update(creditTransactions).set({ journalEntryId: journalId }).where(eq(creditTransactions.id, entry.id));
    await this.touchCustomer(tx, ctx.orgId, input.customerId);
    // An existing advance (unapplied payment) settles the new entry automatically.
    await this.applyUnapplied(tx, ctx, input.customerId);
    return { ...entry, journalEntryId: journalId };
  }

  /**
   * Reverse a posted debit entry: void its allocations (returning that money to the payments'
   * unapplied pool), mark it reversed, post an equal and opposite reversal entry, then re-apply
   * any freed money to other open entries. The original remains in the ledger for audit.
   * The reversal carries the original's date, so the month it was wrongly in adds up to the truth;
   * `created_at` still records when the correction was made.
   */
  async reverseEntry(
    tx: TenantTx,
    ctx: OrgContext,
    entry: CreditTxRow,
    reason: string,
  ): Promise<{ reversal: CreditTxRow; releasedPaise: Paise }> {
    if (entry.kind === 'reversal') throw invalidState('A reversal entry cannot itself be reversed');
    if (entry.kind === 'payment_reversal') throw invalidState('An undone payment cannot be brought back. Record the payment again instead.');
    if (entry.status !== 'posted') throw invalidState('This entry has already been reversed');
    // Invoice-backed entries change only through credit notes, so the invoice, its GST and the
    // customer ledger can never disagree.
    const [invoice] = await tx
      .select({ invoiceNumber: sales.invoiceNumber })
      .from(sales)
      .where(and(eq(sales.orgId, ctx.orgId), eq(sales.creditTransactionId, entry.id)));
    if (invoice) {
      throw invalidState(`This entry is invoice ${invoice.invoiceNumber}. Issue a credit note for returns or corrections instead.`);
    }

    await this.assertNoDiscount(tx, entry.id);

    const active = await tx
      .select()
      .from(paymentAllocations)
      .where(and(eq(paymentAllocations.creditTransactionId, entry.id), isNull(paymentAllocations.voidedAt)));
    let released: Paise = 0;
    for (const a of active) {
      await tx
        .update(paymentAllocations)
        .set({ voidedAt: new Date(), voidReason: `Entry ${entry.reference} corrected: ${reason}`.slice(0, 500) })
        .where(eq(paymentAllocations.id, a.id));
      await tx
        .update(payments)
        .set({ unappliedPaise: sql`${payments.unappliedPaise} + ${a.amountPaise}` })
        .where(eq(payments.id, a.paymentId));
      released += a.amountPaise;
    }

    await tx
      .update(creditTransactions)
      .set({ status: 'reversed', ackStatus: 'corrected' })
      .where(eq(creditTransactions.id, entry.id));

    const reversalDate = entry.transactionDate;
    const ref = await this.refs.next(tx, ctx.orgId, 'REV', reversalDate);
    const [reversal] = await tx
      .insert(creditTransactions)
      .values({
        orgId: ctx.orgId,
        customerId: entry.customerId,
        reference: ref,
        kind: 'reversal',
        amountPaise: entry.amountPaise,
        transactionDate: reversalDate,
        description: `Reversal of ${entry.reference}: ${reason}`.slice(0, 200),
        reversesId: entry.id,
        // A reversal is a shop-side correction, not something the customer must confirm.
        ackStatus: 'cancelled',
        createdBy: ctx.userId,
      })
      .returning();
    if (!reversal) throw new Error('Failed to insert reversal');

    const journalId = await this.journal.postReversalOf(tx, entry.journalEntryId, {
      orgId: ctx.orgId,
      date: reversalDate,
      description: `${ref} reverses ${entry.reference}`,
      sourceType: entry.kind === 'refund' ? 'refund' : 'credit_transaction',
      sourceId: reversal.id,
      userId: ctx.userId,
    });
    await tx.update(creditTransactions).set({ journalEntryId: journalId }).where(eq(creditTransactions.id, reversal.id));

    await this.audit.record(tx, {
      orgId: ctx.orgId,
      actorType: 'user',
      actorUserId: ctx.userId,
      action: entry.kind === 'refund' ? 'payment.refund_undone' : 'udhaar.reversed',
      entityType: 'credit_transaction',
      entityId: entry.id,
      summary: `Reversed ${entry.reference} (${formatINR(entry.amountPaise)}) with ${ref}`,
      metadata: { reason, reversalId: reversal.id, releasedFromPaymentsPaise: released },
      ipHash: ctx.ipHash,
    });
    await this.applyUnapplied(tx, ctx, entry.customerId);
    await this.touchCustomer(tx, ctx.orgId, entry.customerId);
    return { reversal: { ...reversal, journalEntryId: journalId }, releasedPaise: released };
  }

  /** A discount belongs to the entry it was given on; changing the entry under it would turn the discount into money. */
  async assertNoDiscount(tx: TenantTx, creditTransactionId: string): Promise<void> {
    const [d] = await tx
      .select({ reference: payments.reference })
      .from(paymentAllocations)
      .innerJoin(payments, eq(payments.id, paymentAllocations.paymentId))
      .where(and(eq(paymentAllocations.creditTransactionId, creditTransactionId), isNull(paymentAllocations.voidedAt), eq(payments.method, 'waiver')));
    if (d) throw invalidState(`A discount (${d.reference}) was given on this entry. Undo the discount first.`);
  }

  /**
   * Undo a payment or a discount. What it had settled opens again, the row stays and is marked, and an equal debit
   * entry takes its money out of the balance. Other advance money then settles what opened up.
   */
  async reversePayment(tx: TenantTx, ctx: OrgContext, payment: PaymentRow, reason: string, date: LocalDate): Promise<CreditTxRow> {
    if (payment.method === 'credit_note') throw invalidState('This is a credit note for returned goods, not a payment.');
    if (payment.reversedAt) throw invalidState('This has already been undone');
    const discount = payment.method === 'waiver';
    const now = new Date();
    await tx
      .update(paymentAllocations)
      .set({ voidedAt: now, voidReason: `${payment.reference} undone: ${reason}`.slice(0, 500) })
      .where(and(eq(paymentAllocations.paymentId, payment.id), isNull(paymentAllocations.voidedAt)));
    await tx
      .update(payments)
      .set({ reversedAt: now, reversedBy: ctx.userId, reversalReason: reason, unappliedPaise: 0 })
      .where(eq(payments.id, payment.id));

    const reference = await this.refs.next(tx, ctx.orgId, 'PRV', date);
    const [entry] = await tx
      .insert(creditTransactions)
      .values({
        orgId: ctx.orgId,
        customerId: payment.customerId,
        reference,
        kind: 'payment_reversal',
        amountPaise: payment.amountPaise,
        transactionDate: date,
        description: `${discount ? 'Discount' : 'Payment'} ${payment.reference} undone: ${reason}`.slice(0, 200),
        reversesPaymentId: payment.id,
        ackStatus: 'cancelled',
        createdBy: ctx.userId,
      })
      .returning();
    if (!entry) throw new Error('Failed to insert payment reversal');
    await this.insertAllocations(tx, ctx, payment.id, [{ itemId: entry.id, amount: payment.amountPaise }]);
    const journalEntryId = await this.journal.postReversalOf(tx, payment.journalEntryId, {
      orgId: ctx.orgId,
      date,
      description: `${reference} undoes ${payment.reference}`,
      sourceType: discount ? 'discount' : 'payment_reversal',
      sourceId: entry.id,
      userId: ctx.userId,
    });
    await tx.update(creditTransactions).set({ journalEntryId }).where(eq(creditTransactions.id, entry.id));

    await this.applyUnapplied(tx, ctx, payment.customerId);
    if (!discount) await reopenPromisesFor(tx, ctx.orgId, payment);
    await reevaluatePromises(tx, ctx.orgId, payment.customerId, this.today(ctx));
    await this.touchCustomer(tx, ctx.orgId, payment.customerId);
    return { ...entry, journalEntryId };
  }

  /** Give advance money back. It is taken from the oldest advance first and can never exceed what is held. */
  async refundAdvance(
    tx: TenantTx,
    ctx: OrgContext,
    input: { customerId: string; amount: Paise; method: NonNullable<CreditTxRow['settlementMethod']>; date: LocalDate; externalReference?: string | null; notes?: string | null },
  ): Promise<CreditTxRow> {
    const held = await tx
      .select()
      .from(payments)
      .where(and(eq(payments.orgId, ctx.orgId), eq(payments.customerId, input.customerId), gt(payments.unappliedPaise, 0)))
      .orderBy(asc(payments.paymentDate), asc(payments.createdAt));
    const available = held.reduce((s, p) => s + p.unappliedPaise, 0);
    if (input.amount > available) {
      throw invalidState(available > 0 ? `You hold only ${formatINR(available)} in advance for this customer` : 'You hold no advance for this customer');
    }
    const reference = await this.refs.next(tx, ctx.orgId, 'RFD', input.date);
    const [entry] = await tx
      .insert(creditTransactions)
      .values({
        orgId: ctx.orgId,
        customerId: input.customerId,
        reference,
        kind: 'refund',
        settlementMethod: input.method,
        amountPaise: input.amount,
        transactionDate: input.date,
        description: `Advance returned (${input.method.replace('_', ' ').toUpperCase()}${input.externalReference ? `, ref ${input.externalReference}` : ''})`,
        notes: input.notes ?? null,
        ackStatus: 'cancelled',
        createdBy: ctx.userId,
      })
      .returning();
    if (!entry) throw new Error('Failed to insert refund');
    let left = input.amount;
    for (const p of held) {
      const take = Math.min(left, p.unappliedPaise);
      if (take <= 0) break;
      await this.insertAllocations(tx, ctx, p.id, [{ itemId: entry.id, amount: take }]);
      await tx.update(payments).set({ unappliedPaise: p.unappliedPaise - take }).where(eq(payments.id, p.id));
      left -= take;
    }
    const journalEntryId = await this.journal.post(tx, {
      orgId: ctx.orgId,
      date: input.date,
      description: `${reference} advance returned`,
      sourceType: 'refund',
      sourceId: entry.id,
      userId: ctx.userId,
      lines: [
        { account: '1100', customerId: input.customerId, debit: input.amount },
        { account: input.method === 'cash' ? '1000' : '1010', credit: input.amount },
      ],
    });
    await tx.update(creditTransactions).set({ journalEntryId }).where(eq(creditTransactions.id, entry.id));
    await this.touchCustomer(tx, ctx.orgId, input.customerId);
    return { ...entry, journalEntryId };
  }

  /** Apply unapplied payment money (oldest payment first) to open entries, FIFO. */
  async applyUnapplied(tx: TenantTx, ctx: Pick<OrgContext, 'orgId' | 'userId'>, customerId: string): Promise<void> {
    const withCredit = await tx
      .select()
      .from(payments)
      .where(and(eq(payments.orgId, ctx.orgId), eq(payments.customerId, customerId), gt(payments.unappliedPaise, 0)))
      .orderBy(asc(payments.paymentDate), asc(payments.createdAt));
    if (!withCredit.length) return;

    let items = await loadDebitItems(tx, ctx.orgId, customerId);
    for (const p of withCredit) {
      const { allocations, unapplied } = allocateFifo(items, p.unappliedPaise);
      if (!allocations.length) break;
      await this.insertAllocations(tx, ctx, p.id, allocations);
      await tx.update(payments).set({ unappliedPaise: unapplied }).where(eq(payments.id, p.id));
      items = items.map((i) => {
        const a = allocations.find((x) => x.itemId === i.id);
        return a ? { ...i, allocated: i.allocated + a.amount } : i;
      });
    }
  }

  async insertAllocations(
    tx: TenantTx,
    ctx: Pick<OrgContext, 'orgId' | 'userId'>,
    paymentId: string,
    allocations: Allocation[],
  ): Promise<void> {
    if (!allocations.length) return;
    await tx.insert(paymentAllocations).values(
      allocations.map((a) => ({
        orgId: ctx.orgId,
        paymentId,
        creditTransactionId: a.itemId,
        amountPaise: a.amount,
        createdBy: ctx.userId,
      })),
    );
  }

  async touchCustomer(tx: TenantTx, orgId: string, customerId: string): Promise<void> {
    await tx
      .update(customers)
      .set({ lastActivityAt: new Date(), updatedAt: new Date() })
      .where(and(eq(customers.orgId, orgId), eq(customers.id, customerId)));
  }

  openOf(amount: Paise, allocated: Paise): Paise {
    return sub(amount, allocated);
  }
}
