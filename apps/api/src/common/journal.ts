import { Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import {
  financialAccounts,
  journalEntries,
  journalLines,
  referenceCounters,
  type SystemAccountCode,
  type TenantTx,
} from '@flowledger/database';
import { assertPaise, formatReference, type LocalDate, type Paise, type ReferencePrefix } from '@flowledger/domain';
import { sql } from 'drizzle-orm';
import { AppError } from './errors';

export interface JournalLineInput {
  account: SystemAccountCode;
  customerId?: string | null;
  supplierId?: string | null;
  debit?: Paise;
  credit?: Paise;
}

@Injectable()
export class JournalService {
  /**
   * Post a balanced double-entry journal. Balance is checked here for a clear error,
   * and again by a deferred DB constraint trigger at commit.
   */
  async post(
    tx: TenantTx,
    input: {
      orgId: string;
      date: LocalDate;
      description: string;
      sourceType: string;
      sourceId: string;
      userId: string | null;
      lines: JournalLineInput[];
    },
  ): Promise<string> {
    let debits = 0;
    let credits = 0;
    for (const l of input.lines) {
      const d = l.debit ?? 0;
      const c = l.credit ?? 0;
      assertPaise(d);
      assertPaise(c);
      if ((d > 0) === (c > 0) || d < 0 || c < 0) throw new AppError('INTERNAL', 500, 'Journal line must have exactly one side');
      debits += d;
      credits += c;
    }
    if (debits !== credits || input.lines.length < 2) {
      throw new AppError('INTERNAL', 500, 'Unbalanced journal entry');
    }

    const accounts = await tx
      .select({ id: financialAccounts.id, code: financialAccounts.code })
      .from(financialAccounts)
      .where(eq(financialAccounts.orgId, input.orgId));
    const byCode = new Map(accounts.map((a) => [a.code, a.id]));

    const [entry] = await tx
      .insert(journalEntries)
      .values({
        orgId: input.orgId,
        entryDate: input.date,
        description: input.description,
        sourceType: input.sourceType,
        sourceId: input.sourceId,
        createdBy: input.userId,
      })
      .returning({ id: journalEntries.id });
    if (!entry) throw new AppError('INTERNAL', 500, 'Failed to create journal entry');

    await tx.insert(journalLines).values(
      input.lines.map((l) => {
        const accountId = byCode.get(l.account);
        if (!accountId) throw new AppError('INTERNAL', 500, `Account ${l.account} missing for organization`);
        return {
          orgId: input.orgId,
          journalEntryId: entry.id,
          accountId,
          customerId: l.customerId ?? null,
          supplierId: l.supplierId ?? null,
          debitPaise: l.debit ?? 0,
          creditPaise: l.credit ?? 0,
        };
      }),
    );
    return entry.id;
  }

  /** Post the exact opposite of an earlier journal entry: same accounts and parties, debit and credit swapped. */
  async postReversalOf(
    tx: TenantTx,
    originalId: string | null,
    input: { orgId: string; date: LocalDate; description: string; sourceType: string; sourceId: string; userId: string | null },
  ): Promise<string> {
    const lines = originalId
      ? await tx
          .select({
            account: financialAccounts.code,
            customerId: journalLines.customerId,
            supplierId: journalLines.supplierId,
            debit: journalLines.debitPaise,
            credit: journalLines.creditPaise,
          })
          .from(journalLines)
          .innerJoin(financialAccounts, eq(financialAccounts.id, journalLines.accountId))
          .where(and(eq(journalLines.orgId, input.orgId), eq(journalLines.journalEntryId, originalId)))
      : [];
    if (!lines.length) throw new AppError('INTERNAL', 500, 'The original journal entry is missing');
    return this.post(tx, {
      ...input,
      lines: lines.map((l) => ({
        account: l.account as SystemAccountCode,
        customerId: l.customerId,
        supplierId: l.supplierId,
        ...(l.debit > 0 ? { credit: l.debit } : { debit: l.credit }),
      })),
    });
  }
}

@Injectable()
export class ReferenceService {
  /** Gap-free per-org, per-month counter. Row lock on the counter serializes concurrent callers. */
  async next(tx: TenantTx, orgId: string, prefix: ReferencePrefix, localDate: LocalDate): Promise<string> {
    const period = localDate.slice(0, 7);
    const [row] = await tx
      .insert(referenceCounters)
      .values({ orgId, prefix, period, lastValue: 1 })
      .onConflictDoUpdate({
        target: [referenceCounters.orgId, referenceCounters.prefix, referenceCounters.period],
        set: { lastValue: sql`${referenceCounters.lastValue} + 1` },
      })
      .returning({ value: referenceCounters.lastValue });
    if (!row) throw new AppError('INTERNAL', 500, 'Failed to allocate reference');
    return formatReference(prefix, localDate, row.value);
  }
}
