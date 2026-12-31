/**
 * Read models over the udhaar sub-ledger shared by the API and the worker.
 * All functions run inside a tenant transaction (RLS applies) and also filter by org_id explicitly.
 */
import { and, asc, eq, gte, inArray, isNull, lte, notInArray, sql } from 'drizzle-orm';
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

/** Settlements stored as payments that are not money: goods returned (credit note) and discounts or bad debts (waiver). */
export const NON_CASH_METHODS = ['credit_note', 'waiver'] as const;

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

/**
 * Customer balance straight from the sub-ledger: debits − reversals − payments. A payment that was undone still
 * counts here, because its `payment_reversal` entry is one of the debits and cancels it exactly.
 */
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
 * Judge promises from the payments that count towards them (all customers with an upcoming promise if `customerId` is null).
 *  - A payment counts when recorded after the promise was made and dated on or before the promised date.
 *  - Each rupee counts once: promises are served in date order, so one payment cannot keep two promises.
 *  - A payment entered late but dated in time turns a missed or partly kept promise into a kept one.
 *  - Undone payments, returns and discounts are not payments; but an upcoming promise ends once nothing is owed.
 * Returns the promises whose status changed (for notifications).
 */
export async function reevaluatePromises(
  tx: TenantTx,
  orgId: string,
  customerId: string | null,
  today: LocalDate,
): Promise<{ id: string; customerId: string; status: PromiseStatus }[]> {
  const customers = customerId
    ? [customerId]
    : (
        await tx
          .selectDistinct({ id: paymentPromises.customerId })
          .from(paymentPromises)
          .where(and(eq(paymentPromises.orgId, orgId), eq(paymentPromises.status, 'upcoming')))
      ).map((r) => r.id);
  const changed: { id: string; customerId: string; status: PromiseStatus }[] = [];
  for (const customer of customers) {
    const promises = await tx
      .select()
      .from(paymentPromises)
      .where(
        and(
          eq(paymentPromises.orgId, orgId),
          eq(paymentPromises.customerId, customer),
          inArray(paymentPromises.status, ['upcoming', 'missed', 'partially_fulfilled', 'fulfilled']),
        ),
      )
      .orderBy(asc(paymentPromises.promisedDate), asc(paymentPromises.createdAt));
    if (!promises.some((p) => p.status !== 'fulfilled')) continue;
    const paid = (
      await tx
        .select({ amount: payments.amountPaise, date: payments.paymentDate, createdAt: payments.createdAt })
        .from(payments)
        .where(
          and(
            eq(payments.orgId, orgId),
            eq(payments.customerId, customer),
            eq(payments.verificationStatus, 'verified'),
            isNull(payments.reversedAt),
            notInArray(payments.method, [...NON_CASH_METHODS]),
          ),
        )
        .orderBy(asc(payments.paymentDate), asc(payments.createdAt))
    ).map((p) => ({ ...p, left: p.amount }));
    const nothingDue = (await customerBalance(tx, orgId, customer)) <= 0;
    for (const p of promises) {
      let paidTowards: Paise = 0;
      for (const m of paid) {
        if (m.left <= 0 || m.createdAt < p.createdAt || m.date > p.promisedDate) continue;
        const take = Math.min(m.left, p.promisedAmountPaise - paidTowards);
        m.left -= take;
        paidTowards += take;
        if (paidTowards >= p.promisedAmountPaise) break;
      }
      // A kept promise stays kept; it only uses up its payments here.
      if (p.status === 'fulfilled') continue;
      const status = evaluatePromise(
        { status: 'upcoming', promisedAmount: p.promisedAmountPaise, promisedDate: p.promisedDate },
        paidTowards,
        today,
        nothingDue && p.status === 'upcoming',
      );
      // Judged once its date has passed: a late look can only improve the verdict, never reopen it.
      if (status === 'upcoming' && p.status !== 'upcoming') continue;
      if (status !== p.status || paidTowards !== p.paidTowardsPaise) {
        await tx
          .update(paymentPromises)
          .set({ status, paidTowardsPaise: paidTowards, evaluatedAt: new Date(), updatedAt: new Date() })
          .where(and(eq(paymentPromises.id, p.id), eq(paymentPromises.orgId, orgId)));
        if (status !== p.status) changed.push({ id: p.id, customerId: customer, status });
      }
    }
  }
  return changed;
}

/**
 * After a payment is undone, promises it had counted towards are judged again from the payments that remain.
 * Rescheduled and cancelled promises were closed by a person and stay as they are.
 */
export async function reopenPromisesFor(
  tx: TenantTx,
  orgId: string,
  payment: { customerId: string; createdAt: Date; paymentDate: LocalDate },
): Promise<void> {
  await tx
    .update(paymentPromises)
    .set({ status: 'upcoming', updatedAt: new Date() })
    .where(
      and(
        eq(paymentPromises.orgId, orgId),
        eq(paymentPromises.customerId, payment.customerId),
        inArray(paymentPromises.status, ['fulfilled', 'partially_fulfilled']),
        lte(paymentPromises.createdAt, payment.createdAt),
        gte(paymentPromises.promisedDate, payment.paymentDate),
      ),
    );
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
