import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gte, ilike, inArray, isNull, lte, or, sql, type SQL } from 'drizzle-orm';
import {
  createCreditNoteSchema,
  createProductSchema,
  createSaleSchema,
  invoiceSettingsSchema,
  listProductsQuery,
  listSalesQuery,
  updateProductSchema,
  type CreateSaleResponse,
  type CreditNoteDto,
  type InvoiceSettingsDto,
  type Paginated,
  type ProductDto,
  type SaleDto,
  type SalePaymentStatus,
} from '@flowledger/contracts';
import {
  creditNoteItems,
  creditNotes,
  creditTransactions,
  customerBalance,
  customers,
  documentSequences,
  loadDebitItems,
  organizations,
  payments,
  products,
  reevaluatePromises,
  saleItems,
  sales,
  cancelQueuedReminders,
  type TenantTx,
} from '@flowledger/database';
import {
  allocateFifo,
  computeInvoice,
  financialYear,
  formatINR,
  formatInvoiceNumber,
  GstError,
  returnLine,
  stateCodeFromGstin,
  supplyTypeFor,
  type InvoiceLineInput,
  type LocalDate,
  type Paise,
} from '@flowledger/domain';
import type { z } from 'zod';
import { AuditService } from '../../common/audit';
import { DbService } from '../../common/db';
import { AppError, conflict, invalidState, notFound } from '../../common/errors';
import { IdempotencyService } from '../../common/idempotency';
import { JournalService } from '../../common/journal';
import type { OrgContext } from '../../common/request-context';
import { LedgerService } from '../udhaar/ledger.service';
import { UdhaarService } from '../udhaar/udhaar.service';

type CreateSaleInput = z.output<typeof createSaleSchema>;
type CreateCreditNoteInput = z.output<typeof createCreditNoteSchema>;
type ProductRow = typeof products.$inferSelect;
type SaleRow = typeof sales.$inferSelect;
type OrgRow = typeof organizations.$inferSelect;

const cashAccount = (mode: string) => (mode === 'cash' ? '1000' : '1010') as '1000' | '1010';

const toProductDto = (p: ProductRow): ProductDto => ({
  id: p.id,
  name: p.name,
  sku: p.sku,
  hsnCode: p.hsnCode,
  unit: p.unit,
  salePricePaise: p.salePricePaise,
  priceIncludesTax: p.priceIncludesTax,
  gstRateBp: p.gstRateBp,
  costPricePaise: p.costPricePaise,
  archived: p.archivedAt !== null,
});

const invoiceSettingsDto = (o: OrgRow): InvoiceSettingsDto => ({
  gstin: o.gstin,
  stateCode: o.stateCode ?? stateCodeFromGstin(o.gstin),
  invoicePrefix: o.invoicePrefix,
  creditNotePrefix: o.creditNotePrefix,
  roundInvoiceTotals: o.roundInvoiceTotals,
  documentType: o.gstin ? 'tax_invoice' : 'bill_of_supply',
});

/** Payment status of an invoice from its udhaar entry (credit sales) and credit notes. */
export function salePaymentStatus(
  sale: Pick<SaleRow, 'paymentMode' | 'totalPaise' | 'dueDate'>,
  returnedPaise: Paise,
  outstandingPaise: Paise,
  paidPaise: Paise,
  today: LocalDate,
): SalePaymentStatus {
  if (returnedPaise >= sale.totalPaise) return 'returned';
  if (sale.paymentMode !== 'credit' || outstandingPaise === 0) return 'paid';
  if (sale.dueDate && sale.dueDate < today) return 'overdue';
  return paidPaise > 0 ? 'partially_paid' : 'unpaid';
}

/** SQL for the amount still owed on a credit sale's udhaar entry. */
const allocatedSql = sql`coalesce((select sum(pa.amount_paise) from payment_allocations pa
  where pa.credit_transaction_id = "sales"."credit_transaction_id" and pa.voided_at is null), 0)`;
const returnedSql = sql`coalesce((select sum(cn.total_paise) from credit_notes cn where cn.sale_id = "sales"."id"), 0)`;

@Injectable()
export class SalesService {
  constructor(
    private readonly db: DbService,
    private readonly ledger: LedgerService,
    private readonly udhaar: UdhaarService,
    private readonly journal: JournalService,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
  ) {}

  // ------------------------------------------------------------------ Invoice settings

  async settings(ctx: OrgContext): Promise<InvoiceSettingsDto> {
    return this.db.tx(ctx, async (tx) => invoiceSettingsDto(await this.org(tx, ctx.orgId)));
  }

  async updateSettings(ctx: OrgContext, input: z.output<typeof invoiceSettingsSchema>): Promise<InvoiceSettingsDto> {
    return this.db.tx(ctx, async (tx) => {
      const before = await this.org(tx, ctx.orgId);
      const patch: Partial<OrgRow> = {};
      if (input.gstin !== undefined) patch.gstin = input.gstin;
      if (input.stateCode !== undefined) patch.stateCode = input.stateCode;
      if (input.invoicePrefix !== undefined) patch.invoicePrefix = input.invoicePrefix;
      if (input.creditNotePrefix !== undefined) patch.creditNotePrefix = input.creditNotePrefix;
      if (input.roundInvoiceTotals !== undefined) patch.roundInvoiceTotals = input.roundInvoiceTotals;
      const gstin = patch.gstin !== undefined ? patch.gstin : before.gstin;
      const state = patch.stateCode !== undefined ? patch.stateCode : before.stateCode;
      if (gstin && state && stateCodeFromGstin(gstin) !== state) {
        throw new AppError('VALIDATION_FAILED', 422, 'State code must match the first two digits of the GSTIN');
      }
      if ((patch.invoicePrefix ?? before.invoicePrefix) === (patch.creditNotePrefix ?? before.creditNotePrefix)) {
        throw new AppError('VALIDATION_FAILED', 422, 'Invoice and credit note prefixes must differ');
      }
      if (Object.keys(patch).length) {
        await tx.update(organizations).set({ ...patch, updatedAt: new Date() }).where(eq(organizations.id, ctx.orgId));
        await this.audit.record(tx, {
          orgId: ctx.orgId,
          actorType: 'user',
          actorUserId: ctx.userId,
          action: 'invoice_settings.updated',
          entityType: 'organization',
          entityId: ctx.orgId,
          summary: 'Updated invoice settings',
          metadata: { before: invoiceSettingsDto(before), changes: patch },
          ipHash: ctx.ipHash,
        });
      }
      return invoiceSettingsDto(await this.org(tx, ctx.orgId));
    });
  }

