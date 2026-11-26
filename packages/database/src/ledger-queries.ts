/**
 * Read models over the udhaar sub-ledger shared by the API and the worker.
 * All functions run inside a tenant transaction (RLS applies) and also filter by org_id explicitly.
 */
import { ne, and, asc, eq, gte, inArray, isNull, lte, sql } from 'drizzle-orm';
import {
  computeOverdue,
  evaluatePromise,
  paiseFromDb,
  sub,
  type LocalDate,
  type OpenItem,
  type Paise,
  type PromiseStatus,
} from '@flowledger/domain';
import type { TenantTx } from './client';
import { creditTransactions, paymentAllocations, paymentPromises, payments } from './schema';

export interface CustomerExposure {
  balance: Paise;
  unapplied: Paise;
  openItems: OpenItem[];
  overdueAmount: Paise;
  overdueCount: number;
  oldestOverdueDays: number;
}

/** Posted debit entries with their active (non-voided) allocated amount. Includes fully-settled ones. */
export async function loadDebitItems(tx: TenantTx, orgId: string, customerId: string): Promise<OpenItem[]> {
  const rows = await tx
    .select({
      id: creditTransactions.id,
      date: creditTransactions.transactionDate,
      dueDate: creditTransactions.dueDate,
      createdAt: creditTransactions.createdAt,
      amount: creditTransactions.amountPaise,
      allocated: sql<string>`coalesce((
        select sum(pa.amount_paise) from payment_allocations pa
        where pa.credit_transaction_id = "credit_transactions"."id" and pa.voided_at is null), 0)`,
    })
    .from(creditTransactions)
    .where(
      and(
        eq(creditTransactions.orgId, orgId),
        eq(creditTransactions.customerId, customerId),
        eq(creditTransactions.status, 'posted'),
        inArray(creditTransactions.kind, ['udhaar', 'opening_balance']),
      ),
    )
    .orderBy(asc(creditTransactions.transactionDate), asc(creditTransactions.createdAt));
  return rows.map((r) => ({
    id: r.id,
    date: r.date,
    dueDate: r.dueDate,
    createdAt: r.createdAt.toISOString(),
    amount: r.amount,
    allocated: paiseFromDb(r.allocated),
  }));
}

/** Customer balance straight from the sub-ledger: debits − reversals − payments. */
export async function customerBalance(tx: TenantTx, orgId: string, customerId: string): Promise<Paise> {
  const res = await tx.execute<{ balance: string }>(sql`
    select
      coalesce((select sum(case when kind = 'reversal' then -amount_paise else amount_paise end)
                from credit_transactions where org_id = ${orgId} and customer_id = ${customerId}), 0)
      - coalesce((select sum(amount_paise) from payments
                  where org_id = ${orgId} and customer_id = ${customerId} and verification_status = 'verified'), 0)
      as balance`);
  return paiseFromDb(res.rows[0]?.balance);
}

export async function customerExposure(
  tx: TenantTx,
  orgId: string,
  customerId: string,
  today: LocalDate,
): Promise<CustomerExposure> {
  const [items, balance, unappliedRes] = await Promise.all([
    loadDebitItems(tx, orgId, customerId),
    customerBalance(tx, orgId, customerId),
    tx
      .select({ total: sql<string>`coalesce(sum(${payments.unappliedPaise}), 0)` })
      .from(payments)
      .where(and(eq(payments.orgId, orgId), eq(payments.customerId, customerId))),
  ]);
  const openItems = items.filter((i) => sub(i.amount, i.allocated) > 0);
  const overdue = computeOverdue(openItems, today);
  return {
    balance,
    unapplied: paiseFromDb(unappliedRes[0]?.total),
    openItems,
    ...overdue,
  };
}

/**
 * Re-evaluate non-terminal promises (all customers if `customerId` is null).
 * Payments count towards a promise when recorded after the promise was made and dated on or before the promised date.
 * Returns promises that newly became `missed` or `partially_fulfilled` (for notifications).
 */
export async function reevaluatePromises(
  tx: TenantTx,
  orgId: string,
  customerId: string | null,
  today: LocalDate,
): Promise<{ id: string; customerId: string; status: PromiseStatus }[]> {
  const open = await tx
    .select()
    .from(paymentPromises)
    .where(
      and(
        eq(paymentPromises.orgId, orgId),
        eq(paymentPromises.status, 'upcoming'),
        customerId ? eq(paymentPromises.customerId, customerId) : undefined,
      ),
    );
  const changed: { id: string; customerId: string; status: PromiseStatus }[] = [];
  for (const p of open) {
    const [paid] = await tx
      .select({ total: sql<string>`coalesce(sum(${payments.amountPaise}), 0)` })
      .from(payments)
      .where(
        and(
          eq(payments.orgId, orgId),
          eq(payments.customerId, p.customerId),
          eq(payments.verificationStatus, 'verified'),
          ne(payments.method, 'credit_note'),
          gte(payments.createdAt, p.createdAt),
          lte(payments.paymentDate, p.promisedDate),
        ),
      );
    const paidTowards = paiseFromDb(paid?.total);
    const status = evaluatePromise(
      { status: p.status, promisedAmount: p.promisedAmountPaise, promisedDate: p.promisedDate },
      paidTowards,
      today,
    );
    if (status !== p.status || paidTowards !== p.paidTowardsPaise) {
      await tx
        .update(paymentPromises)
        .set({ status, paidTowardsPaise: paidTowards, evaluatedAt: new Date(), updatedAt: new Date() })
        .where(and(eq(paymentPromises.id, p.id), eq(paymentPromises.orgId, orgId)));
      if (status !== p.status) changed.push({ id: p.id, customerId: p.customerId, status });
    }
  }
  return changed;
}

/** Active allocations for a credit transaction (used when voiding on correction). */
export async function activeAllocationsFor(tx: TenantTx, orgId: string, creditTransactionId: string) {
  return tx
    .select()
    .from(paymentAllocations)
    .where(
      and(
        eq(paymentAllocations.orgId, orgId),
        eq(paymentAllocations.creditTransactionId, creditTransactionId),
        isNull(paymentAllocations.voidedAt),
      ),
    );
}
