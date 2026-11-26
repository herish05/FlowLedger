import { and, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { UdhaarDto } from '@flowledger/contracts';
import { creditTransactionItems, creditTransactions, customers, type TenantTx } from '@flowledger/database';
import { paiseFromDb, sub } from '@flowledger/domain';

const reversals = alias(creditTransactions, 'rev');

/** Load credit transactions as API DTOs (with customer name, allocation totals, items, reversal link). */
export async function loadUdhaarDtos(
  tx: TenantTx,
  orgId: string,
  where: SQL | undefined,
  opts: { limit?: number; offset?: number } = {},
): Promise<UdhaarDto[]> {
  const rows = await tx
    .select({
      t: creditTransactions,
      customerName: customers.name,
      reversedById: reversals.id,
      allocated: sql<string>`coalesce((select sum(pa.amount_paise) from payment_allocations pa
        where pa.credit_transaction_id = "credit_transactions"."id" and pa.voided_at is null), 0)`,
    })
    .from(creditTransactions)
    .innerJoin(customers, eq(customers.id, creditTransactions.customerId))
    .leftJoin(reversals, eq(reversals.reversesId, creditTransactions.id))
    .where(and(eq(creditTransactions.orgId, orgId), where))
    .orderBy(desc(creditTransactions.transactionDate), desc(creditTransactions.createdAt))
    .limit(opts.limit ?? 1000)
    .offset(opts.offset ?? 0);

  const ids = rows.map((r) => r.t.id);
  const items = ids.length
    ? await tx
        .select()
        .from(creditTransactionItems)
        .where(and(eq(creditTransactionItems.orgId, orgId), inArray(creditTransactionItems.creditTransactionId, ids)))
        .orderBy(creditTransactionItems.lineNo)
    : [];

  return rows.map(({ t, customerName, reversedById, allocated }) => {
    const alloc = paiseFromDb(allocated);
    const isDebit = t.kind !== 'reversal' && t.status === 'posted';
    return {
      id: t.id,
      reference: t.reference,
      kind: t.kind,
      customerId: t.customerId,
      customerName,
      amountPaise: t.amountPaise,
      allocatedPaise: alloc,
      openPaise: isDebit ? sub(t.amountPaise, alloc) : 0,
      transactionDate: t.transactionDate,
      dueDate: t.dueDate,
      description: t.description,
      invoiceNumber: t.invoiceNumber,
      notes: t.notes,
      status: t.status,
      ackStatus: t.ackStatus,
      ackMethod: t.ackMethod,
      acknowledgedAt: t.acknowledgedAt?.toISOString() ?? null,
      reversesId: t.reversesId,
      reversedById: reversedById ?? null,
      creditOverride: (t.creditOverride as UdhaarDto['creditOverride']) ?? null,
      items: items
        .filter((i) => i.creditTransactionId === t.id)
        .map((i) => ({ name: i.name, quantity: i.quantity, unit: i.unit, amountPaise: i.amountPaise })),
      createdBy: t.createdBy,
      createdAt: t.createdAt.toISOString(),
    };
  });
}
