import { Injectable } from '@nestjs/common';
import { alias } from 'drizzle-orm/pg-core';
import { and, desc, eq, gte, ilike, isNotNull, lte, or, sql, type SQL } from 'drizzle-orm';
import {
  createExpenseSchema,
  createRecurringExpenseSchema,
  listExpensesQuery,
  recordRecurringSchema,
  updateRecurringExpenseSchema,
  type ExpenseCategory,
  type ExpenseDto,
  type ExpenseListResponse,
  type RecurringExpenseDto,
} from '@flowledger/contracts';
import { expenses, recurringExpenses, type TenantTx } from '@flowledger/database';
import {
  addDays,
  formatINR,
  formatLocalDate,
  localDateInZone,
  occurrencesBetween,
  paiseFromDb,
  periodKey,
  type LocalDate,
  type RecurrenceRule,
} from '@flowledger/domain';
import type { z } from 'zod';
import { AuditService } from '../../common/audit';
import { DbService } from '../../common/db';
import { AppError, invalidState, notFound } from '../../common/errors';
import { JournalService, ReferenceService } from '../../common/journal';
import { IdempotencyService } from '../../common/idempotency';
import type { OrgContext } from '../../common/request-context';

type ExpenseRow = typeof expenses.$inferSelect;
type RecurringRow = typeof recurringExpenses.$inferSelect;

const cashAccount = (method: string) => (method === 'cash' ? '1000' : '1010');
const reversals = alias(expenses, 'erev');

function toDto(e: ExpenseRow, reversedById: string | null): ExpenseDto {
  return {
    id: e.id,
    reference: e.reference,
    kind: e.kind,
    expenseDate: e.expenseDate,
    category: e.category,
    amountPaise: e.amountPaise,
    method: e.method,
    payee: e.payee,
    description: e.description,
    notes: e.notes,
    status: e.status,
    reversesId: e.reversesId,
    reversedById,
    recurringExpenseId: e.recurringExpenseId,
    createdBy: e.createdBy,
    createdAt: e.createdAt.toISOString(),
  };
}

function ruleOf(r: RecurringRow): RecurrenceRule {
  return { frequency: r.frequency, startDate: r.startDate, endDate: r.endDate };
}

/** Scheduled occurrences up to `today` that have no posted expense yet (most recent 12). */
export function dueOccurrences(r: RecurringRow, recordedPeriods: Set<string>, today: LocalDate): LocalDate[] {
  if (!r.active || r.startDate > today) return [];
  return occurrencesBetween(ruleOf(r), r.startDate, today)
    .filter((d) => !recordedPeriods.has(periodKey(ruleOf(r), d)))
    .slice(-12);
}

/** Unrecorded occurrences inside a future window (used by the cash-flow forecast). */
export function scheduledBetween(r: RecurringRow, recordedPeriods: Set<string>, from: LocalDate, to: LocalDate): LocalDate[] {
  if (!r.active) return [];
  return occurrencesBetween(ruleOf(r), from, to).filter((d) => !recordedPeriods.has(periodKey(ruleOf(r), d)));
}

export async function recordedPeriodsByRecurring(tx: TenantTx, orgId: string): Promise<Map<string, Set<string>>> {
  const rows = await tx
    .select({ rid: expenses.recurringExpenseId, period: expenses.recurringPeriod })
    .from(expenses)
    .where(and(eq(expenses.orgId, orgId), isNotNull(expenses.recurringExpenseId), eq(expenses.kind, 'expense'), eq(expenses.status, 'posted')));
  const map = new Map<string, Set<string>>();
  for (const r of rows) {
    if (!r.rid || !r.period) continue;
    if (!map.has(r.rid)) map.set(r.rid, new Set());
    map.get(r.rid)!.add(r.period);
  }
  return map;
}

@Injectable()
export class ExpensesService {
  constructor(
    private readonly db: DbService,
    private readonly journal: JournalService,
    private readonly refs: ReferenceService,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
  ) {}

  private today(ctx: OrgContext) {
    return localDateInZone(new Date(), ctx.timezone);
  }

  private async load(tx: TenantTx, orgId: string, id: string): Promise<ExpenseDto> {
    const [row] = await tx
      .select({ e: expenses, reversedById: reversals.id })
      .from(expenses)
      .leftJoin(reversals, eq(reversals.reversesId, expenses.id))
      .where(and(eq(expenses.orgId, orgId), eq(expenses.id, id)));
    if (!row) throw notFound('Expense');
    return toDto(row.e, row.reversedById);
  }

