import { Injectable } from '@nestjs/common';
import { and, asc, eq, lte, sql, type SQL } from 'drizzle-orm';
import {
  createPromiseSchema,
  listPromisesQuery,
  reschedulePromiseSchema,
  type Paginated,
  type PromiseDto,
} from '@flowledger/contracts';
import { customerBalance, customers, paymentPromises, type TenantTx } from '@flowledger/database';
import { evaluatePromise, formatINR, formatLocalDate, type LocalDate } from '@flowledger/domain';
import type { z } from 'zod';
import { AuditService } from '../../common/audit';
import { DbService } from '../../common/db';
import { AppError, invalidState, notFound } from '../../common/errors';
import type { OrgContext } from '../../common/request-context';
import { LedgerService } from '../udhaar/ledger.service';

type Row = typeof paymentPromises.$inferSelect;

export async function loadPromiseDtos(
  tx: TenantTx,
  orgId: string,
  where: SQL | undefined,
  today: LocalDate,
  limit = 1000,
  offset = 0,
): Promise<PromiseDto[]> {
  const rows = await tx
    .select({ p: paymentPromises, customerName: customers.name })
    .from(paymentPromises)
    .innerJoin(customers, eq(customers.id, paymentPromises.customerId))
    .where(and(eq(paymentPromises.orgId, orgId), where))
    .orderBy(asc(paymentPromises.promisedDate), asc(paymentPromises.createdAt))
    .limit(limit)
    .offset(offset);
  return rows.map(({ p, customerName }) => toDto(p, customerName, today));
}

/** Status shown is evaluated at read time too, so a past-due promise never displays as "upcoming" if the worker is behind. */
function toDto(p: Row, customerName: string, today: LocalDate): PromiseDto {
  const status = evaluatePromise(
    { status: p.status, promisedAmount: p.promisedAmountPaise, promisedDate: p.promisedDate },
    p.paidTowardsPaise,
    today,
  );
  return {
    id: p.id,
    customerId: p.customerId,
    customerName,
    promisedAmountPaise: p.promisedAmountPaise,
    promisedDate: p.promisedDate,
    paymentMethod: p.paymentMethod,
    notes: p.notes,
    status,
    paidTowardsPaise: p.paidTowardsPaise,
    rescheduledToId: p.rescheduledToId,
    recordedBy: p.recordedBy ?? '',
    createdAt: p.createdAt.toISOString(),
  };
}

@Injectable()
export class PromisesService {
  constructor(
    private readonly db: DbService,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
  ) {}

  create(ctx: OrgContext, input: z.output<typeof createPromiseSchema>): Promise<PromiseDto> {
    return this.db.tx(ctx, async (tx) => {
      const customer = await this.ledger.lockCustomer(tx, ctx.orgId, input.customerId);
      const today = this.ledger.today(ctx);
      if (input.promisedDate < today) throw new AppError('VALIDATION_FAILED', 400, 'The promised date cannot be in the past');
      if ((await customerBalance(tx, ctx.orgId, customer.id)) <= 0) throw invalidState(`${customer.name} does not owe anything, so there is nothing to promise`);
      const [p] = await tx
        .insert(paymentPromises)
        .values({
          orgId: ctx.orgId,
          customerId: customer.id,
          promisedAmountPaise: input.promisedAmountPaise,
          promisedDate: input.promisedDate,
          madeOnDate: today,
          paymentMethod: input.paymentMethod ?? null,
          notes: input.notes ?? null,
          recordedBy: ctx.userId,
        })
        .returning();
      await this.audit.record(tx, {
        orgId: ctx.orgId,
        actorType: 'user',
        actorUserId: ctx.userId,
        action: 'promise.created',
        entityType: 'payment_promise',
        entityId: p!.id,
        summary: `${customer.name} promised ${formatINR(input.promisedAmountPaise)} by ${formatLocalDate(input.promisedDate)}`,
        ipHash: ctx.ipHash,
      });
      return toDto(p!, customer.name, today);
    });
  }