  // ------------------------------------------------------------------ Products

  listProducts(ctx: OrgContext, q: z.output<typeof listProductsQuery>): Promise<Paginated<ProductDto>> {
    return this.db.tx(ctx, async (tx) => {
      const where = and(
        eq(products.orgId, ctx.orgId),
        q.includeArchived ? undefined : isNull(products.archivedAt),
        q.search ? or(ilike(products.name, `%${escapeLike(q.search)}%`), ilike(products.sku, `%${escapeLike(q.search)}%`)) : undefined,
      );
      const [count] = await tx.select({ n: sql<number>`count(*)::int` }).from(products).where(where);
      const rows = await tx
        .select()
        .from(products)
        .where(where)
        .orderBy(asc(sql`lower(${products.name})`))
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize);
      return { items: rows.map(toProductDto), page: q.page, pageSize: q.pageSize, total: count?.n ?? 0 };
    });
  }

  createProduct(ctx: OrgContext, input: z.output<typeof createProductSchema>): Promise<ProductDto> {
    return this.db.tx(ctx, async (tx) => {
      await this.assertProductUnique(tx, ctx.orgId, input.name, input.sku ?? null, null);
      const [p] = await tx
        .insert(products)
        .values({
          orgId: ctx.orgId,
          name: input.name,
          sku: input.sku ?? null,
          hsnCode: input.hsnCode ?? null,
          unit: input.unit,
          salePricePaise: input.salePricePaise,
          priceIncludesTax: input.priceIncludesTax,
          gstRateBp: input.gstRateBp,
          costPricePaise: input.costPricePaise ?? null,
        })
        .returning();
      await this.audit.record(tx, {
        orgId: ctx.orgId,
        actorType: 'user',
        actorUserId: ctx.userId,
        action: 'product.created',
        entityType: 'product',
        entityId: p!.id,
        summary: `Added product ${p!.name} at ${formatINR(p!.salePricePaise)}`,
        metadata: { product: toProductDto(p!) },
        ipHash: ctx.ipHash,
      });
      return toProductDto(p!);
    });
  }

  updateProduct(ctx: OrgContext, id: string, input: z.output<typeof updateProductSchema>): Promise<ProductDto> {
    return this.db.tx(ctx, async (tx) => {
      const [before] = await tx.select().from(products).where(and(eq(products.orgId, ctx.orgId), eq(products.id, id))).for('update');
      if (!before) throw notFound('Product');
      const { archived, ...fields } = input;
      if (fields.name !== undefined || fields.sku !== undefined) {
        await this.assertProductUnique(tx, ctx.orgId, fields.name ?? before.name, fields.sku !== undefined ? (fields.sku ?? null) : before.sku, id);
      }
      const patch: Partial<ProductRow> = { updatedAt: new Date() };
      for (const [k, v] of Object.entries(fields)) if (v !== undefined) (patch as Record<string, unknown>)[k] = v;
      if (archived !== undefined) patch.archivedAt = archived ? (before.archivedAt ?? new Date()) : null;
      const [p] = await tx.update(products).set(patch).where(eq(products.id, id)).returning();
      await this.audit.record(tx, {
        orgId: ctx.orgId,
        actorType: 'user',
        actorUserId: ctx.userId,
        action: archived ? 'product.archived' : 'product.updated',
        entityType: 'product',
        entityId: id,
        // Price changes never affect issued invoices: sale lines keep their own copy.
        summary: `Updated product ${p!.name}`,
        metadata: { before: toProductDto(before), after: toProductDto(p!) },
        ipHash: ctx.ipHash,
      });
      return toProductDto(p!);
    });
  }

  private async assertProductUnique(tx: TenantTx, orgId: string, name: string, sku: string | null, exceptId: string | null) {
    const clash = await tx
      .select({ id: products.id, name: products.name, sku: products.sku })
      .from(products)
      .where(
        and(
          eq(products.orgId, orgId),
          exceptId ? sql`${products.id} <> ${exceptId}` : undefined,
          or(
            and(isNull(products.archivedAt), sql`lower(${products.name}) = lower(${name})`),
            sku ? eq(products.sku, sku) : undefined,
          ),
        ),
      )
      .limit(1);
    if (clash[0]) {
      throw conflict(clash[0].sku && clash[0].sku === sku ? `SKU ${sku} is already used by ${clash[0].name}` : `A product named "${name}" already exists`);
    }
  }

  // ------------------------------------------------------------------ Sales

  async create(ctx: OrgContext, input: CreateSaleInput, key: string): Promise<CreateSaleResponse & { replayed: boolean }> {
    const { body, replayed } = await this.db.tx(ctx, (tx) =>
      this.idempotency.run(tx, ctx.orgId, 'sales.create', key, input, () => this.createInTx(tx, ctx, input)),
    );
    return { ...body, replayed };
  }

  private async createInTx(tx: TenantTx, ctx: OrgContext, input: CreateSaleInput): Promise<CreateSaleResponse> {
    const org = await this.org(tx, ctx.orgId);
    const today = this.ledger.today(ctx);
    const saleDate = input.saleDate ?? today;
    if (saleDate > today) throw new AppError('VALIDATION_FAILED', 422, 'A sale cannot be dated in the future');
    const documentType = org.gstin ? 'tax_invoice' : 'bill_of_supply';

    let customer: { id: string; name: string; paymentTermsDays: number | null } | null = null;
    if (input.customerId) {
      const [c] = await tx
        .select({ id: customers.id, name: customers.name, paymentTermsDays: customers.paymentTermsDays, archivedAt: customers.archivedAt })
        .from(customers)
        .where(and(eq(customers.orgId, ctx.orgId), eq(customers.id, input.customerId)));
      if (!c) throw notFound('Customer');
      if (c.archivedAt) throw invalidState('This customer is archived');
      customer = c;
    }

    const sellerState = stateCodeFromGstin(org.gstin) ?? org.stateCode;
    const buyerState = stateCodeFromGstin(input.buyerGstin) ?? input.buyerStateCode ?? null;
    const supplyType = supplyTypeFor(sellerState, buyerState);

    // Resolve lines against the catalogue. The sale keeps its own copy of every value.
    const productIds = [...new Set(input.lines.map((l) => l.productId).filter((v): v is string => Boolean(v)))];
    const catalogue = productIds.length
      ? await tx.select().from(products).where(and(eq(products.orgId, ctx.orgId), inArray(products.id, productIds)))
      : [];
    const byId = new Map(catalogue.map((p) => [p.id, p]));
    const resolved = input.lines.map((l, i) => {
      const p = l.productId ? byId.get(l.productId) : undefined;
      if (l.productId && !p) throw new AppError('VALIDATION_FAILED', 422, `Line ${i + 1}: product not found`);
      if (p?.archivedAt) throw new AppError('VALIDATION_FAILED', 422, `Line ${i + 1}: ${p.name} is archived`);
      const unitPricePaise = l.unitPricePaise ?? p?.salePricePaise;
      if (unitPricePaise === undefined) throw new AppError('VALIDATION_FAILED', 422, `Line ${i + 1}: enter a price`);
      let gstRateBp = l.gstRateBp ?? p?.gstRateBp ?? 0;
      if (documentType === 'bill_of_supply') {
        // A business without a GSTIN must not charge GST.
        if (l.gstRateBp && l.gstRateBp > 0) {
          throw new AppError('GST_NOT_REGISTERED', 422, 'Add your GSTIN in invoice settings before charging GST');
        }
        gstRateBp = 0;
      }
      return {
        productId: p?.id ?? null,
        name: l.name ?? p!.name,
        hsnCode: l.hsnCode ?? p?.hsnCode ?? null,
        unit: l.unit ?? p?.unit ?? null,
        quantityMilli: l.quantityMilli,
        unitPricePaise,
        priceIncludesTax: l.priceIncludesTax ?? p?.priceIncludesTax ?? true,
        discountPaise: l.discountPaise,
        gstRateBp,
        costPricePaise: p?.costPricePaise ?? null,
      };
    });

    let totals;
    try {
      totals = computeInvoice(
        resolved.map(
          (l): InvoiceLineInput => ({
            quantityMilli: l.quantityMilli,
            unitPricePaise: l.unitPricePaise,
            discountPaise: l.discountPaise,
            gstRateBp: l.gstRateBp,
            taxInclusive: l.priceIncludesTax,
          }),
        ),
        supplyType,
        org.roundInvoiceTotals,
      );
    } catch (e) {
      if (e instanceof GstError) throw new AppError('VALIDATION_FAILED', 422, e.message);
      throw e;
    }
    if (totals.grandTotalPaise <= 0) throw new AppError('VALIDATION_FAILED', 422, 'The invoice total must be more than zero');
    const costPaise = resolved.every((l) => l.costPricePaise !== null)
      ? resolved.reduce((s, l) => s + Math.round((l.costPricePaise! * l.quantityMilli) / 1000), 0)
      : null;
    const taxPaise = totals.totalTaxPaise;
    const salesCredit = totals.grandTotalPaise - taxPaise;
    if (salesCredit < 0) throw new AppError('VALIDATION_FAILED', 422, 'Invoice total is too small after rounding');

    // Gap-free number: the counter row is locked until this transaction ends; a rollback frees it.
    const fy = financialYear(saleDate);
    const seq = await this.nextSequence(tx, ctx.orgId, 'invoice', fy);
    let invoiceNumber: string;
    try {
      invoiceNumber = formatInvoiceNumber(org.invoicePrefix, fy, seq);
    } catch (e) {
      if (e instanceof GstError) throw new AppError('VALIDATION_FAILED', 422, e.message);
      throw e;
    }

    // Credit sale: the udhaar entry goes through the same credit policy, acknowledgement and reminder flow.
    let creditTransactionId: string | null = null;
    let journalEntryId: string | null = null;
    let creditCheck: unknown = null;
    let balanceAfterPaise: number | null = null;
    let dueDate: LocalDate | null = null;
    if (input.paymentMode === 'credit') {
      const res = await this.udhaar.createInTx(
        tx,
        ctx,
        {
          customerId: customer!.id,
          amountPaise: totals.grandTotalPaise,
          transactionDate: saleDate,
          dueDate: input.dueDate,
          description: `Invoice ${invoiceNumber} (${resolved.length} item${resolved.length === 1 ? '' : 's'})`,
          invoiceNumber,
          notes: input.notes,
          overrideReason: input.overrideReason,
        },
        'sale',
        {
          journalCredits: [
            { account: '4000', credit: salesCredit },
            { account: '2100', credit: taxPaise },
          ],
        },
      );
      creditTransactionId = res.entry.id;
      dueDate = res.entry.dueDate;
      creditCheck = res.creditCheck;
      balanceAfterPaise = res.balanceAfterPaise;
      const [ct] = await tx.select({ j: creditTransactions.journalEntryId }).from(creditTransactions).where(eq(creditTransactions.id, res.entry.id));
      journalEntryId = ct?.j ?? null;
    }

    const [sale] = await tx
      .insert(sales)
      .values({
        orgId: ctx.orgId,
        invoiceNumber,
        financialYear: fy,
        sequence: seq,
        documentType,
        saleDate,
        dueDate,
        customerId: customer?.id ?? null,
        buyerName: input.buyerName ?? null,
        buyerGstin: input.buyerGstin ?? null,
        buyerStateCode: buyerState,
        supplyType,
        paymentMode: input.paymentMode,
        taxablePaise: totals.taxablePaise,
        cgstPaise: totals.cgstPaise,
        sgstPaise: totals.sgstPaise,
        igstPaise: totals.igstPaise,
        discountPaise: resolved.reduce((s, l) => s + l.discountPaise, 0),
        roundOffPaise: totals.roundOffPaise,
        totalPaise: totals.grandTotalPaise,
        costPaise,
        creditTransactionId,
        journalEntryId,
        notes: input.notes ?? null,
        createdBy: ctx.userId,
      })
      .returning();
    if (!sale) throw new Error('Failed to insert sale');

    await tx.insert(saleItems).values(
      resolved.map((l, i) => ({
        orgId: ctx.orgId,
        saleId: sale.id,
        lineNo: i + 1,
        productId: l.productId,
        name: l.name,
        hsnCode: l.hsnCode,
        unit: l.unit,
        quantityMilli: l.quantityMilli,
        unitPricePaise: l.unitPricePaise,
        priceIncludesTax: l.priceIncludesTax,
        discountPaise: l.discountPaise,
        gstRateBp: l.gstRateBp,
        taxablePaise: totals.lines[i]!.taxablePaise,
        cgstPaise: totals.lines[i]!.cgstPaise,
        sgstPaise: totals.lines[i]!.sgstPaise,
        igstPaise: totals.lines[i]!.igstPaise,
        totalPaise: totals.lines[i]!.totalPaise,
        costPricePaise: l.costPricePaise,
      })),
    );

    if (input.paymentMode !== 'credit') {
      const jid = await this.journal.post(tx, {
        orgId: ctx.orgId,
        date: saleDate,
        description: `${invoiceNumber} ${input.paymentMode} sale${customer ? ` to ${customer.name}` : ''}`,
        sourceType: 'sale',
        sourceId: sale.id,
        userId: ctx.userId,
        lines: [
          { account: cashAccount(input.paymentMode), debit: totals.grandTotalPaise },
          ...(salesCredit > 0 ? [{ account: '4000' as const, credit: salesCredit }] : []),
          ...(taxPaise > 0 ? [{ account: '2100' as const, credit: taxPaise }] : []),
        ],
      });
      await tx.update(sales).set({ journalEntryId: jid }).where(eq(sales.id, sale.id));
    }

    await this.audit.record(tx, {
      orgId: ctx.orgId,
      actorType: 'user',
      actorUserId: ctx.userId,
      action: 'sale.created',
      entityType: 'sale',
      entityId: sale.id,
      summary: `Issued ${invoiceNumber} for ${formatINR(totals.grandTotalPaise)} (${input.paymentMode})${customer ? ` to ${customer.name}` : ''}`,
      metadata: { totalPaise: totals.grandTotalPaise, taxPaise, paymentMode: input.paymentMode, creditTransactionId },
      ipHash: ctx.ipHash,
    });
    await this.audit.event(tx, ctx.orgId, 'sale.created', 'sale', sale.id, { totalPaise: totals.grandTotalPaise, paymentMode: input.paymentMode });

    const [dto] = await this.loadSales(tx, ctx, eq(sales.id, sale.id));
    return { sale: dto!, creditCheck, balanceAfterPaise };
  }

  list(ctx: OrgContext, q: z.output<typeof listSalesQuery>): Promise<Paginated<SaleDto>> {
    return this.db.tx(ctx, async (tx) => {
      const where = this.salesWhere(ctx, q);
      const [count] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(sales)
        .leftJoin(customers, eq(customers.id, sales.customerId))
        .where(and(eq(sales.orgId, ctx.orgId), where));
      const items = await this.loadSales(tx, ctx, where, { limit: q.pageSize, offset: (q.page - 1) * q.pageSize });
      return { items, page: q.page, pageSize: q.pageSize, total: count?.n ?? 0 };
    });
  }

  get(ctx: OrgContext, id: string): Promise<SaleDto> {
    return this.db.tx(ctx, async (tx) => {
      const [dto] = await this.loadSales(tx, ctx, eq(sales.id, id));
      if (!dto) throw notFound('Invoice');
      return dto;
    });
  }

  /** All matching sales (no paging) for CSV export, capped to keep responses bounded. */
  exportRows(ctx: OrgContext, q: z.output<typeof listSalesQuery>): Promise<SaleDto[]> {
    return this.db.tx(ctx, (tx) => this.loadSales(tx, ctx, this.salesWhere(ctx, q), { limit: 10_000, offset: 0 }));
  }

  /** Data for the invoice PDF: the sale plus the seller's details. */
  pdfData(ctx: OrgContext, id: string) {
    return this.db.tx(ctx, async (tx) => {
      const [dto] = await this.loadSales(tx, ctx, eq(sales.id, id));
      if (!dto) throw notFound('Invoice');
      const org = await this.org(tx, ctx.orgId);
      return { sale: dto, seller: this.sellerOf(org) };
    });
  }

  private sellerOf(org: OrgRow) {
    return {
      name: org.name,
      address: org.address,
      phone: org.phone,
      gstin: org.gstin,
      stateCode: stateCodeFromGstin(org.gstin) ?? org.stateCode,
    };
  }

  private salesWhere(ctx: OrgContext, q: z.output<typeof listSalesQuery>): SQL | undefined {
    const today = this.ledger.today(ctx);
    const outstanding = sql`(${sales.totalPaise} - ${allocatedSql})`;
    const statusSql: Record<string, SQL> = {
      returned: sql`${returnedSql} >= ${sales.totalPaise}`,
      paid: sql`${returnedSql} < ${sales.totalPaise} and (${sales.paymentMode} <> 'credit' or ${outstanding} = 0)`,
      overdue: sql`${returnedSql} < ${sales.totalPaise} and ${sales.paymentMode} = 'credit' and ${outstanding} > 0 and ${sales.dueDate} < ${today}`,
      partially_paid: sql`${sales.paymentMode} = 'credit' and ${outstanding} > 0 and (${sales.dueDate} is null or ${sales.dueDate} >= ${today})
        and ${allocatedSql} > 0`,
      unpaid: sql`${sales.paymentMode} = 'credit' and ${allocatedSql} = 0 and (${sales.dueDate} is null or ${sales.dueDate} >= ${today})`,
    };
    return and(
      q.customerId ? eq(sales.customerId, q.customerId) : undefined,
      q.paymentMode ? eq(sales.paymentMode, q.paymentMode) : undefined,
      q.from ? gte(sales.saleDate, q.from) : undefined,
      q.to ? lte(sales.saleDate, q.to) : undefined,
      q.paymentStatus ? statusSql[q.paymentStatus] : undefined,
      q.search
        ? or(
            ilike(sales.invoiceNumber, `%${escapeLike(q.search)}%`),
            ilike(sales.buyerName, `%${escapeLike(q.search)}%`),
            ilike(customers.name, `%${escapeLike(q.search)}%`),
          )
        : undefined,
    );
  }

  private async loadSales(tx: TenantTx, ctx: OrgContext, where: SQL | undefined, opts: { limit?: number; offset?: number } = {}): Promise<SaleDto[]> {
    const rows = await tx
      .select({
        s: sales,
        customerName: customers.name,
        creditReference: creditTransactions.reference,
        creditStatus: creditTransactions.status,
        allocated: sql<string>`${allocatedSql}`,
        creditNoteAllocated: sql<string>`coalesce((select sum(pa.amount_paise) from payment_allocations pa join payments p on p.id = pa.payment_id
          where pa.credit_transaction_id = "sales"."credit_transaction_id" and pa.voided_at is null and p.method = 'credit_note'), 0)`,
      })
      .from(sales)
      .leftJoin(customers, eq(customers.id, sales.customerId))
      .leftJoin(creditTransactions, eq(creditTransactions.id, sales.creditTransactionId))
      .where(and(eq(sales.orgId, ctx.orgId), where))
      .orderBy(desc(sales.saleDate), desc(sales.financialYear), desc(sales.sequence))
      .limit(opts.limit ?? 1000)
      .offset(opts.offset ?? 0);
    if (!rows.length) return [];
    const ids = rows.map((r) => r.s.id);
    const items = await tx
      .select({
        i: saleItems,
        returned: sql<string>`coalesce((select sum(cni.quantity_milli) from credit_note_items cni where cni.sale_item_id = "sale_items"."id"), 0)`,
      })
      .from(saleItems)
      .where(and(eq(saleItems.orgId, ctx.orgId), inArray(saleItems.saleId, ids)))
      .orderBy(asc(saleItems.lineNo));
    const notes = await tx
      .select()
      .from(creditNotes)
      .where(and(eq(creditNotes.orgId, ctx.orgId), inArray(creditNotes.saleId, ids)))
      .orderBy(asc(creditNotes.createdAt));
    const today = this.ledger.today(ctx);
    return rows.map(({ s, customerName, creditReference, allocated, creditNoteAllocated }) => {
      const myNotes = notes.filter((n) => n.saleId === s.id);
      const returnedPaise = myNotes.reduce((t, n) => t + n.totalPaise, 0);
      const alloc = Number(allocated);
      const outstandingPaise = s.paymentMode === 'credit' ? Math.max(0, s.totalPaise - alloc) : 0;
      const paidPaise = alloc - Number(creditNoteAllocated);
      return {
        id: s.id,
        invoiceNumber: s.invoiceNumber,
        documentType: s.documentType,
        saleDate: s.saleDate,
        dueDate: s.dueDate,
        customerId: s.customerId,
        customerName,
        buyerName: s.buyerName,
        buyerGstin: s.buyerGstin,
        supplyType: s.supplyType,
        paymentMode: s.paymentMode,
        taxablePaise: s.taxablePaise,
        cgstPaise: s.cgstPaise,
        sgstPaise: s.sgstPaise,
        igstPaise: s.igstPaise,
        discountPaise: s.discountPaise,
        roundOffPaise: s.roundOffPaise,
        totalPaise: s.totalPaise,
        returnedPaise,
        outstandingPaise,
        paymentStatus: salePaymentStatus(s, returnedPaise, outstandingPaise, paidPaise, today),
        creditTransactionId: s.creditTransactionId,
        creditReference,
        notes: s.notes,
        items: items
          .filter((x) => x.i.saleId === s.id)
          .map(({ i, returned }) => ({
            id: i.id,
            lineNo: i.lineNo,
            productId: i.productId,
            name: i.name,
            hsnCode: i.hsnCode,
            unit: i.unit,
            quantityMilli: i.quantityMilli,
            unitPricePaise: i.unitPricePaise,
            priceIncludesTax: i.priceIncludesTax,
            discountPaise: i.discountPaise,
            gstRateBp: i.gstRateBp,
            taxablePaise: i.taxablePaise,
            cgstPaise: i.cgstPaise,
            sgstPaise: i.sgstPaise,
            igstPaise: i.igstPaise,
            totalPaise: i.totalPaise,
            returnedQuantityMilli: Number(returned),
          })),
        creditNotes: myNotes.map((n) => ({
          id: n.id,
          noteNumber: n.noteNumber,
          noteDate: n.noteDate,
          totalPaise: n.totalPaise,
          settlement: n.settlement,
        })),
        createdBy: s.createdBy,
        createdAt: s.createdAt.toISOString(),
      };
    });
  }

  // ------------------------------------------------------------------ Credit notes (returns)

  async createCreditNote(
    ctx: OrgContext,
    saleId: string,
    input: CreateCreditNoteInput,
    key: string,
  ): Promise<{ creditNote: CreditNoteDto; sale: SaleDto; balanceAfterPaise: number | null; replayed: boolean }> {
    const { body, replayed } = await this.db.tx(ctx, (tx) =>
      this.idempotency.run(tx, ctx.orgId, `sales.credit_note:${saleId}`, key, input, () => this.creditNoteInTx(tx, ctx, saleId, input)),
    );
    return { ...body, replayed };
  }

  private async creditNoteInTx(tx: TenantTx, ctx: OrgContext, saleId: string, input: CreateCreditNoteInput) {
    const [peek] = await tx.select({ customerId: sales.customerId }).from(sales).where(and(eq(sales.orgId, ctx.orgId), eq(sales.id, saleId)));
    if (!peek) throw notFound('Invoice');
    // Lock order matches sale creation (customer, then document) to avoid deadlocks.
    if (peek.customerId) await this.ledger.lockCustomer(tx, ctx.orgId, peek.customerId);
    const [sale] = await tx.select().from(sales).where(eq(sales.id, saleId)).for('update');
    if (!sale) throw notFound('Invoice');

    if (sale.creditTransactionId) await this.ledger.assertNoDiscount(tx, sale.creditTransactionId);
    const today = this.ledger.today(ctx);
    const noteDate = input.noteDate ?? today;
    if (noteDate > today) throw new AppError('VALIDATION_FAILED', 422, 'A credit note cannot be dated in the future');
    if (noteDate < sale.saleDate) throw new AppError('VALIDATION_FAILED', 422, 'A credit note cannot be dated before its invoice');

    const settlement = input.settlement ?? (sale.paymentMode === 'credit' ? 'adjust_balance' : sale.paymentMode === 'cash' ? 'cash' : 'upi');
    if (settlement === 'adjust_balance' && !sale.customerId) {
      throw new AppError('VALIDATION_FAILED', 422, 'A walk-in sale can only be refunded, not adjusted against a balance');
    }

    const lines = await tx
      .select({
        i: saleItems,
        returned: sql<string>`coalesce((select sum(cni.quantity_milli) from credit_note_items cni where cni.sale_item_id = "sale_items"."id"), 0)`,
      })
      .from(saleItems)
      .where(and(eq(saleItems.orgId, ctx.orgId), eq(saleItems.saleId, sale.id)));
    const byId = new Map(lines.map((l) => [l.i.id, { item: l.i, returned: Number(l.returned) }]));
    const computed = input.lines.map((l) => {
      const found = byId.get(l.saleItemId);
      if (!found) throw new AppError('VALIDATION_FAILED', 422, 'An item does not belong to this invoice');
      if (found.returned + l.quantityMilli > found.item.quantityMilli) {
        throw new AppError('VALIDATION_FAILED', 422, `Cannot return more ${found.item.name} than was sold`);
      }
      const t = returnLine(found.item, found.returned, l.quantityMilli);
      return { ...l, item: found.item, ...t };
    });

    // The note that completes a full return also gives back the invoice's round-off.
    const fullyReturned = lines.every((l) => {
      const ret = Number(l.returned) + (computed.find((c) => c.saleItemId === l.i.id)?.quantityMilli ?? 0);
      return ret === l.i.quantityMilli;
    });
    const roundOff = fullyReturned ? sale.roundOffPaise : 0;
    const sum = (k: 'taxablePaise' | 'cgstPaise' | 'sgstPaise' | 'igstPaise' | 'totalPaise') => computed.reduce((s, c) => s + c[k], 0);
    const total = sum('totalPaise') + roundOff;
    if (total <= 0) throw new AppError('VALIDATION_FAILED', 422, 'Nothing to credit');
    const tax = sum('cgstPaise') + sum('sgstPaise') + sum('igstPaise');
    const costPaise = computed.every((c) => c.item.costPricePaise !== null)
      ? computed.reduce((s, c) => s + Math.round((c.item.costPricePaise! * c.quantityMilli) / 1000), 0)
      : null;

    // Money can only be handed back for goods that were paid for. Otherwise the return just lowers what is owed.
    if (settlement !== 'adjust_balance' && sale.creditTransactionId) {
      const own = (await loadDebitItems(tx, ctx.orgId, sale.customerId!)).find((i) => i.id === sale.creditTransactionId);
      if (own && own.amount > own.allocated) {
        throw new AppError('VALIDATION_FAILED', 422, 'This invoice is not fully paid yet. Reduce the customer\'s balance instead of giving money back.');
      }
    }

    const org = await this.org(tx, ctx.orgId);
    const fy = financialYear(noteDate);
    const seq = await this.nextSequence(tx, ctx.orgId, 'credit_note', fy);
    const noteNumber = formatInvoiceNumber(org.creditNotePrefix, fy, seq);

    // For 'adjust_balance', a non-cash settlement row reduces what the customer owes: first on this
    // invoice, then oldest-first on other open entries; anything left becomes an advance.
    let paymentId: string | null = null;
    if (settlement === 'adjust_balance') {
      const items = await loadDebitItems(tx, ctx.orgId, sale.customerId!);
      const own = items.find((i) => i.id === sale.creditTransactionId);
      const ownOpen = own ? Math.min(total, own.amount - own.allocated) : 0;
      const rest = allocateFifo(
        items.filter((i) => i.id !== sale.creditTransactionId),
        total - ownOpen,
      );
      const allocations = [...(ownOpen > 0 ? [{ itemId: own!.id, amount: ownOpen }] : []), ...rest.allocations];
      const [p] = await tx
        .insert(payments)
        .values({
          orgId: ctx.orgId,
          customerId: sale.customerId!,
          reference: noteNumber,
          amountPaise: total,
          unappliedPaise: rest.unapplied,
          method: 'credit_note',
          paymentDate: noteDate,
          notes: `Credit note ${noteNumber} against ${sale.invoiceNumber}: ${input.reason}`.slice(0, 500),
          recordedBy: ctx.userId,
        })
        .returning();
      paymentId = p!.id;
      await this.ledger.insertAllocations(tx, ctx, p!.id, allocations);
    }

    const [note] = await tx
      .insert(creditNotes)
      .values({
        orgId: ctx.orgId,
        noteNumber,
        financialYear: fy,
        sequence: seq,
        saleId: sale.id,
        noteDate,
        reason: input.reason,
        settlement,
        taxablePaise: sum('taxablePaise'),
        cgstPaise: sum('cgstPaise'),
        sgstPaise: sum('sgstPaise'),
        igstPaise: sum('igstPaise'),
        roundOffPaise: roundOff,
        totalPaise: total,
        costPaise,
        paymentId,
        createdBy: ctx.userId,
      })
      .returning();
    await tx.insert(creditNoteItems).values(
      computed.map((c) => ({
        orgId: ctx.orgId,
        creditNoteId: note!.id,
        saleItemId: c.saleItemId,
        quantityMilli: c.quantityMilli,
        taxablePaise: c.taxablePaise,
        cgstPaise: c.cgstPaise,
        sgstPaise: c.sgstPaise,
        igstPaise: c.igstPaise,
        totalPaise: c.totalPaise,
      })),
    );

    const salesDebit = total - tax;
    const jid = await this.journal.post(tx, {
      orgId: ctx.orgId,
      date: noteDate,
      description: `${noteNumber} return against ${sale.invoiceNumber}`,
      sourceType: 'credit_note',
      sourceId: note!.id,
      userId: ctx.userId,
      lines: [
        ...(salesDebit > 0 ? [{ account: '4000' as const, debit: salesDebit }] : []),
        ...(tax > 0 ? [{ account: '2100' as const, debit: tax }] : []),
        settlement === 'adjust_balance'
          ? { account: '1100' as const, customerId: sale.customerId, credit: total }
          : { account: cashAccount(settlement), credit: total },
      ],
    });
    await tx.update(creditNotes).set({ journalEntryId: jid }).where(eq(creditNotes.id, note!.id));
    if (paymentId) await tx.update(payments).set({ journalEntryId: jid }).where(eq(payments.id, paymentId));

    let balanceAfterPaise: number | null = null;
    if (sale.customerId) {
      await reevaluatePromises(tx, ctx.orgId, sale.customerId, today);
      balanceAfterPaise = await customerBalance(tx, ctx.orgId, sale.customerId);
      if (balanceAfterPaise <= 0) await cancelQueuedReminders(tx, ctx.orgId, sale.customerId, 'Balance settled by a credit note');
      await this.ledger.touchCustomer(tx, ctx.orgId, sale.customerId);
    }

    await this.audit.record(tx, {
      orgId: ctx.orgId,
      actorType: 'user',
      actorUserId: ctx.userId,
      action: 'credit_note.created',
      entityType: 'credit_note',
      entityId: note!.id,
      summary: `Issued credit note ${noteNumber} for ${formatINR(total)} against ${sale.invoiceNumber} (${settlement.replace('_', ' ')})`,
      metadata: { saleId: sale.id, totalPaise: total, taxPaise: tax, settlement, reason: input.reason, lines: input.lines },
      ipHash: ctx.ipHash,
    });
    await this.audit.event(tx, ctx.orgId, 'credit_note.created', 'credit_note', note!.id, { saleId: sale.id, totalPaise: total });

    const [creditNote] = await this.loadCreditNotes(tx, ctx, eq(creditNotes.id, note!.id));
    const [saleDto] = await this.loadSales(tx, ctx, eq(sales.id, sale.id));
    return { creditNote: creditNote!, sale: saleDto!, balanceAfterPaise };
  }

  listCreditNotes(ctx: OrgContext, q: { page: number; pageSize: number; from?: string; to?: string }): Promise<Paginated<CreditNoteDto>> {
    return this.db.tx(ctx, async (tx) => {
      const where = and(q.from ? gte(creditNotes.noteDate, q.from) : undefined, q.to ? lte(creditNotes.noteDate, q.to) : undefined);
      const [count] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(creditNotes)
        .where(and(eq(creditNotes.orgId, ctx.orgId), where));
      const items = await this.loadCreditNotes(tx, ctx, where, { limit: q.pageSize, offset: (q.page - 1) * q.pageSize });
      return { items, page: q.page, pageSize: q.pageSize, total: count?.n ?? 0 };
    });
  }

  getCreditNote(ctx: OrgContext, id: string): Promise<CreditNoteDto> {
    return this.db.tx(ctx, async (tx) => {
      const [dto] = await this.loadCreditNotes(tx, ctx, eq(creditNotes.id, id));
      if (!dto) throw notFound('Credit note');
      return dto;
    });
  }

  creditNotePdfData(ctx: OrgContext, id: string) {
    return this.db.tx(ctx, async (tx) => {
      const [note] = await this.loadCreditNotes(tx, ctx, eq(creditNotes.id, id));
      if (!note) throw notFound('Credit note');
      const [sale] = await this.loadSales(tx, ctx, eq(sales.id, note.saleId));
      return { note, sale: sale!, seller: this.sellerOf(await this.org(tx, ctx.orgId)) };
    });
  }

  private async loadCreditNotes(tx: TenantTx, ctx: OrgContext, where: SQL | undefined, opts: { limit?: number; offset?: number } = {}): Promise<CreditNoteDto[]> {
    const rows = await tx
      .select({ n: creditNotes, invoiceNumber: sales.invoiceNumber, customerId: sales.customerId, customerName: customers.name, buyerName: sales.buyerName })
      .from(creditNotes)
      .innerJoin(sales, eq(sales.id, creditNotes.saleId))
      .leftJoin(customers, eq(customers.id, sales.customerId))
      .where(and(eq(creditNotes.orgId, ctx.orgId), where))
      .orderBy(desc(creditNotes.noteDate), desc(creditNotes.sequence))
      .limit(opts.limit ?? 1000)
      .offset(opts.offset ?? 0);
    if (!rows.length) return [];
    const lines = await tx
      .select({ c: creditNoteItems, name: saleItems.name })
      .from(creditNoteItems)
      .innerJoin(saleItems, eq(saleItems.id, creditNoteItems.saleItemId))
      .where(and(eq(creditNoteItems.orgId, ctx.orgId), inArray(creditNoteItems.creditNoteId, rows.map((r) => r.n.id))))
      .orderBy(asc(saleItems.lineNo));
    return rows.map(({ n, invoiceNumber, customerId, customerName, buyerName }) => ({
      id: n.id,
      noteNumber: n.noteNumber,
      noteDate: n.noteDate,
      totalPaise: n.totalPaise,
      settlement: n.settlement,
      saleId: n.saleId,
      invoiceNumber,
      customerId,
      customerName: customerName ?? buyerName,
      reason: n.reason,
      taxablePaise: n.taxablePaise,
      cgstPaise: n.cgstPaise,
      sgstPaise: n.sgstPaise,
      igstPaise: n.igstPaise,
      items: lines
        .filter((l) => l.c.creditNoteId === n.id)
        .map((l) => ({
          saleItemId: l.c.saleItemId,
          name: l.name,
          quantityMilli: l.c.quantityMilli,
          taxablePaise: l.c.taxablePaise,
          taxPaise: l.c.cgstPaise + l.c.sgstPaise + l.c.igstPaise,
          totalPaise: l.c.totalPaise,
        })),
      createdAt: n.createdAt.toISOString(),
    }));
  }

  // ------------------------------------------------------------------ helpers

  private async org(tx: TenantTx, orgId: string): Promise<OrgRow> {
    const [o] = await tx.select().from(organizations).where(eq(organizations.id, orgId));
    if (!o) throw notFound('Organization');
    return o;
  }

  private async nextSequence(tx: TenantTx, orgId: string, series: 'invoice' | 'credit_note', fy: string): Promise<number> {
    const [row] = await tx
      .insert(documentSequences)
      .values({ orgId, series, financialYear: fy, lastValue: 1 })
      .onConflictDoUpdate({
        target: [documentSequences.orgId, documentSequences.series, documentSequences.financialYear],
        set: { lastValue: sql`${documentSequences.lastValue} + 1` },
      })
      .returning({ v: documentSequences.lastValue });
    if (!row) throw new AppError('INTERNAL', 500, 'Failed to allocate a document number');
    return row.v;
  }
}

function escapeLike(s: string): string {
  return s.replace(/[%_\\]/g, (m) => `\\${m}`);
}

/** CSV with formula-injection protection: cells starting with = + - @ are prefixed with a quote. */
export function toCsv(header: string[], rows: (string | number | null)[][]): string {
  const cell = (v: string | number | null) => {
    if (v === null) return '';
    let s = String(v);
    if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [header, ...rows].map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}

export const paiseToRupeesString = (p: number) => {
  const sign = p < 0 ? '-' : '';
  const a = Math.abs(p);
  return `${sign}${Math.floor(a / 100)}.${String(a % 100).padStart(2, '0')}`;
};