  private async post(
    tx: TenantTx,
    ctx: OrgContext,
    input: {
      amountPaise: number;
      category: ExpenseCategory;
      method: ExpenseRow['method'];
      expenseDate: LocalDate;
      payee: string | null;
      description: string;
      notes: string | null;
      recurringExpenseId?: string;
      recurringPeriod?: string;
    },
  ): Promise<ExpenseRow> {
    const reference = await this.refs.next(tx, ctx.orgId, 'EXP', input.expenseDate);
    const [e] = await tx
      .insert(expenses)
      .values({ orgId: ctx.orgId, reference, kind: 'expense', createdBy: ctx.userId, ...input })
      .returning();
    if (!e) throw new Error('Failed to insert expense');
    const journalId = await this.journal.post(tx, {
      orgId: ctx.orgId,
      date: input.expenseDate,
      description: `${reference} ${input.description}`,
      sourceType: 'expense',
      sourceId: e.id,
      userId: ctx.userId,
      lines: [
        { account: '5000', debit: input.amountPaise },
        { account: cashAccount(input.method), credit: input.amountPaise },
      ],
    });
    await tx.update(expenses).set({ journalEntryId: journalId }).where(eq(expenses.id, e.id));
    await this.audit.record(tx, {
      orgId: ctx.orgId,
      actorType: 'user',
      actorUserId: ctx.userId,
      action: input.recurringExpenseId ? 'expense.recorded_from_schedule' : 'expense.recorded',
      entityType: 'expense',
      entityId: e.id,
      summary: `Recorded expense ${reference}: ${input.description} ${formatINR(input.amountPaise)} (${input.category.replace('_', ' ')})`,
      metadata: { amountPaise: input.amountPaise, category: input.category, recurringExpenseId: input.recurringExpenseId ?? null },
      ipHash: ctx.ipHash,
    });
    return { ...e, journalEntryId: journalId };
  }

  private businessDate(ctx: OrgContext, given: string | undefined): string {
    const today = this.today(ctx);
    if (given && given > today) throw new AppError('VALIDATION_FAILED', 422, 'The date cannot be in the future');
    return given ?? today;
  }

  async create(ctx: OrgContext, input: z.output<typeof createExpenseSchema>, key: string): Promise<ExpenseDto & { replayed: boolean }> {
    const { body, replayed } = await this.db.tx(ctx, (tx) => this.idempotency.run(tx, ctx.orgId, 'expenses.create', key, input, async () => {
      const e = await this.post(tx, ctx, {
        amountPaise: input.amountPaise,
        category: input.category,
        method: input.method,
        expenseDate: this.businessDate(ctx, input.expenseDate),
        payee: input.payee ?? null,
        description: input.description,
        notes: input.notes ?? null,
      });
      return this.load(tx, ctx.orgId, e.id);
    }));
    return { ...body, replayed };
  }

  reverse(ctx: OrgContext, id: string, reason: string): Promise<{ original: ExpenseDto; reversal: ExpenseDto }> {
    return this.db.tx(ctx, async (tx) => {
      const [e] = await tx.select().from(expenses).where(and(eq(expenses.orgId, ctx.orgId), eq(expenses.id, id))).for('update');
      if (!e) throw notFound('Expense');
      if (e.kind === 'reversal') throw invalidState('A reversal cannot itself be reversed');
      if (e.status === 'reversed') throw invalidState('This expense has already been reversed');
      await tx.update(expenses).set({ status: 'reversed' }).where(eq(expenses.id, e.id));
      // Taken back on its own date, so the month it was wrongly in stays true.
      const date = e.expenseDate;
      const reference = await this.refs.next(tx, ctx.orgId, 'ERV', date);
      const [rev] = await tx
        .insert(expenses)
        .values({
          orgId: ctx.orgId,
          reference,
          kind: 'reversal',
          expenseDate: date,
          category: e.category,
          amountPaise: e.amountPaise,
          method: e.method,
          payee: e.payee,
          description: `Reversal of ${e.reference}: ${reason}`.slice(0, 200),
          reversesId: e.id,
          createdBy: ctx.userId,
        })
        .returning();
      const journalId = await this.journal.post(tx, {
        orgId: ctx.orgId,
        date,
        description: `${reference} reverses ${e.reference}`,
        sourceType: 'expense',
        sourceId: rev!.id,
        userId: ctx.userId,
        lines: [
          { account: cashAccount(e.method), debit: e.amountPaise },
          { account: '5000', credit: e.amountPaise },
        ],
      });
      await tx.update(expenses).set({ journalEntryId: journalId }).where(eq(expenses.id, rev!.id));
      await this.audit.record(tx, {
        orgId: ctx.orgId,
        actorType: 'user',
        actorUserId: ctx.userId,
        action: 'expense.reversed',
        entityType: 'expense',
        entityId: e.id,
        summary: `Reversed expense ${e.reference} (${formatINR(e.amountPaise)})`,
        metadata: { reason, reversalId: rev!.id },
        ipHash: ctx.ipHash,
      });
      return { original: await this.load(tx, ctx.orgId, e.id), reversal: await this.load(tx, ctx.orgId, rev!.id) };
    });
  }

