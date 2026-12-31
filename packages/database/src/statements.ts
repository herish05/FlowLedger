/**
 * Customer statements, shared by the API (manual) and the worker (monthly).
 * Values come only from the ledger; the generated rows are snapshotted and hashed.
 */
import { createHash } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import {
  buildPeriodStatement,
  formatReference,
  type LedgerEntry,
  type LocalDate,
  type PeriodStatement,
  type ReferencePrefix,
} from '@flowledger/domain';
import type { TenantTx } from './client';
import { NON_CASH_METHODS } from './ledger-queries';
import { auditLogs, creditTransactions, customerStatements, payments, referenceCounters } from './schema';

/** Gap-free per-org sequence, serialized by the counter row lock. */
export async function nextReference(tx: TenantTx, orgId: string, prefix: ReferencePrefix, localDate: LocalDate): Promise<string> {
  const [row] = await tx
    .insert(referenceCounters)
    .values({ orgId, prefix, period: localDate.slice(0, 7), lastValue: 1 })
    .onConflictDoUpdate({
      target: [referenceCounters.orgId, referenceCounters.prefix, referenceCounters.period],
      set: { lastValue: sql`${referenceCounters.lastValue} + 1` },
    })
    .returning({ value: referenceCounters.lastValue });
  if (!row) throw new Error('Failed to allocate reference');
  return formatReference(prefix, localDate, row.value);
}

/** One line of a customer's account, with what screens need to show it and act on it. */
export interface CustomerLedgerEntry extends LedgerEntry {
  /** `payment`: a payments row (open it with the payments API). `entry`: a credit_transactions row. */
  source: 'entry' | 'payment';
  /** How the money moved, for payments and money given back. Null when no money moved. */
  method: string | null;
  /** Only udhaar entries are confirmed by the customer. */
  ackStatus: string | null;
}

const methodLabel = (method: string) => method.replace('_', ' ').toUpperCase();

/**
 * Every movement on one customer's account: the only place that turns stored rows into ledger lines. The staff app,
 * the customer's portal, confirmation links, PDFs and monthly statements all read from here, so they can never disagree.
 */
export async function loadLedgerEntries(tx: TenantTx, orgId: string, customerId: string): Promise<CustomerLedgerEntry[]> {
  const original = alias(creditTransactions, 'original');
  const undone = alias(payments, 'undone');
  const txs = await tx
    .select({ t: creditTransactions, originalKind: original.kind, originalMethod: original.settlementMethod, undoneMethod: undone.method })
    .from(creditTransactions)
    .leftJoin(original, eq(original.id, creditTransactions.reversesId))
    .leftJoin(undone, eq(undone.id, creditTransactions.reversesPaymentId))
    .where(and(eq(creditTransactions.orgId, orgId), eq(creditTransactions.customerId, customerId)));
  const pays = await tx
    .select()
    .from(payments)
    .where(and(eq(payments.orgId, orgId), eq(payments.customerId, customerId), eq(payments.verificationStatus, 'verified')));
  return [
    ...txs.map(({ t, originalKind, originalMethod, undoneMethod }): CustomerLedgerEntry => ({
      id: t.id,
      kind:
        t.kind === 'reversal' && originalKind === 'refund'
          ? 'refund_reversal'
          : t.kind === 'payment_reversal' && undoneMethod === 'waiver'
            ? 'discount_reversal'
            : t.kind,
      source: 'entry',
      date: t.transactionDate,
      createdAt: t.createdAt.toISOString(),
      reference: t.reference,
      description: t.description,
      amount: t.amountPaise,
      reversed: t.status === 'reversed',
      method: t.settlementMethod ?? originalMethod ?? (undoneMethod === 'waiver' ? null : undoneMethod),
      ackStatus: t.kind === 'udhaar' || t.kind === 'opening_balance' || t.kind === 'reversal' ? t.ackStatus : null,
    })),
    ...pays.map((p): CustomerLedgerEntry => ({
      id: p.id,
      // A credit note or a discount reduces what is owed like a correction does; it is not money received.
      kind: p.method === 'credit_note' ? 'reversal' : p.method === 'waiver' ? 'discount' : 'payment',
      source: 'payment',
      date: p.paymentDate,
      createdAt: p.createdAt.toISOString(),
      reference: p.reference,
      description:
        p.method === 'credit_note'
          ? (p.notes ?? 'Credit note (goods returned)')
          : p.method === 'waiver'
            ? `Discount${p.notes ? `: ${p.notes}` : ''}`.slice(0, 200)
            : `${methodLabel(p.method)} payment${p.externalReference ? ` (ref ${p.externalReference})` : ''}`,
      amount: p.amountPaise,
      reversed: p.reversedAt !== null,
      method: NON_CASH_METHODS.includes(p.method as never) ? null : p.method,
      ackStatus: null,
    })),
  ];
}

export interface StatementSnapshotRow {
  id: string;
  kind: LedgerEntry['kind'];
  date: LocalDate;
  reference: string;
  description: string;
  debitPaise: number;
  creditPaise: number;
  balancePaise: number;
}

