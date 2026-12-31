import { alias } from 'drizzle-orm/pg-core';
import { and, asc, desc, eq, inArray, ne, sql, type SQL } from 'drizzle-orm';
import type { BillDto, SupplierPaymentDto } from '@flowledger/contracts';
import {
  purchaseItems,
  purchases,
  supplierPaymentAllocations,
  supplierPayments,
  suppliers,
  type TenantTx,
} from '@flowledger/database';
import { paiseFromDb, sub, type LocalDate, type OpenItem, type Paise } from '@flowledger/domain';

/** Active allocated amount for the bill in the current row of a query over `purchases`. */
export const billPaidSql = sql<string>`coalesce((select sum(spa.amount_paise) from supplier_payment_allocations spa
  where spa.purchase_id = "purchases"."id" and spa.voided_at is null), 0)`;

/** Posted bills of a supplier with what has been paid against each (FIFO input). */
export async function loadBillItems(tx: TenantTx, orgId: string, supplierId: string): Promise<OpenItem[]> {
  const rows = await tx
    .select({
      id: purchases.id,
      date: purchases.billDate,
      dueDate: purchases.dueDate,
      createdAt: purchases.createdAt,
      amount: purchases.amountPaise,
      paid: billPaidSql,
    })
    .from(purchases)
    .where(and(eq(purchases.orgId, orgId), eq(purchases.supplierId, supplierId), eq(purchases.kind, 'bill'), eq(purchases.status, 'posted')))
    .orderBy(asc(purchases.billDate), asc(purchases.createdAt));
  return rows.map((r) => ({
    id: r.id,
    date: r.date,
    dueDate: r.dueDate,
    createdAt: r.createdAt.toISOString(),
    amount: r.amount,
    allocated: paiseFromDb(r.paid),
  }));
}

/** What the business owes a supplier: bills − reversals − payments. Negative = advance paid. */
export async function supplierBalance(tx: TenantTx, orgId: string, supplierId: string): Promise<Paise> {
  const res = await tx.execute<{ balance: string }>(sql`
    select coalesce((select sum(case when kind = 'reversal' then -amount_paise else amount_paise end)
                     from purchases where org_id = ${orgId} and supplier_id = ${supplierId}), 0)
         - coalesce((select sum(amount_paise) from supplier_payments where org_id = ${orgId} and supplier_id = ${supplierId}), 0)
      as balance`);
  return paiseFromDb(res.rows[0]?.balance);
}

/** Per-supplier payable and overdue amounts. Used by lists, summaries and the dashboard. */
export async function supplierBalances(
  tx: TenantTx,
  orgId: string,
  today: LocalDate,
  extraWhere: SQL = sql``,
): Promise<{ id: string; name: string; phone: string | null; gstin: string | null; createdAt: Date; payable: Paise; overdue: Paise }[]> {
  const res = await tx.execute<{
    id: string;
    name: string;
    phone: string | null;
    gstin: string | null;
    created_at: Date | string;
    payable: string;
    overdue: string;
  }>(sql`
    select s.id, s.name, s.phone, s.gstin, s.created_at,
      coalesce((select sum(case when p.kind = 'reversal' then -p.amount_paise else p.amount_paise end)
                from purchases p where p.org_id = s.org_id and p.supplier_id = s.id), 0)
      - coalesce((select sum(sp.amount_paise) from supplier_payments sp where sp.org_id = s.org_id and sp.supplier_id = s.id), 0) as payable,
      coalesce((select sum(p.amount_paise - coalesce((select sum(spa.amount_paise) from supplier_payment_allocations spa
                                                      where spa.purchase_id = p.id and spa.voided_at is null), 0))
                from purchases p
                where p.org_id = s.org_id and p.supplier_id = s.id and p.kind = 'bill' and p.status = 'posted'
                  and p.due_date < ${today}), 0) as overdue
    from suppliers s
    where s.org_id = ${orgId} and s.archived_at is null ${extraWhere}`);
  return res.rows.map((r) => ({
    id: r.id,
    name: r.name,
    phone: r.phone,
    gstin: r.gstin,
    createdAt: new Date(r.created_at),
    payable: paiseFromDb(r.payable),
    overdue: paiseFromDb(r.overdue),
  }));
}

/** All posted, partly or wholly unpaid bills across suppliers (for summaries and forecasts). */
export async function openBillsForOrg(
  tx: TenantTx,
  orgId: string,
): Promise<{ id: string; reference: string; supplierId: string; supplierName: string; billDate: LocalDate; dueDate: LocalDate | null; open: Paise }[]> {
  const res = await tx.execute<{
    id: string;
    reference: string;
    supplier_id: string;
    supplier_name: string;
    bill_date: string;
    due_date: string | null;
    open: string;
  }>(sql`
    select * from (
      select p.id, p.reference, p.supplier_id, s.name as supplier_name, p.bill_date, p.due_date,
        p.amount_paise - coalesce((select sum(spa.amount_paise) from supplier_payment_allocations spa
                                   where spa.purchase_id = p.id and spa.voided_at is null), 0) as open
      from purchases p join suppliers s on s.id = p.supplier_id
      where p.org_id = ${orgId} and p.kind = 'bill' and p.status = 'posted'
    ) b where open > 0 order by due_date nulls last, bill_date`);
  return res.rows.map((r) => ({
    id: r.id,
    reference: r.reference,
    supplierId: r.supplier_id,
    supplierName: r.supplier_name,
    billDate: r.bill_date,
    dueDate: r.due_date,
    open: paiseFromDb(r.open),
  }));
}