  get(ctx: OrgContext, id: string): Promise<ExpenseDto> {
    return this.db.tx(ctx, (tx) => this.load(tx, ctx.orgId, id));
  }

  list(ctx: OrgContext, q: z.output<typeof listExpensesQuery>): Promise<ExpenseListResponse> {
    return this.db.tx(ctx, async (tx) => {
      const conds: (SQL | undefined)[] = [
        q.category ? eq(expenses.category, q.category) : undefined,
        q.from ? gte(expenses.expenseDate, q.from) : undefined,
        q.to ? lte(expenses.expenseDate, q.to) : undefined,
      ];
      if (q.search) {
        const s = `%${q.search.replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
        conds.push(or(ilike(expenses.description, s), ilike(expenses.payee, s), ilike(expenses.reference, s)));
      }
      const filtered = and(eq(expenses.orgId, ctx.orgId), ...conds);
      // Totals always net reversals out, regardless of whether reversed rows are listed.
      const cats = await tx
        .select({
          category: expenses.category,
          net: sql<string>`coalesce(sum(case when ${expenses.kind} = 'reversal' then -${expenses.amountPaise} else ${expenses.amountPaise} end), 0)`,
        })
        .from(expenses)
        .where(filtered)
        .groupBy(expenses.category);
      const visible = q.includeReversed ? filtered : and(filtered, eq(expenses.kind, 'expense'), eq(expenses.status, 'posted'));
      const [count] = await tx.select({ n: sql<number>`count(*)::int` }).from(expenses).where(visible);
      const rows = await tx
        .select({ e: expenses, reversedById: reversals.id })
        .from(expenses)
        .leftJoin(reversals, eq(reversals.reversesId, expenses.id))
        .where(visible)
        .orderBy(desc(expenses.expenseDate), desc(expenses.createdAt))
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize);
      const byCategory = cats
        .map((c) => ({ category: c.category, netPaise: paiseFromDb(c.net) }))
        .filter((c) => c.netPaise !== 0)
        .sort((a, b) => b.netPaise - a.netPaise);
      return {
        items: rows.map((r) => toDto(r.e, r.reversedById)),
        page: q.page,
        pageSize: q.pageSize,
        total: count?.n ?? 0,
        netTotalPaise: byCategory.reduce((s, c) => s + c.netPaise, 0),
        byCategory,
      };
    });
  }

  // ------------------------------------------------------------------ Recurring schedules

  private async recurringDto(tx: TenantTx, ctx: OrgContext, r: RecurringRow, periods?: Map<string, Set<string>>): Promise<RecurringExpenseDto> {
    const today = this.today(ctx);
    const recorded = (periods ?? (await recordedPeriodsByRecurring(tx, ctx.orgId))).get(r.id) ?? new Set<string>();
    const [last] = await tx
      .select({ id: expenses.id, period: expenses.recurringPeriod, date: expenses.expenseDate })
      .from(expenses)
      .where(and(eq(expenses.recurringExpenseId, r.id), eq(expenses.kind, 'expense'), eq(expenses.status, 'posted')))
      .orderBy(desc(expenses.recurringPeriod))
      .limit(1);
    const upcoming = r.active ? scheduledBetween(r, recorded, addDays(today, 1), addDays(today, 400))[0] ?? null : null;
    return {
      id: r.id,
      description: r.description,
      category: r.category,
      amountPaise: r.amountPaise,
      method: r.method,
      payee: r.payee,
      frequency: r.frequency,
      startDate: r.startDate,
      endDate: r.endDate,
      active: r.active,
      dueOccurrences: dueOccurrences(r, recorded, today),
      nextOccurrence: upcoming,
      lastRecorded: last ? { expenseId: last.id, period: last.period!, expenseDate: last.date } : null,
    };
  }

  createRecurring(ctx: OrgContext, input: z.output<typeof createRecurringExpenseSchema>): Promise<RecurringExpenseDto> {
    return this.db.tx(ctx, async (tx) => {
      const [r] = await tx
        .insert(recurringExpenses)
        .values({
          orgId: ctx.orgId,
          description: input.description,
          category: input.category,
          amountPaise: input.amountPaise,
          method: input.method,
          payee: input.payee ?? null,
          frequency: input.frequency,
          startDate: input.startDate,
          endDate: input.endDate ?? null,
          createdBy: ctx.userId,
        })
        .returning();
      await this.audit.record(tx, {
        orgId: ctx.orgId,
        actorType: 'user',
        actorUserId: ctx.userId,
        action: 'expense.schedule_created',
        entityType: 'recurring_expense',
        entityId: r!.id,
        summary: `Scheduled ${input.frequency} expense "${input.description}" of ${formatINR(input.amountPaise)} from ${formatLocalDate(input.startDate)}`,
        ipHash: ctx.ipHash,
      });
      return this.recurringDto(tx, ctx, r!);
    });
  }

  listRecurring(ctx: OrgContext): Promise<RecurringExpenseDto[]> {
    return this.db.tx(ctx, async (tx) => {
      const rows = await tx
        .select()
        .from(recurringExpenses)
        .where(eq(recurringExpenses.orgId, ctx.orgId))
        .orderBy(desc(recurringExpenses.active), recurringExpenses.description);
      const periods = await recordedPeriodsByRecurring(tx, ctx.orgId);
      const out: RecurringExpenseDto[] = [];
      for (const r of rows) out.push(await this.recurringDto(tx, ctx, r, periods));
      return out;
    });
  }

  updateRecurring(ctx: OrgContext, id: string, input: z.output<typeof updateRecurringExpenseSchema>): Promise<RecurringExpenseDto> {
    return this.db.tx(ctx, async (tx) => {
      const [r] = await tx
        .select()
        .from(recurringExpenses)
        .where(and(eq(recurringExpenses.orgId, ctx.orgId), eq(recurringExpenses.id, id)))
        .for('update');
      if (!r) throw notFound('Schedule');
      if (input.endDate && input.endDate < r.startDate) throw new AppError('VALIDATION_FAILED', 400, 'End date is before the start date');
      const patch: Partial<typeof recurringExpenses.$inferInsert> = { updatedAt: new Date() };
      if (input.active !== undefined) patch.active = input.active;
      if (input.amountPaise !== undefined) patch.amountPaise = input.amountPaise;
      if (input.description !== undefined) patch.description = input.description;
      if (input.endDate !== undefined) patch.endDate = input.endDate;
      const [updated] = await tx.update(recurringExpenses).set(patch).where(eq(recurringExpenses.id, id)).returning();
      await this.audit.record(tx, {
        orgId: ctx.orgId,
        actorType: 'user',
        actorUserId: ctx.userId,
        action: 'expense.schedule_updated',
        entityType: 'recurring_expense',
        entityId: id,
        summary: `Updated schedule "${r.description}"`,
        metadata: { before: { active: r.active, amountPaise: r.amountPaise, endDate: r.endDate }, after: input },
        ipHash: ctx.ipHash,
      });
      return this.recurringDto(tx, ctx, updated!);
    });
  }

  /** Turn one scheduled occurrence into an actual expense. Each period can be recorded once. */
  recordOccurrence(ctx: OrgContext, id: string, input: z.output<typeof recordRecurringSchema>): Promise<ExpenseDto> {
    return this.db.tx(ctx, async (tx) => {
      const [r] = await tx
        .select()
        .from(recurringExpenses)
        .where(and(eq(recurringExpenses.orgId, ctx.orgId), eq(recurringExpenses.id, id)))
        .for('update');
      if (!r) throw notFound('Schedule');
      if (!r.active) throw invalidState('This schedule is paused');
      const rule = ruleOf(r);
      if (occurrencesBetween(rule, input.occurrenceDate, input.occurrenceDate).length !== 1) {
        throw new AppError('VALIDATION_FAILED', 400, 'That date is not part of this schedule');
      }
      const period = periodKey(rule, input.occurrenceDate);
      const e = await this.post(tx, ctx, {
        amountPaise: input.amountPaise ?? r.amountPaise,
        category: r.category,
        method: input.method ?? r.method,
        expenseDate: this.businessDate(ctx, input.expenseDate),
        payee: r.payee,
        description: `${r.description} (${r.frequency === 'monthly' ? formatLocalDate(input.occurrenceDate).slice(3) : formatLocalDate(input.occurrenceDate)})`,
        notes: input.notes ?? null,
        recurringExpenseId: r.id,
        recurringPeriod: period,
      });
      return this.load(tx, ctx.orgId, e.id);
    });
  }
}
