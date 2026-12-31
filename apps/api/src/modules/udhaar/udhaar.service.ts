import { Injectable } from '@nestjs/common';
import { and, eq, ilike, inArray, notInArray, or, sql, type SQL } from 'drizzle-orm';
import {
  correctUdhaarSchema,
  createUdhaarSchema,
  listUdhaarQuery,
  type CreditCheckResponse,
  type CreateUdhaarResponse,
  type Paginated,
  type UdhaarDto,
} from '@flowledger/contracts';
import {
  creditTransactions,
  customerBalance,
  customerDisputes,
  customers,
  disputeMessages,
  organizations,
  reevaluatePromises,
  type TenantTx,
} from '@flowledger/database';
import { addDays, creditUtilization, evaluateCreditLimit, formatINR, type CreditUtilization, type Paise } from '@flowledger/domain';

export function utilizationDto(u: CreditUtilization) {
  return { level: u.level, percent: u.percent, availableCreditPaise: u.availableCredit, label: u.label };
}
import type { z } from 'zod';
import { AuditService } from '../../common/audit';
import { DbService } from '../../common/db';
import { AppError, invalidState, notFound } from '../../common/errors';
import { IdempotencyService } from '../../common/idempotency';
import type { OrgContext } from '../../common/request-context';
import { LedgerService, type CustomerRow, type PostDebitInput } from './ledger.service';
import { loadUdhaarDtos } from './udhaar.queries';

type CreateInput = z.output<typeof createUdhaarSchema>;
type CorrectInput = z.output<typeof correctUdhaarSchema>;

@Injectable()
export class UdhaarService {
  constructor(
    private readonly db: DbService,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
  ) {}

  private async policy(tx: TenantTx, orgId: string) {
    const [org] = await tx
      .select({ mode: organizations.creditPolicyMode, warnPct: organizations.creditWarnPct, nearPct: organizations.creditNearPct })
      .from(organizations)
      .where(eq(organizations.id, orgId));
    return { mode: org?.mode ?? 'warn', thresholds: { warnPct: org?.warnPct ?? 70, nearPct: org?.nearPct ?? 90 } };
  }

  private async evaluate(tx: TenantTx, ctx: OrgContext, customer: CustomerRow, amount: Paise): Promise<CreditCheckResponse> {
    const exposure = await this.ledger.exposure(tx, ctx, customer.id);
    const { mode, thresholds } = await this.policy(tx, ctx.orgId);
    const r = evaluateCreditLimit(
      this.ledger.limitsOf(customer),
      { balance: exposure.balance, oldestOverdueDays: exposure.oldestOverdueDays, openEntries: exposure.openItems.length },
      amount,
      mode,
    );
    return {
      decision: r.decision,
      violations: r.violations,
      availableCreditPaise: r.availableCredit,
      projectedBalancePaise: r.projectedBalance,
      // Overriding needs the role permission AND the customer must allow overrides.
      canOverride: ctx.permissions.has('udhaar.override_limit') && customer.allowLimitOverride,
      utilization: utilizationDto(creditUtilization(customer.creditLimitPaise, exposure.balance, thresholds)),
      projectedUtilization: utilizationDto(creditUtilization(customer.creditLimitPaise, r.projectedBalance, thresholds)),
    };
  }

  /** Pre-flight check so the UI can warn before the user taps "Record". */
  checkCredit(ctx: OrgContext, customerId: string, amount: Paise): Promise<CreditCheckResponse> {
    return this.db.tx(ctx, async (tx) => {
      const [c] = await tx
        .select()
        .from(customers)
        .where(and(eq(customers.orgId, ctx.orgId), eq(customers.id, customerId)));
      if (!c) throw notFound('Customer');
      return this.evaluate(tx, ctx, c, amount);
    });
  }

  async create(ctx: OrgContext, input: CreateInput, key: string): Promise<CreateUdhaarResponse & { replayed: boolean }> {
    const { body, replayed } = await this.db.tx(ctx, (tx) =>
      this.idempotency.run(tx, ctx.orgId, 'udhaar.create', key, input, () => this.createInTx(tx, ctx, input)),
    );
    return { ...body, replayed };
  }