  list(ctx: OrgContext, q: z.output<typeof listPromisesQuery>): Promise<Paginated<PromiseDto>> {
    return this.db.tx(ctx, async (tx) => {
      const where = and(
        q.status ? eq(paymentPromises.status, q.status) : undefined,
        q.customerId ? eq(paymentPromises.customerId, q.customerId) : undefined,
        q.dueOnOrBefore ? lte(paymentPromises.promisedDate, q.dueOnOrBefore) : undefined,
      );
      const [count] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(paymentPromises)
        .where(and(eq(paymentPromises.orgId, ctx.orgId), where));
      const items = await loadPromiseDtos(tx, ctx.orgId, where, this.ledger.today(ctx), q.pageSize, (q.page - 1) * q.pageSize);
      return { items, page: q.page, pageSize: q.pageSize, total: count?.n ?? 0 };
    });
  }

  private async lockPromise(tx: TenantTx, orgId: string, id: string): Promise<Row> {
    const [p] = await tx
      .select()
      .from(paymentPromises)
      .where(and(eq(paymentPromises.orgId, orgId), eq(paymentPromises.id, id)))
      .for('update');
    if (!p) throw notFound('Promise');
    return p;
  }

  /** Rescheduling closes the old promise (kept for history) and creates a linked new one. */
  reschedule(ctx: OrgContext, id: string, input: z.output<typeof reschedulePromiseSchema>): Promise<PromiseDto> {
    return this.db.tx(ctx, async (tx) => {
      const old = await this.lockPromise(tx, ctx.orgId, id);
      const today = this.ledger.today(ctx);
      if (!['upcoming', 'missed', 'partially_fulfilled'].includes(old.status)) {
        throw invalidState(`A ${old.status.replace('_', ' ')} promise cannot be rescheduled`);
      }
      if (input.promisedDate < today) throw new AppError('VALIDATION_FAILED', 400, 'The new date cannot be in the past');
      const [next] = await tx
        .insert(paymentPromises)
        .values({
          orgId: ctx.orgId,
          customerId: old.customerId,
          promisedAmountPaise: input.promisedAmountPaise ?? old.promisedAmountPaise,
          promisedDate: input.promisedDate,
          madeOnDate: today,
          paymentMethod: old.paymentMethod,
          notes: input.notes ?? old.notes,
          recordedBy: ctx.userId,
        })
        .returning();
      await tx
        .update(paymentPromises)
        .set({ status: 'rescheduled', rescheduledToId: next!.id, updatedAt: new Date() })
        .where(eq(paymentPromises.id, old.id));
      await this.audit.record(tx, {
        orgId: ctx.orgId,
        actorType: 'user',
        actorUserId: ctx.userId,
        action: 'promise.rescheduled',
        entityType: 'payment_promise',
        entityId: old.id,
        summary: `Promise moved from ${formatLocalDate(old.promisedDate)} to ${formatLocalDate(input.promisedDate)}`,
        metadata: { newPromiseId: next!.id },
        ipHash: ctx.ipHash,
      });
      const [c] = await tx.select({ name: customers.name }).from(customers).where(eq(customers.id, old.customerId));
      return toDto(next!, c?.name ?? '', today);
    });
  }

  cancel(ctx: OrgContext, id: string): Promise<PromiseDto> {
    return this.db.tx(ctx, async (tx) => {
      const p = await this.lockPromise(tx, ctx.orgId, id);
      if (p.status !== 'upcoming') throw invalidState('Only upcoming promises can be cancelled');
      const [updated] = await tx
        .update(paymentPromises)
        .set({ status: 'cancelled', updatedAt: new Date() })
        .where(eq(paymentPromises.id, id))
        .returning();
      await this.audit.record(tx, {
        orgId: ctx.orgId,
        actorType: 'user',
        actorUserId: ctx.userId,
        action: 'promise.cancelled',
        entityType: 'payment_promise',
        entityId: id,
        summary: 'Cancelled a payment promise',
        ipHash: ctx.ipHash,
      });
      const [c] = await tx.select({ name: customers.name }).from(customers).where(eq(customers.id, p.customerId));
      return toDto(updated!, c?.name ?? '', this.ledger.today(ctx));
    });
  }
}