export function snapshotRows(period: PeriodStatement): StatementSnapshotRow[] {
  return period.rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    date: r.date,
    reference: r.reference,
    description: r.description,
    debitPaise: r.debit,
    creditPaise: r.credit,
    balancePaise: r.balance,
  }));
}

/** Deterministic hash of everything a statement states. */
export function statementHash(customerId: string, period: PeriodStatement): string {
  const payload = JSON.stringify({
    customerId,
    periodStart: period.periodStart,
    periodEnd: period.periodEnd,
    opening: period.openingBalance,
    debits: period.totalDebits,
    payments: period.totalPayments,
    adjustments: period.totalAdjustments,
    closing: period.closingBalance,
    rows: snapshotRows(period).map((r) => [r.id, r.date, r.debitPaise, r.creditPaise, r.balancePaise]),
  });
  return createHash('sha256').update(payload).digest('hex');
}

export async function computePeriodStatement(tx: TenantTx, orgId: string, customerId: string, start: LocalDate, end: LocalDate) {
  const period = buildPeriodStatement(await loadLedgerEntries(tx, orgId, customerId), start, end);
  return { period, hash: statementHash(customerId, period) };
}

export type StatementRow = typeof customerStatements.$inferSelect;

/**
 * Generate and store a statement. Monthly statements are unique per customer and month, so a second
 * run returns the existing one (`created: false`) instead of creating a duplicate.
 */
export async function generateStatement(
  tx: TenantTx,
  input: { orgId: string; customerId: string; periodStart: LocalDate; periodEnd: LocalDate; type: 'monthly' | 'manual'; userId: string | null; today: LocalDate },
): Promise<{ statement: StatementRow; created: boolean }> {
  if (input.type === 'monthly') {
    const [existing] = await tx
      .select()
      .from(customerStatements)
      .where(
        and(
          eq(customerStatements.orgId, input.orgId),
          eq(customerStatements.customerId, input.customerId),
          eq(customerStatements.periodStart, input.periodStart),
          eq(customerStatements.generationType, 'monthly'),
        ),
      );
    if (existing) return { statement: existing, created: false };
  }
  const { period, hash } = await computePeriodStatement(tx, input.orgId, input.customerId, input.periodStart, input.periodEnd);
  const statementNumber = await nextReference(tx, input.orgId, 'STM', input.today);
  const [row] = await tx
    .insert(customerStatements)
    .values({
      orgId: input.orgId,
      customerId: input.customerId,
      statementNumber,
      periodStart: input.periodStart,
      periodEnd: input.periodEnd,
      generationType: input.type,
      openingPaise: period.openingBalance,
      udhaarPaise: period.totalDebits,
      paymentsPaise: period.totalPayments,
      adjustmentsPaise: period.totalAdjustments,
      closingPaise: period.closingBalance,
      rows: snapshotRows(period),
      contentHash: hash,
      generatedBy: input.userId,
    })
    .onConflictDoNothing()
    .returning();
  if (!row) {
    // A concurrent monthly run won the unique index; return its statement.
    const [existing] = await tx
      .select()
      .from(customerStatements)
      .where(
        and(
          eq(customerStatements.orgId, input.orgId),
          eq(customerStatements.customerId, input.customerId),
          eq(customerStatements.periodStart, input.periodStart),
          eq(customerStatements.generationType, 'monthly'),
        ),
      );
    if (!existing) throw new Error('Statement generation conflict');
    return { statement: existing, created: false };
  }
  await tx.insert(auditLogs).values({
    orgId: input.orgId,
    actorType: input.userId ? 'user' : 'system',
    actorUserId: input.userId,
    action: `statement.generated_${input.type}`,
    entityType: 'customer_statement',
    entityId: row.id,
    summary: `Generated statement ${statementNumber} for ${input.periodStart} to ${input.periodEnd}`,
    metadata: { customerId: input.customerId, closingPaise: period.closingBalance, contentHash: hash },
  });
  return { statement: row, created: true };
}

/** Customers worth a monthly statement: any movement in the period, or a non-zero balance carried through it. */
export async function customersNeedingStatement(tx: TenantTx, orgId: string, start: LocalDate, end: LocalDate): Promise<string[]> {
  const res = await tx.execute<{ id: string }>(sql`
    select c.id from customers c
    where c.org_id = ${orgId} and c.archived_at is null and (
      exists (select 1 from credit_transactions ct where ct.customer_id = c.id and ct.transaction_date between ${start} and ${end})
      or exists (select 1 from payments p where p.customer_id = c.id and p.payment_date between ${start} and ${end})
      or (coalesce((select sum(case when kind = 'reversal' then -amount_paise else amount_paise end)
                    from credit_transactions where customer_id = c.id and transaction_date <= ${end}), 0)
          - coalesce((select sum(amount_paise) from payments where customer_id = c.id and payment_date <= ${end}
                      and verification_status = 'verified'), 0)) <> 0
    )`);
  return res.rows.map((r) => r.id);
}