  /**
   * Record udhaar inside an existing transaction. The customer row lock taken here serialises
   * concurrent entries, so two simultaneous requests cannot both slip under a credit limit.
   */
  async createInTx(
    tx: TenantTx,
    ctx: OrgContext,
    input: CreateInput,
    source: 'manual' | 'voice' | 'sale' = 'manual',
    posting: Pick<PostDebitInput, 'journalCredits'> = {},
  ): Promise<CreateUdhaarResponse> {
    {
      const customer = await this.ledger.lockCustomer(tx, ctx.orgId, input.customerId);
      const check = await this.evaluate(tx, ctx, customer, input.amountPaise);

      let creditOverride: Record<string, unknown> | null = null;
      if (check.decision === 'block') {
        throw new AppError('CREDIT_LIMIT_BLOCKED', 422, 'This entry is blocked by the credit policy', check);
      }
      if (check.decision === 'override_required') {
        if (!check.canOverride) {
          throw new AppError(
            'CREDIT_LIMIT_OVERRIDE_REQUIRED',
            403,
            'This entry exceeds the credit policy. Ask a manager or owner to approve it.',
            check,
          );
        }
        if (!input.overrideReason) {
          throw new AppError('CREDIT_LIMIT_OVERRIDE_REQUIRED', 422, 'Give a reason to override the credit limit', check);
        }
        creditOverride = { mode: 'override', reason: input.overrideReason, byUserId: ctx.userId, violations: check.violations };
      } else if (check.decision === 'warn') {
        creditOverride = {
          mode: 'warn',
          reason: input.overrideReason ?? 'Recorded after credit warning',
          byUserId: ctx.userId,
          violations: check.violations,
        };
      }

      const transactionDate = this.ledger.businessDate(ctx, input.transactionDate);
      const dueDate =
        input.dueDate ?? (customer.paymentTermsDays != null ? addDays(transactionDate, customer.paymentTermsDays) : null);
      const entry = await this.ledger.postDebit(tx, ctx, {
        customerId: customer.id,
        kind: 'udhaar',
        amount: input.amountPaise,
        transactionDate,
        dueDate,
        description: input.description,
        invoiceNumber: input.invoiceNumber ?? null,
        notes: input.notes ?? null,
        items: input.items,
        creditOverride,
        journalCredits: posting.journalCredits,
      });

      await this.audit.record(tx, {
        orgId: ctx.orgId,
        actorType: 'user',
        actorUserId: ctx.userId,
        action: creditOverride ? `udhaar.created_with_credit_${creditOverride.mode as string}` : 'udhaar.created',
        entityType: 'credit_transaction',
        entityId: entry.id,
        summary: `Recorded udhaar ${entry.reference} of ${formatINR(entry.amountPaise)} for ${customer.name}`,
        metadata: { amountPaise: entry.amountPaise, customerId: customer.id, creditOverride, source },
        ipHash: ctx.ipHash,
      });
      await this.audit.event(tx, ctx.orgId, 'udhaar.created', 'credit_transaction', entry.id, {
        customerId: customer.id,
        amountPaise: entry.amountPaise,
      });

      const [dto] = await loadUdhaarDtos(tx, ctx.orgId, eq(creditTransactions.id, entry.id));
      const balanceAfterPaise = await customerBalance(tx, ctx.orgId, customer.id);
      return { entry: dto!, creditCheck: check, balanceAfterPaise };
    }
  }