const reversals = alias(purchases, 'prev');

export async function loadBillDtos(
  tx: TenantTx,
  orgId: string,
  where: SQL | undefined,
  opts: { limit?: number; offset?: number } = {},
): Promise<BillDto[]> {
  const rows = await tx
    .select({ p: purchases, supplierName: suppliers.name, reversedById: reversals.id, paid: billPaidSql })
    .from(purchases)
    .innerJoin(suppliers, eq(suppliers.id, purchases.supplierId))
    .leftJoin(reversals, eq(reversals.reversesId, purchases.id))
    // Undone payments show in the supplier's statement, not among the bills.
    .where(and(eq(purchases.orgId, orgId), ne(purchases.kind, 'payment_reversal'), where))
    .orderBy(desc(purchases.billDate), desc(purchases.createdAt))
    .limit(opts.limit ?? 1000)
    .offset(opts.offset ?? 0);
  const ids = rows.map((r) => r.p.id);
  const items = ids.length
    ? await tx
        .select()
        .from(purchaseItems)
        .where(and(eq(purchaseItems.orgId, orgId), inArray(purchaseItems.purchaseId, ids)))
        .orderBy(purchaseItems.lineNo)
    : [];
  return rows.map(({ p, supplierName, reversedById, paid }) => {
    const paidPaise = paiseFromDb(paid);
    return {
      id: p.id,
      reference: p.reference,
      kind: p.kind as BillDto['kind'],
      supplierId: p.supplierId,
      supplierName,
      billNumber: p.billNumber,
      billDate: p.billDate,
      dueDate: p.dueDate,
      amountPaise: p.amountPaise,
      paidPaise,
      openPaise: p.kind === 'bill' && p.status === 'posted' ? sub(p.amountPaise, paidPaise) : 0,
      description: p.description,
      notes: p.notes,
      status: p.status,
      reversesId: p.reversesId,
      reversedById: reversedById ?? null,
      items: items
        .filter((i) => i.purchaseId === p.id)
        .map((i) => ({ name: i.name, quantity: i.quantity, unit: i.unit, amountPaise: i.amountPaise })),
      createdBy: p.createdBy,
      createdAt: p.createdAt.toISOString(),
    };
  });
}

export async function loadSupplierPaymentDtos(
  tx: TenantTx,
  orgId: string,
  where: SQL | undefined,
  opts: { limit?: number; offset?: number } = {},
): Promise<SupplierPaymentDto[]> {
  const rows = await tx
    .select({ p: supplierPayments, supplierName: suppliers.name })
    .from(supplierPayments)
    .innerJoin(suppliers, eq(suppliers.id, supplierPayments.supplierId))
    .where(and(eq(supplierPayments.orgId, orgId), where))
    .orderBy(desc(supplierPayments.paymentDate), desc(supplierPayments.createdAt))
    .limit(opts.limit ?? 1000)
    .offset(opts.offset ?? 0);
  const ids = rows.map((r) => r.p.id);
  const allocs = ids.length
    ? await tx
        .select({ a: supplierPaymentAllocations, ref: purchases.reference, kind: purchases.kind })
        .from(supplierPaymentAllocations)
        .innerJoin(purchases, eq(purchases.id, supplierPaymentAllocations.purchaseId))
        .where(and(eq(supplierPaymentAllocations.orgId, orgId), inArray(supplierPaymentAllocations.paymentId, ids)))
        .orderBy(supplierPaymentAllocations.createdAt)
    : [];
  const undoneIds = rows.filter((r) => r.p.reversedAt).map((r) => r.p.id);
  const undone = undoneIds.length
    ? await tx
        .select({ paymentId: purchases.reversesPaymentId, reference: purchases.reference })
        .from(purchases)
        .where(and(eq(purchases.orgId, orgId), inArray(purchases.reversesPaymentId, undoneIds)))
    : [];
  return rows.map(({ p, supplierName }) => ({
    id: p.id,
    reference: p.reference,
    supplierId: p.supplierId,
    supplierName,
    amountPaise: p.amountPaise,
    unappliedPaise: p.unappliedPaise,
    method: p.method,
    paymentDate: p.paymentDate,
    externalReference: p.externalReference,
    notes: p.notes,
    allocations: allocs
      .filter((x) => x.a.paymentId === p.id && x.kind !== 'payment_reversal')
      .map(({ a, ref }) => ({
        id: a.id,
        purchaseId: a.purchaseId,
        billReference: ref,
        amountPaise: a.amountPaise,
        voidedAt: a.voidedAt?.toISOString() ?? null,
        voidReason: a.voidReason,
      })),
    recordedBy: p.recordedBy,
    createdAt: p.createdAt.toISOString(),
    reversal: p.reversedAt
      ? { reference: undone.find((u) => u.paymentId === p.id)?.reference ?? '', reason: p.reversalReason ?? '', at: p.reversedAt.toISOString() }
      : null,
  }));
}
