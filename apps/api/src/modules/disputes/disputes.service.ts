import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import {
  createDisputeSchema,
  listDisputesQuery,
  resolveDisputeSchema,
  type DisputeDto,
  type Paginated,
} from '@flowledger/contracts';
import { creditTransactions, customerDisputes, customers, customerStatements, disputeMessages, users, type TenantTx } from '@flowledger/database';
import type { z } from 'zod';
import { AuditService } from '../../common/audit';
import { DbService } from '../../common/db';
import { forbidden, invalidState, notFound } from '../../common/errors';
import type { OrgContext } from '../../common/request-context';
import { UdhaarService } from '../udhaar/udhaar.service';

const OPEN = ['open', 'under_review'] as const;

@Injectable()
export class DisputesService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly udhaar: UdhaarService,
  ) {}

  private async load(tx: TenantTx, orgId: string, where: SQL | undefined, limit = 1000, offset = 0): Promise<DisputeDto[]> {
    const rows = await tx
      .select({
        d: customerDisputes,
        customerName: customers.name,
        ref: creditTransactions.reference,
        amount: creditTransactions.amountPaise,
        statementNumber: customerStatements.statementNumber,
      })
      .from(customerDisputes)
      .innerJoin(customers, eq(customers.id, customerDisputes.customerId))
      .leftJoin(creditTransactions, eq(creditTransactions.id, customerDisputes.creditTransactionId))
      .leftJoin(customerStatements, eq(customerStatements.id, customerDisputes.statementId))
      .where(and(eq(customerDisputes.orgId, orgId), where))
      .orderBy(desc(customerDisputes.createdAt))
      .limit(limit)
      .offset(offset);
    const ids = rows.map((r) => r.d.id);
    const msgs = ids.length
      ? await tx
          .select({ m: disputeMessages, authorName: users.name })
          .from(disputeMessages)
          .leftJoin(users, eq(users.id, disputeMessages.authorUserId))
          .where(and(eq(disputeMessages.orgId, orgId), inArray(disputeMessages.disputeId, ids)))
          .orderBy(asc(disputeMessages.createdAt))
      : [];
    return rows.map(({ d, customerName, ref, amount, statementNumber }) => ({
      id: d.id,
      customerId: d.customerId,
      customerName,
      creditTransactionId: d.creditTransactionId,
      creditReference: ref ?? null,
      amountPaise: amount ?? null,
      statementId: d.statementId,
      statementNumber: statementNumber ?? null,
      reason: d.reason,
      status: d.status,
      raisedBy: d.raisedBy,
      resolutionNote: d.resolutionNote,
      resolvedAt: d.resolvedAt?.toISOString() ?? null,
      messages: msgs
        .filter((x) => x.m.disputeId === d.id)
        .map(({ m, authorName }) => ({
          id: m.id,
          authorType: m.authorType,
          authorName: m.authorType === 'customer' ? customerName : authorName,
          message: m.message,
          createdAt: m.createdAt.toISOString(),
        })),
      createdAt: d.createdAt.toISOString(),
    }));
  }

  list(ctx: OrgContext, q: z.output<typeof listDisputesQuery>): Promise<Paginated<DisputeDto>> {
    return this.db.tx(ctx, async (tx) => {
      const where = and(
        q.status ? eq(customerDisputes.status, q.status) : undefined,
        q.customerId ? eq(customerDisputes.customerId, q.customerId) : undefined,
      );
      const [count] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(customerDisputes)
        .where(and(eq(customerDisputes.orgId, ctx.orgId), where));
      const items = await this.load(tx, ctx.orgId, where, q.pageSize, (q.page - 1) * q.pageSize);
      return { items, page: q.page, pageSize: q.pageSize, total: count?.n ?? 0 };
    });
  }

  get(ctx: OrgContext, id: string): Promise<DisputeDto> {
    return this.db.tx(ctx, async (tx) => {
      const [d] = await this.load(tx, ctx.orgId, eq(customerDisputes.id, id));
      if (!d) throw notFound('Dispute');
      return d;
    });
  }

  /** Staff records a dispute the customer raised in person or by phone. */
  create(ctx: OrgContext, input: z.output<typeof createDisputeSchema>): Promise<DisputeDto> {
    return this.db.tx(ctx, async (tx) => {
      const [entry] = await tx
        .select()
        .from(creditTransactions)
        .where(and(eq(creditTransactions.orgId, ctx.orgId), eq(creditTransactions.id, input.creditTransactionId)))
        .for('update');
      if (!entry) throw notFound('Entry');
      if ((entry.kind !== 'udhaar' && entry.kind !== 'opening_balance') || entry.status !== 'posted') throw invalidState('Only active entries can be disputed');
      const [d] = await tx
        .insert(customerDisputes)
        .values({
          orgId: ctx.orgId,
          customerId: entry.customerId,
          creditTransactionId: entry.id,
          reason: input.reason,
          raisedBy: 'staff',
          status: 'open',
        })
        .returning({ id: customerDisputes.id });
      await tx.insert(disputeMessages).values({
        orgId: ctx.orgId,
        disputeId: d!.id,
        authorType: 'staff',
        authorUserId: ctx.userId,
        message: input.message,
      });
      if (input.reason !== 'clarification_requested') {
        await tx.update(creditTransactions).set({ ackStatus: 'disputed' }).where(eq(creditTransactions.id, entry.id));
      }
      await this.audit.record(tx, {
        orgId: ctx.orgId,
        actorType: 'user',
        actorUserId: ctx.userId,
        action: 'dispute.recorded_by_staff',
        entityType: 'dispute',
        entityId: d!.id,
        summary: `Recorded a customer dispute on ${entry.reference}`,
        metadata: { reason: input.reason },
        ipHash: ctx.ipHash,
      });
      const [dto] = await this.load(tx, ctx.orgId, eq(customerDisputes.id, d!.id));
      return dto!;
    });
  }

  comment(ctx: OrgContext, id: string, message: string): Promise<DisputeDto> {
    return this.db.tx(ctx, async (tx) => {
      const [d] = await tx
        .select()
        .from(customerDisputes)
        .where(and(eq(customerDisputes.orgId, ctx.orgId), eq(customerDisputes.id, id)))
        .for('update');
      if (!d) throw notFound('Dispute');
      if (!OPEN.includes(d.status as (typeof OPEN)[number])) throw invalidState('This dispute is already resolved');
      await tx.insert(disputeMessages).values({ orgId: ctx.orgId, disputeId: id, authorType: 'staff', authorUserId: ctx.userId, message });
      if (d.status === 'open') await tx.update(customerDisputes).set({ status: 'under_review' }).where(eq(customerDisputes.id, id));
      await this.audit.record(tx, {
        orgId: ctx.orgId,
        actorType: 'user',
        actorUserId: ctx.userId,
        action: 'dispute.commented',
        entityType: 'dispute',
        entityId: id,
        summary: 'Added a note to a dispute',
        ipHash: ctx.ipHash,
      });
      const [dto] = await this.load(tx, ctx.orgId, eq(customerDisputes.id, id));
      return dto!;
    });
  }

  /**
   * Resolve a dispute. Never deletes or edits the original entry:
   *  - upheld: the entry stands as recorded; its status remains visibly "disputed".
   *  - corrected: the entry is reversed and optionally replaced (see UdhaarService.correctInTx).
   */
  resolve(ctx: OrgContext, id: string, input: z.output<typeof resolveDisputeSchema>): Promise<DisputeDto> {
    if (input.resolution === 'corrected' && !ctx.permissions.has('udhaar.correct')) {
      throw forbidden('Your role cannot correct entries');
    }
    return this.db.tx(ctx, async (tx) => {
      const [d] = await tx
        .select()
        .from(customerDisputes)
        .where(and(eq(customerDisputes.orgId, ctx.orgId), eq(customerDisputes.id, id)))
        .for('update');
      if (!d) throw notFound('Dispute');
      if (!OPEN.includes(d.status as (typeof OPEN)[number])) throw invalidState('This dispute is already resolved');

      let correctionId: string | null = null;
      if (input.resolution === 'corrected' && !d.creditTransactionId) {
        throw invalidState('This query is about a whole statement. Correct the specific entry from the ledger instead.');
      }
      if (input.resolution === 'corrected' && d.creditTransactionId) {
        const result = await this.udhaar.correctInTx(
          tx,
          ctx,
          d.creditTransactionId,
          { reason: `Dispute resolution: ${input.note}`.slice(0, 500), replacement: input.replacement },
          d.id,
        );
        correctionId = result.replacement?.id ?? result.reversal.id;
      }

      await tx
        .update(customerDisputes)
        .set({
          status: input.resolution === 'corrected' ? 'resolved_corrected' : 'resolved_upheld',
          resolutionNote: input.note,
          resolvedBy: ctx.userId,
          resolvedAt: new Date(),
          correctionTransactionId: correctionId,
        })
        .where(eq(customerDisputes.id, id));
      await tx.insert(disputeMessages).values({
        orgId: ctx.orgId,
        disputeId: id,
        authorType: 'staff',
        authorUserId: ctx.userId,
        message: `${input.resolution === 'corrected' ? 'Corrected' : 'Entry kept as recorded'}: ${input.note}`,
      });
      await this.audit.record(tx, {
        orgId: ctx.orgId,
        actorType: 'user',
        actorUserId: ctx.userId,
        action: `dispute.resolved_${input.resolution}`,
        entityType: 'dispute',
        entityId: id,
        summary: `Resolved dispute (${input.resolution})`,
        metadata: { note: input.note, correctionId },
        ipHash: ctx.ipHash,
      });
      const [dto] = await this.load(tx, ctx.orgId, eq(customerDisputes.id, id));
      return dto!;
    });
  }
}
