import { Injectable } from '@nestjs/common';
import { and, asc, eq, gt, ilike, isNull, or, sql, type SQL } from 'drizzle-orm';
import {
  createBillSchema,
  createSupplierPaymentSchema,
  listBillsQuery,
  listSupplierPaymentsQuery,
  undoPaymentSchema,
  type BillDto,
  type Paginated,
  type PayablesSummary,
  type SupplierPaymentDto,
} from '@flowledger/contracts';
import {
  purchaseItems,
  purchases,
  supplierPaymentAllocations,
  supplierPayments,
  suppliers,
  type TenantTx,
} from '@flowledger/database';
import {
  addDays,
  ageItems,
  allocateFifo,
  formatINR,
  localDateInZone,
  validateManualAllocations,
  type Allocation,
  type OpenItem,
} from '@flowledger/domain';
import type { z } from 'zod';
import { AuditService } from '../../common/audit';
import { DbService } from '../../common/db';
import { AppError, invalidState, notFound } from '../../common/errors';
import { IdempotencyService } from '../../common/idempotency';
import { JournalService, ReferenceService } from '../../common/journal';
import type { OrgContext } from '../../common/request-context';
import {
  billPaidSql,
  loadBillDtos,
  loadBillItems,
  loadSupplierPaymentDtos,
  openBillsForOrg,
  supplierBalance,
  supplierBalances,
} from './payables.queries';

type SupplierRow = typeof suppliers.$inferSelect;

const cashAccount = (method: string) => (method === 'cash' ? '1000' : '1010');

/**
 * Accounts payable: supplier bills, reversals and supplier payments.
 * Same guarantees as the receivable side: supplier row lock, sub-ledger + journal in one transaction,
 * FIFO or manual allocation, idempotent payments, corrections by reversal only.
 */
@Injectable()
export class PayablesService {
  constructor(
    private readonly db: DbService,
    private readonly journal: JournalService,
    private readonly refs: ReferenceService,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
  ) {}

  today(ctx: OrgContext) {
    return localDateInZone(new Date(), ctx.timezone);
  }

  private businessDate(ctx: OrgContext, given: string | undefined): string {
    const today = this.today(ctx);
    if (given && given > today) throw new AppError('VALIDATION_FAILED', 422, 'The date cannot be in the future');
    return given ?? today;
  }

  async lockSupplier(tx: TenantTx, orgId: string, supplierId: string): Promise<SupplierRow> {
    const [s] = await tx
      .select()
      .from(suppliers)
      .where(and(eq(suppliers.orgId, orgId), eq(suppliers.id, supplierId), isNull(suppliers.archivedAt)))
      .for('update');
    if (!s) throw notFound('Supplier');
    return s;
  }

  // ------------------------------------------------------------------ Bills

  async createBill(ctx: OrgContext, input: z.output<typeof createBillSchema>, key: string): Promise<{ bill: BillDto; replayed: boolean }> {
    const { body, replayed } = await this.db.tx(ctx, (tx) =>
      this.idempotency.run(tx, ctx.orgId, 'bills.create', key, input, () => this.createBillInTx(tx, ctx, input)),
    );
    return { bill: body, replayed };
  }

