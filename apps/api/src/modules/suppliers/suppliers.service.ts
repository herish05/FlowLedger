import { Injectable } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import {
  createSupplierSchema,
  listSuppliersQuery,
  updateSupplierSchema,
  type Paginated,
  type SupplierDetail,
  type SupplierStatementRow,
  type SupplierSummary,
} from '@flowledger/contracts';
import { purchases, supplierPayments, suppliers } from '@flowledger/database';
import { add, compareLocalDates, paiseFromDb, sub, type Paise } from '@flowledger/domain';
import type { z } from 'zod';
import { AuditService } from '../../common/audit';
import { DbService } from '../../common/db';
import { invalidState, notFound } from '../../common/errors';
import type { OrgContext } from '../../common/request-context';
import { PayablesService } from '../payables/payables.service';
import { loadBillItems, supplierBalance } from '../payables/payables.queries';

@Injectable()
export class SuppliersService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly payables: PayablesService,
  ) {}

  async create(ctx: OrgContext, input: z.output<typeof createSupplierSchema>): Promise<SupplierDetail> {
    const id = await this.db.tx(ctx, async (tx) => {
      const [s] = await tx
        .insert(suppliers)
        .values({
          orgId: ctx.orgId,
          name: input.name,
          phone: input.phone ?? null,
          gstin: input.gstin ?? null,
          address: input.address ?? null,
          notes: input.notes ?? null,
          paymentTermsDays: input.paymentTermsDays ?? null,
          createdBy: ctx.userId,
        })
        .returning({ id: suppliers.id });
      await this.audit.record(tx, {
        orgId: ctx.orgId,
        actorType: 'user',
        actorUserId: ctx.userId,
        action: 'supplier.created',
        entityType: 'supplier',
        entityId: s!.id,
        summary: `Added supplier ${input.name}`,
        ipHash: ctx.ipHash,
      });
      return s!.id;
    });
    return this.detail(ctx, id);
  }

  list(ctx: OrgContext, q: z.output<typeof listSuppliersQuery>): Promise<Paginated<SupplierSummary>> {
    return this.db.tx(ctx, async (tx) => {
      const today = this.payables.today(ctx);
      const search = q.search ? `%${q.search.replace(/[%_\\]/g, (m) => `\\${m}`)}%` : null;
      const filter = q.filter === 'payable' ? sql`where payable > 0` : q.filter === 'overdue' ? sql`where overdue > 0` : sql``;
      const res = await tx.execute<{
        id: string;
        name: string;
        phone: string | null;
        gstin: string | null;
        created_at: Date | string;
        payable: string;
        overdue: string;
        total: number;
      }>(sql`
        with bal as (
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
          where s.org_id = ${ctx.orgId} and s.archived_at is null
            ${search ? sql`and (s.name ilike ${search} or s.phone ilike ${search} or s.gstin ilike ${search})` : sql``}
        )
        select *, count(*) over ()::int as total from bal ${filter}
        order by payable desc, lower(name), id
        limit ${q.pageSize} offset ${(q.page - 1) * q.pageSize}`);
      return {
        items: res.rows.map((r) => ({
          id: r.id,
          name: r.name,
          phone: r.phone,
          gstin: r.gstin,
          payablePaise: paiseFromDb(r.payable),
          overduePaise: paiseFromDb(r.overdue),
          createdAt: new Date(r.created_at).toISOString(),
        })),
        page: q.page,
        pageSize: q.pageSize,
        total: res.rows[0]?.total ?? 0,
      };
    });
  }

  detail(ctx: OrgContext, id: string): Promise<SupplierDetail> {
    return this.db.tx(ctx, async (tx) => {
      const [s] = await tx.select().from(suppliers).where(and(eq(suppliers.orgId, ctx.orgId), eq(suppliers.id, id)));
      if (!s) throw notFound('Supplier');
      const today = this.payables.today(ctx);
      const [sums] = await tx
        .select({
          billed: sql<string>`coalesce(sum(${purchases.amountPaise}) filter (where ${purchases.kind} = 'bill'), 0)`,
          reversed: sql<string>`coalesce(sum(${purchases.amountPaise}) filter (where ${purchases.kind} = 'reversal'), 0)`,
        })
        .from(purchases)
        .where(and(eq(purchases.orgId, ctx.orgId), eq(purchases.supplierId, id)));
      const [paid] = await tx
        .select({
          total: sql<string>`coalesce(sum(${supplierPayments.amountPaise}) filter (where ${supplierPayments.reversedAt} is null), 0)`,
          unapplied: sql<string>`coalesce(sum(${supplierPayments.unappliedPaise}), 0)`,
        })
        .from(supplierPayments)
        .where(and(eq(supplierPayments.orgId, ctx.orgId), eq(supplierPayments.supplierId, id)));
      const open = (await loadBillItems(tx, ctx.orgId, id)).filter((b) => b.amount > b.allocated);
      let overdue: Paise = 0;
      for (const b of open) if (b.dueDate && compareLocalDates(b.dueDate, today) < 0) overdue = add(overdue, sub(b.amount, b.allocated));
      const next = open.filter((b) => b.dueDate).sort((a, b) => compareLocalDates(a.dueDate!, b.dueDate!))[0];
      return {
        id: s.id,
        name: s.name,
        phone: s.phone,
        gstin: s.gstin,
        payablePaise: await supplierBalance(tx, ctx.orgId, id),
        overduePaise: overdue,
        createdAt: s.createdAt.toISOString(),
        address: s.address,
        notes: s.notes,
        paymentTermsDays: s.paymentTermsDays,
        totals: {
          totalBilledPaise: paiseFromDb(sums?.billed),
          totalPaidPaise: paiseFromDb(paid?.total),
          totalReversedPaise: paiseFromDb(sums?.reversed),
          unappliedPaise: paiseFromDb(paid?.unapplied),
          openBills: open.length,
        },
        nextDue: next ? { purchaseId: next.id, dueDate: next.dueDate!, openPaise: sub(next.amount, next.allocated) } : null,
      };
    });
  }

  async update(ctx: OrgContext, id: string, input: z.output<typeof updateSupplierSchema>): Promise<SupplierDetail> {
    await this.db.tx(ctx, async (tx) => {
      const [s] = await tx.select().from(suppliers).where(and(eq(suppliers.orgId, ctx.orgId), eq(suppliers.id, id)));
      if (!s) throw notFound('Supplier');
      const patch: Record<string, unknown> = { updatedAt: new Date() };
      for (const [k, v] of Object.entries(input)) if (v !== undefined) patch[k] = v;
      await tx.update(suppliers).set(patch).where(eq(suppliers.id, id));
      await this.audit.record(tx, {
        orgId: ctx.orgId,
        actorType: 'user',
        actorUserId: ctx.userId,
        action: 'supplier.updated',
        entityType: 'supplier',
        entityId: id,
        summary: `Updated supplier ${s.name}`,
        metadata: { changed: Object.keys(patch).filter((k) => k !== 'updatedAt') },
        ipHash: ctx.ipHash,
      });
    });
    return this.detail(ctx, id);
  }

  archive(ctx: OrgContext, id: string): Promise<{ ok: true }> {
    return this.db.tx(ctx, async (tx) => {
      const s = await this.payables.lockSupplier(tx, ctx.orgId, id);
      const balance = await supplierBalance(tx, ctx.orgId, id);
      if (balance !== 0) throw invalidState('Suppliers with an outstanding balance or advance cannot be archived');
      await tx.update(suppliers).set({ archivedAt: new Date(), updatedAt: new Date() }).where(eq(suppliers.id, id));
      await this.audit.record(tx, {
        orgId: ctx.orgId,
        actorType: 'user',
        actorUserId: ctx.userId,
        action: 'supplier.archived',
        entityType: 'supplier',
        entityId: id,
        summary: `Archived supplier ${s.name}`,
        ipHash: ctx.ipHash,
      });
      return { ok: true as const };
    });
  }

  /** Supplier account statement: bills increase what you owe, payments and reversals reduce it. */
  statement(ctx: OrgContext, id: string): Promise<{ supplierId: string; rows: SupplierStatementRow[]; closingBalancePaise: number }> {
    return this.db.tx(ctx, async (tx) => {
      const [s] = await tx.select({ id: suppliers.id }).from(suppliers).where(and(eq(suppliers.orgId, ctx.orgId), eq(suppliers.id, id)));
      if (!s) throw notFound('Supplier');
      const bills = await tx.select().from(purchases).where(and(eq(purchases.orgId, ctx.orgId), eq(purchases.supplierId, id)));
      const pays = await tx
        .select()
        .from(supplierPayments)
        .where(and(eq(supplierPayments.orgId, ctx.orgId), eq(supplierPayments.supplierId, id)));
      const entries = [
        ...bills.map((b) => ({
          id: b.id,
          kind: b.kind,
          date: b.billDate,
          createdAt: b.createdAt.toISOString(),
          reference: b.reference,
          description: b.billNumber ? `${b.description} (bill ${b.billNumber})` : b.description,
          billed: b.kind === 'reversal' ? 0 : b.amountPaise,
          paid: b.kind === 'reversal' ? b.amountPaise : 0,
          reversed: b.status === 'reversed',
        })),
        ...pays.map((p) => ({
          id: p.id,
          kind: 'payment' as const,
          date: p.paymentDate,
          createdAt: p.createdAt.toISOString(),
          reference: p.reference,
          description: `${p.method.replace('_', ' ').toUpperCase()} payment${p.externalReference ? ` (ref ${p.externalReference})` : ''}`,
          billed: 0,
          paid: p.amountPaise,
          reversed: p.reversedAt !== null,
        })),
      ].sort((a, b) => compareLocalDates(a.date, b.date) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
      let balance: Paise = 0;
      const rows = entries.map((e) => {
        balance = sub(add(balance, e.billed), e.paid);
        return {
          id: e.id,
          kind: e.kind,
          date: e.date,
          createdAt: e.createdAt,
          reference: e.reference,
          description: e.description,
          billedPaise: e.billed,
          paidPaise: e.paid,
          balancePaise: balance,
          reversed: e.reversed,
        };
      });
      return { supplierId: id, rows, closingBalancePaise: balance };
    });
  }
}