  async list(ctx: OrgContext, query: z.output<typeof listUdhaarQuery>): Promise<Paginated<UdhaarDto>> {
    return this.db.tx(ctx, async (tx) => {
      // Money given back and undone payments live in the customer's ledger, not in the udhaar list.
      const conds: (SQL | undefined)[] = [
        notInArray(creditTransactions.kind, ['payment_reversal', 'refund']),
        sql`not exists (select 1 from credit_transactions o where o.id = "credit_transactions"."reverses_id" and o.kind = 'refund')`,
      ];
      if (query.customerId) conds.push(eq(creditTransactions.customerId, query.customerId));
      if (query.ackStatus) conds.push(eq(creditTransactions.ackStatus, query.ackStatus));
      const allocatedSql = sql`coalesce((select sum(pa.amount_paise) from payment_allocations pa
        where pa.credit_transaction_id = "credit_transactions"."id" and pa.voided_at is null), 0)`;
      const debitPosted = and(eq(creditTransactions.status, 'posted'), inArray(creditTransactions.kind, ['udhaar', 'opening_balance']));
      if (query.status === 'reversed') conds.push(eq(creditTransactions.status, 'reversed'));
      if (query.status === 'open') conds.push(debitPosted, sql`${creditTransactions.amountPaise} > ${allocatedSql}`);
      if (query.status === 'settled') conds.push(debitPosted, sql`${creditTransactions.amountPaise} = ${allocatedSql}`);
      if (query.status === 'overdue') {
        const today = this.ledger.today(ctx);
        conds.push(debitPosted, sql`${creditTransactions.amountPaise} > ${allocatedSql}`, sql`${creditTransactions.dueDate} < ${today}`);
      }
      if (query.search) {
        const q = `%${query.search.replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
        conds.push(or(ilike(creditTransactions.reference, q), ilike(creditTransactions.description, q), ilike(customers.name, q)));
      }
      const where = and(...conds);
      const [count] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(creditTransactions)
        .innerJoin(customers, eq(customers.id, creditTransactions.customerId))
        .where(and(eq(creditTransactions.orgId, ctx.orgId), where));
      const items = await loadUdhaarDtos(tx, ctx.orgId, where, {
        limit: query.pageSize,
        offset: (query.page - 1) * query.pageSize,
      });
      return { items, page: query.page, pageSize: query.pageSize, total: count?.n ?? 0 };
    });
  }

  async get(ctx: OrgContext, id: string): Promise<UdhaarDto> {
    return this.db.tx(ctx, async (tx) => {
      const [dto] = await loadUdhaarDtos(tx, ctx.orgId, eq(creditTransactions.id, id));
      if (!dto) throw notFound('Entry');
      return dto;
    });
  }

  async correct(ctx: OrgContext, id: string, input: CorrectInput): Promise<{ original: UdhaarDto; reversal: UdhaarDto; replacement: UdhaarDto | null }> {
    return this.db.tx(ctx, (tx) => this.correctInTx(tx, ctx, id, input, null));
  }

  /**
   * Correction = reversal of the original (kept for audit) + optional replacement entry.
   * Used directly and by dispute resolution. Any open dispute on the entry is closed as corrected.
   */
  async correctInTx(
    tx: TenantTx,
    ctx: OrgContext,
    id: string,
    input: CorrectInput,
    resolvingDisputeId: string | null,
  ): Promise<{ original: UdhaarDto; reversal: UdhaarDto; replacement: UdhaarDto | null }> {
    const [peek] = await tx
      .select({ customerId: creditTransactions.customerId })
      .from(creditTransactions)
      .where(and(eq(creditTransactions.orgId, ctx.orgId), eq(creditTransactions.id, id)));
    if (!peek) throw notFound('Entry');
    await this.ledger.lockCustomer(tx, ctx.orgId, peek.customerId);
    // Re-read under the customer lock.
    const [entry] = await tx.select().from(creditTransactions).where(eq(creditTransactions.id, id));
    if (!entry) throw notFound('Entry');
    if (entry.kind === 'reversal') throw invalidState('Reversal entries cannot be corrected');
    if (entry.kind === 'refund' || entry.kind === 'payment_reversal') throw invalidState('Undo this from the customer\'s ledger instead');
    if (entry.status === 'reversed') throw invalidState('This entry has already been corrected');

    const { reversal } = await this.ledger.reverseEntry(tx, ctx, entry, input.reason);

    let replacementId: string | null = null;
    if (input.replacement) {
      const replacement = await this.ledger.postDebit(tx, ctx, {
        customerId: entry.customerId,
        kind: entry.kind,
        amount: input.replacement.amountPaise,
        transactionDate: entry.transactionDate,
        dueDate: input.replacement.dueDate ?? entry.dueDate,
        description: input.replacement.description,
        invoiceNumber: entry.invoiceNumber,
        notes: `Replaces ${entry.reference}. ${input.reason}`.slice(0, 1000),
      });
      replacementId = replacement.id;
      await this.audit.record(tx, {
        orgId: ctx.orgId,
        actorType: 'user',
        actorUserId: ctx.userId,
        action: 'udhaar.replacement_created',
        entityType: 'credit_transaction',
        entityId: replacement.id,
        summary: `${replacement.reference} (${formatINR(replacement.amountPaise)}) replaces ${entry.reference} (${formatINR(entry.amountPaise)})`,
        metadata: { originalId: entry.id, reason: input.reason },
        ipHash: ctx.ipHash,
      });
    }

    // Close any open dispute on this entry as corrected (unless the caller is resolving it).
    const open = await tx
      .select({ id: customerDisputes.id })
      .from(customerDisputes)
      .where(
        and(
          eq(customerDisputes.orgId, ctx.orgId),
          eq(customerDisputes.creditTransactionId, entry.id),
          inArray(customerDisputes.status, ['open', 'under_review']),
        ),
      );
    for (const d of open) {
      if (d.id === resolvingDisputeId) continue;
      await tx
        .update(customerDisputes)
        .set({
          status: 'resolved_corrected',
          resolutionNote: `Entry corrected: ${input.reason}`,
          resolvedBy: ctx.userId,
          resolvedAt: new Date(),
          correctionTransactionId: replacementId ?? reversal.id,
        })
        .where(eq(customerDisputes.id, d.id));
      await tx.insert(disputeMessages).values({
        orgId: ctx.orgId,
        disputeId: d.id,
        authorType: 'system',
        message: `The shop corrected entry ${entry.reference}: ${input.reason}`,
      });
    }

    await reevaluatePromises(tx, ctx.orgId, entry.customerId, this.ledger.today(ctx));

    const dtos = await loadUdhaarDtos(
      tx,
      ctx.orgId,
      inArray(creditTransactions.id, [entry.id, reversal.id, ...(replacementId ? [replacementId] : [])]),
    );
    const find = (x: string) => dtos.find((d) => d.id === x)!;
    return { original: find(entry.id), reversal: find(reversal.id), replacement: replacementId ? find(replacementId) : null };
  }
}