  private async createBillInTx(tx: TenantTx, ctx: OrgContext, input: z.output<typeof createBillSchema>): Promise<BillDto> {
    {
      const supplier = await this.lockSupplier(tx, ctx.orgId, input.supplierId);
      const billDate = this.businessDate(ctx, input.billDate);
      const dueDate = input.dueDate ?? (supplier.paymentTermsDays != null ? addDays(billDate, supplier.paymentTermsDays) : null);
      const reference = await this.refs.next(tx, ctx.orgId, 'BIL', billDate);
      const [bill] = await tx
        .insert(purchases)
        .values({
          orgId: ctx.orgId,
          supplierId: supplier.id,
          reference,
          kind: 'bill',
          billNumber: input.billNumber ?? null,
          billDate,
          dueDate,
          amountPaise: input.amountPaise,
          description: input.description,
          notes: input.notes ?? null,
          createdBy: ctx.userId,
        })
        .returning();
      if (!bill) throw new Error('Failed to insert bill');
      if (input.items?.length) {
        await tx.insert(purchaseItems).values(
          input.items.map((it, i) => ({
            orgId: ctx.orgId,
            purchaseId: bill.id,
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
        date: billDate,
        description: `${reference} bill from ${supplier.name}`,
        sourceType: 'purchase',
        sourceId: bill.id,
        userId: ctx.userId,
        lines: [
          { account: '5100', debit: input.amountPaise },
          { account: '2000', supplierId: supplier.id, credit: input.amountPaise },
        ],
      });
      await tx.update(purchases).set({ journalEntryId: journalId }).where(eq(purchases.id, bill.id));
      await this.applyUnapplied(tx, ctx, supplier.id);
      await this.audit.record(tx, {
        orgId: ctx.orgId,
        actorType: 'user',
        actorUserId: ctx.userId,
        action: 'payables.bill_recorded',
        entityType: 'purchase',
        entityId: bill.id,
        summary: `Recorded bill ${reference}${input.billNumber ? ` (${input.billNumber})` : ''} of ${formatINR(input.amountPaise)} from ${supplier.name}`,
        metadata: { amountPaise: input.amountPaise, supplierId: supplier.id },
        ipHash: ctx.ipHash,
      });
      const [dto] = await loadBillDtos(tx, ctx.orgId, eq(purchases.id, bill.id));
      return dto!;
    }
  }

  /** Reverse a bill: void its allocations (money returns to the payments' unapplied pool), post an equal opposite entry. */
  reverseBill(ctx: OrgContext, id: string, reason: string): Promise<{ original: BillDto; reversal: BillDto }> {
    return this.db.tx(ctx, async (tx) => {
      const [peek] = await tx
        .select({ supplierId: purchases.supplierId })
        .from(purchases)
        .where(and(eq(purchases.orgId, ctx.orgId), eq(purchases.id, id)));
      if (!peek) throw notFound('Bill');
      const supplier = await this.lockSupplier(tx, ctx.orgId, peek.supplierId);
      const [bill] = await tx.select().from(purchases).where(eq(purchases.id, id));
      if (!bill) throw notFound('Bill');
      if (bill.kind !== 'bill') throw invalidState('A reversal cannot itself be reversed');
      if (bill.status === 'reversed') throw invalidState('This bill has already been reversed');

      const active = await tx
        .select()
        .from(supplierPaymentAllocations)
        .where(and(eq(supplierPaymentAllocations.purchaseId, bill.id), isNull(supplierPaymentAllocations.voidedAt)));
      for (const a of active) {
        await tx
          .update(supplierPaymentAllocations)
          .set({ voidedAt: new Date(), voidReason: `Bill ${bill.reference} reversed: ${reason}`.slice(0, 500) })
          .where(eq(supplierPaymentAllocations.id, a.id));
        await tx
          .update(supplierPayments)
          .set({ unappliedPaise: sql`${supplierPayments.unappliedPaise} + ${a.amountPaise}` })
          .where(eq(supplierPayments.id, a.paymentId));
      }
      await tx.update(purchases).set({ status: 'reversed' }).where(eq(purchases.id, bill.id));

      // Taken back on its own date, so the month it was wrongly in stays true.
      const date = bill.billDate;
      const reference = await this.refs.next(tx, ctx.orgId, 'BRV', date);
      const [rev] = await tx
        .insert(purchases)
        .values({
          orgId: ctx.orgId,
          supplierId: bill.supplierId,
          reference,
          kind: 'reversal',
          billDate: date,
          amountPaise: bill.amountPaise,
          description: `Reversal of ${bill.reference}: ${reason}`.slice(0, 200),
          reversesId: bill.id,
          createdBy: ctx.userId,
        })
        .returning();
      if (!rev) throw new Error('Failed to insert bill reversal');
      const journalId = await this.journal.post(tx, {
        orgId: ctx.orgId,
        date,
        description: `${reference} reverses ${bill.reference}`,
        sourceType: 'purchase',
        sourceId: rev.id,
        userId: ctx.userId,
        lines: [
          { account: '2000', supplierId: bill.supplierId, debit: bill.amountPaise },
          { account: '5100', credit: bill.amountPaise },
        ],
      });
      await tx.update(purchases).set({ journalEntryId: journalId }).where(eq(purchases.id, rev.id));
      await this.applyUnapplied(tx, ctx, bill.supplierId);
      await this.audit.record(tx, {
        orgId: ctx.orgId,
        actorType: 'user',
        actorUserId: ctx.userId,
        action: 'payables.bill_reversed',
        entityType: 'purchase',
        entityId: bill.id,
        summary: `Reversed bill ${bill.reference} (${formatINR(bill.amountPaise)}) from ${supplier.name}`,
        metadata: { reason, reversalId: rev.id },
        ipHash: ctx.ipHash,
      });
      const dtos = await loadBillDtos(tx, ctx.orgId, or(eq(purchases.id, bill.id), eq(purchases.id, rev.id)));
      return { original: dtos.find((d) => d.id === bill.id)!, reversal: dtos.find((d) => d.id === rev.id)! };
    });
  }

  listBills(ctx: OrgContext, q: z.output<typeof listBillsQuery>): Promise<Paginated<BillDto>> {
    return this.db.tx(ctx, async (tx) => {
      const conds: (SQL | undefined)[] = [];
      if (q.supplierId) conds.push(eq(purchases.supplierId, q.supplierId));
      const postedBill = and(eq(purchases.kind, 'bill'), eq(purchases.status, 'posted'));
      if (q.status === 'reversed') conds.push(eq(purchases.status, 'reversed'));
      if (q.status === 'open') conds.push(postedBill, sql`${purchases.amountPaise} > ${billPaidSql}`);
      if (q.status === 'paid') conds.push(postedBill, sql`${purchases.amountPaise} = ${billPaidSql}`);
      if (q.status === 'overdue') {
        conds.push(postedBill, sql`${purchases.amountPaise} > ${billPaidSql}`, sql`${purchases.dueDate} < ${this.today(ctx)}`);
      }
      if (q.search) {
        const s = `%${q.search.replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
        conds.push(or(ilike(purchases.reference, s), ilike(purchases.billNumber, s), ilike(purchases.description, s), ilike(suppliers.name, s)));
      }
      const where = and(...conds);
      const [count] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(purchases)
        .innerJoin(suppliers, eq(suppliers.id, purchases.supplierId))
        .where(and(eq(purchases.orgId, ctx.orgId), sql`${purchases.kind} <> 'payment_reversal'`, where));
      const items = await loadBillDtos(tx, ctx.orgId, where, { limit: q.pageSize, offset: (q.page - 1) * q.pageSize });
      return { items, page: q.page, pageSize: q.pageSize, total: count?.n ?? 0 };
    });
  }

  getBill(ctx: OrgContext, id: string): Promise<BillDto> {
    return this.db.tx(ctx, async (tx) => {
      const [dto] = await loadBillDtos(tx, ctx.orgId, eq(purchases.id, id));
      if (!dto) throw notFound('Bill');
      return dto;
    });
  }

  // ------------------------------------------------------------------ Supplier payments

  async createPayment(
    ctx: OrgContext,
    input: z.output<typeof createSupplierPaymentSchema>,
    key: string,
  ): Promise<{ payment: SupplierPaymentDto; balanceAfterPaise: number; replayed: boolean }> {
    const { body, replayed } = await this.db.tx(ctx, (tx) =>
      this.idempotency.run(tx, ctx.orgId, 'supplier_payments.create', key, input, () => this.createPaymentInTx(tx, ctx, input)),
    );
    return { ...body, replayed };
  }

  private async createPaymentInTx(tx: TenantTx, ctx: OrgContext, input: z.output<typeof createSupplierPaymentSchema>) {
    const supplier = await this.lockSupplier(tx, ctx.orgId, input.supplierId);
    const items = await loadBillItems(tx, ctx.orgId, supplier.id);
    const result = input.allocations?.length
      ? validateManualAllocations(
          items,
          input.amountPaise,
          input.allocations.map((a) => ({ itemId: a.purchaseId, amount: a.amountPaise })),
        )
      : allocateFifo(items, input.amountPaise);
    const paymentDate = this.businessDate(ctx, input.paymentDate);
    const reference = await this.refs.next(tx, ctx.orgId, 'SPY', paymentDate);
    const [payment] = await tx
      .insert(supplierPayments)
      .values({
        orgId: ctx.orgId,
        supplierId: supplier.id,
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
    if (!payment) throw new Error('Failed to insert supplier payment');
    await this.insertAllocations(tx, ctx, payment.id, result.allocations);
    const journalId = await this.journal.post(tx, {
      orgId: ctx.orgId,
      date: paymentDate,
      description: `${reference} payment to ${supplier.name}`,
      sourceType: 'supplier_payment',
      sourceId: payment.id,
      userId: ctx.userId,
      lines: [
        { account: '2000', supplierId: supplier.id, debit: input.amountPaise },
        { account: cashAccount(input.method), credit: input.amountPaise },
      ],
    });
    await tx.update(supplierPayments).set({ journalEntryId: journalId }).where(eq(supplierPayments.id, payment.id));
    await this.audit.record(tx, {
      orgId: ctx.orgId,
      actorType: 'user',
      actorUserId: ctx.userId,
      action: 'payables.payment_recorded',
      entityType: 'supplier_payment',
      entityId: payment.id,
      summary: `Paid ${formatINR(input.amountPaise)} to ${supplier.name} (${input.method.toUpperCase()}, ${reference})`,
      metadata: { allocations: result.allocations, unappliedPaise: result.unapplied },
      ipHash: ctx.ipHash,
    });
    const [dto] = await loadSupplierPaymentDtos(tx, ctx.orgId, eq(supplierPayments.id, payment.id));
    return { payment: dto!, balanceAfterPaise: await supplierBalance(tx, ctx.orgId, supplier.id) };
  }

  /** Undo a payment to a supplier: the bills it settled open again and the money is back in cash or bank. */
  async undoPayment(ctx: OrgContext, id: string, input: z.output<typeof undoPaymentSchema>, key: string) {
    const { body, replayed } = await this.db.tx(ctx, (tx) =>
      this.idempotency.run(tx, ctx.orgId, `supplier_payments.undo:${id}`, key, input, async () => {
        const mine = and(eq(supplierPayments.orgId, ctx.orgId), eq(supplierPayments.id, id));
        const [peek] = await tx.select({ supplierId: supplierPayments.supplierId }).from(supplierPayments).where(mine);
        if (!peek) throw notFound('Supplier payment');
        const supplier = await this.lockSupplier(tx, ctx.orgId, peek.supplierId);
        const [row] = await tx.select().from(supplierPayments).where(mine);
        const payment = row!;
        if (payment.reversedAt) throw invalidState('This has already been undone');
        const now = new Date();
        const date = input.cause === 'returned' ? this.today(ctx) : payment.paymentDate;
        await tx
          .update(supplierPaymentAllocations)
          .set({ voidedAt: now, voidReason: `${payment.reference} undone: ${input.reason}`.slice(0, 500) })
          .where(and(eq(supplierPaymentAllocations.paymentId, id), isNull(supplierPaymentAllocations.voidedAt)));
        await tx
          .update(supplierPayments)
          .set({ reversedAt: now, reversedBy: ctx.userId, reversalReason: input.reason, unappliedPaise: 0 })
          .where(mine);
        const reference = await this.refs.next(tx, ctx.orgId, 'SRV', date);
        const [entry] = await tx
          .insert(purchases)
          .values({
            orgId: ctx.orgId,
            supplierId: supplier.id,
            reference,
            kind: 'payment_reversal',
            billDate: date,
            amountPaise: payment.amountPaise,
            description: `Payment ${payment.reference} undone: ${input.reason}`.slice(0, 200),
            reversesPaymentId: id,
            createdBy: ctx.userId,
          })
          .returning();
        await this.insertAllocations(tx, ctx, id, [{ itemId: entry!.id, amount: payment.amountPaise }]);
        const journalEntryId = await this.journal.postReversalOf(tx, payment.journalEntryId, {
          orgId: ctx.orgId,
          date,
          description: `${reference} undoes ${payment.reference}`,
          sourceType: 'supplier_payment',
          sourceId: entry!.id,
          userId: ctx.userId,
        });
        await tx.update(purchases).set({ journalEntryId }).where(eq(purchases.id, entry!.id));
        await this.applyUnapplied(tx, ctx, supplier.id);
        await this.audit.record(tx, {
          orgId: ctx.orgId,
          actorType: 'user',
          actorUserId: ctx.userId,
          action: 'payables.payment_reversed',
          entityType: 'supplier_payment',
          entityId: id,
          summary: `Undid payment ${payment.reference} of ${formatINR(payment.amountPaise)} to ${supplier.name}`,
          metadata: { reason: input.reason, cause: input.cause, reversalId: entry!.id },
          ipHash: ctx.ipHash,
        });
        const [dto] = await loadSupplierPaymentDtos(tx, ctx.orgId, eq(supplierPayments.id, id));
        return { payment: dto!, balanceAfterPaise: await supplierBalance(tx, ctx.orgId, supplier.id) };
      }),
    );
    return { ...body, replayed };
  }

  private async insertAllocations(tx: TenantTx, ctx: OrgContext, paymentId: string, allocations: Allocation[]) {
    if (!allocations.length) return;
    await tx.insert(supplierPaymentAllocations).values(
      allocations.map((a) => ({ orgId: ctx.orgId, paymentId, purchaseId: a.itemId, amountPaise: a.amount, createdBy: ctx.userId })),
    );
  }

  /** Advance payments to a supplier settle new bills automatically, oldest payment first. */
  private async applyUnapplied(tx: TenantTx, ctx: OrgContext, supplierId: string): Promise<void> {
    const withCredit = await tx
      .select()
      .from(supplierPayments)
      .where(and(eq(supplierPayments.orgId, ctx.orgId), eq(supplierPayments.supplierId, supplierId), gt(supplierPayments.unappliedPaise, 0)))
      .orderBy(asc(supplierPayments.paymentDate), asc(supplierPayments.createdAt));
    if (!withCredit.length) return;
    let items: OpenItem[] = await loadBillItems(tx, ctx.orgId, supplierId);
    for (const p of withCredit) {
      const { allocations, unapplied } = allocateFifo(items, p.unappliedPaise);
      if (!allocations.length) break;
      await this.insertAllocations(tx, ctx, p.id, allocations);
      await tx.update(supplierPayments).set({ unappliedPaise: unapplied }).where(eq(supplierPayments.id, p.id));
      items = items.map((i) => {
        const a = allocations.find((x) => x.itemId === i.id);
        return a ? { ...i, allocated: i.allocated + a.amount } : i;
      });
    }
  }

  listPayments(ctx: OrgContext, q: z.output<typeof listSupplierPaymentsQuery>): Promise<Paginated<SupplierPaymentDto>> {
    return this.db.tx(ctx, async (tx) => {
      const where = q.supplierId ? eq(supplierPayments.supplierId, q.supplierId) : undefined;
      const [count] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(supplierPayments)
        .where(and(eq(supplierPayments.orgId, ctx.orgId), where));
      const items = await loadSupplierPaymentDtos(tx, ctx.orgId, where, { limit: q.pageSize, offset: (q.page - 1) * q.pageSize });
      return { items, page: q.page, pageSize: q.pageSize, total: count?.n ?? 0 };
    });
  }

  getPayment(ctx: OrgContext, id: string): Promise<SupplierPaymentDto> {
    return this.db.tx(ctx, async (tx) => {
      const [dto] = await loadSupplierPaymentDtos(tx, ctx.orgId, eq(supplierPayments.id, id));
      if (!dto) throw notFound('Supplier payment');
      return dto;
    });
  }

  // ------------------------------------------------------------------ Summary

  summary(ctx: OrgContext): Promise<PayablesSummary> {
    return this.db.tx(ctx, (tx) => this.summaryInTx(tx, ctx));
  }

  async summaryInTx(tx: TenantTx, ctx: OrgContext): Promise<PayablesSummary> {
    const today = this.today(ctx);
    const balances = await supplierBalances(tx, ctx.orgId, today);
    const open = await openBillsForOrg(tx, ctx.orgId);
    const week = addDays(today, 6);
    let dueNext7 = 0;
    for (const b of open) if (b.dueDate && b.dueDate >= today && b.dueDate <= week) dueNext7 += b.open;
    return {
      today,
      totalPayablePaise: balances.reduce((s, b) => s + Math.max(0, b.payable), 0),
      overduePaise: balances.reduce((s, b) => s + b.overdue, 0),
      dueNext7DaysPaise: dueNext7,
      suppliersWithBalance: balances.filter((b) => b.payable > 0).length,
      aging: ageItems(
        open.map((b) => ({ id: b.id, amount: b.open, allocated: 0, dueDate: b.dueDate, date: b.billDate, createdAt: '' })),
        today,
      ),
      upcoming: open
        .filter((b) => b.dueDate)
        .slice(0, 10)
        .map((b) => ({ purchaseId: b.id, reference: b.reference, supplierId: b.supplierId, supplierName: b.supplierName, dueDate: b.dueDate!, openPaise: b.open })),
    };
  }
}
