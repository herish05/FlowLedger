import { Injectable } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import { customerBalance, type TenantTx } from '@flowledger/database';
import { AuditService } from '../../common/audit';
import { DbService } from '../../common/db';
import { AppError, invalidState, notFound } from '../../common/errors';
import type { OrgContext } from '../../common/request-context';
import { toCsv } from '../sales/sales.service';

/** Every dataset a business can export. Amounts are exported in rupees (2 decimals) for spreadsheets. */
const rs = (col: string) => `to_char(${col} / 100.0, 'FM999999999990.00')`;
const DATASETS: Record<string, { label: string; query: (org: string) => SQL }> = {
  customers: {
    label: 'Customers',
    query: (o) => sql`select id, name, phone, email, customer_type, address, preferred_language, contact_consent, credit_limit_paise / 100.0 as credit_limit_rupees,
      payment_terms_days, created_at, archived_at from customers where org_id = ${o} order by created_at`,
  },
  udhaar: {
    label: 'Udhaar entries (credit given, corrections)',
    query: (o) => sql.raw(`select ct.reference, c.name as customer, ct.kind, ${rs('ct.amount_paise')} as amount_rupees, ct.transaction_date, ct.due_date, ct.description,
      ct.invoice_number, ct.status, ct.ack_status, ct.ack_method, ct.created_at from credit_transactions ct join customers c on c.id = ct.customer_id
      where ct.org_id = '${o}' order by ct.transaction_date, ct.created_at`),
  },
  payments: {
    label: 'Payments received (with credit-note settlements and discounts)',
    query: (o) => sql.raw(`select p.reference, c.name as customer, ${rs('p.amount_paise')} as amount_rupees, ${rs('p.unapplied_paise')} as advance_rupees, p.method,
      p.payment_date, p.external_reference, p.verification_status, p.reversed_at, p.reversal_reason, p.created_at from payments p join customers c on c.id = p.customer_id
      where p.org_id = '${o}' order by p.payment_date, p.created_at`),
  },
  invoices: {
    label: 'Invoices (sales)',
    query: (o) => sql.raw(`select s.invoice_number, s.document_type, s.sale_date, s.due_date, coalesce(c.name, s.buyer_name) as buyer, s.buyer_gstin, s.supply_type, s.payment_mode,
      ${rs('s.taxable_paise')} as taxable, ${rs('s.cgst_paise')} as cgst, ${rs('s.sgst_paise')} as sgst, ${rs('s.igst_paise')} as igst,
      ${rs('s.round_off_paise')} as round_off, ${rs('s.total_paise')} as total from sales s left join customers c on c.id = s.customer_id
      where s.org_id = '${o}' order by s.sale_date, s.sequence`),
  },
  invoice_lines: {
    label: 'Invoice lines',
    query: (o) => sql.raw(`select s.invoice_number, i.line_no, i.name, i.hsn_code, i.quantity_milli / 1000.0 as quantity, i.unit, ${rs('i.unit_price_paise')} as unit_price,
      i.price_includes_tax, ${rs('i.discount_paise')} as discount, i.gst_rate_bp / 100.0 as gst_rate_pct, ${rs('i.taxable_paise')} as taxable,
      ${rs('i.total_paise')} as total from sale_items i join sales s on s.id = i.sale_id where i.org_id = '${o}' order by s.sale_date, s.sequence, i.line_no`),
  },
  credit_notes: {
    label: 'Credit notes (returns)',
    query: (o) => sql.raw(`select n.note_number, s.invoice_number, n.note_date, n.reason, n.settlement, ${rs('n.taxable_paise')} as taxable,
      ${rs('n.cgst_paise + n.sgst_paise + n.igst_paise')} as gst, ${rs('n.total_paise')} as total from credit_notes n join sales s on s.id = n.sale_id
      where n.org_id = '${o}' order by n.note_date`),
  },
  suppliers: {
    label: 'Suppliers',
    query: (o) => sql`select id, name, phone, gstin, payment_terms_days, created_at, archived_at from suppliers where org_id = ${o} order by created_at`,
  },
  bills: {
    label: 'Supplier bills',
    query: (o) => sql.raw(`select p.reference, s.name as supplier, p.kind, p.bill_number, p.bill_date, p.due_date, ${rs('p.amount_paise')} as amount_rupees, p.description, p.status
      from purchases p join suppliers s on s.id = p.supplier_id where p.org_id = '${o}' order by p.bill_date`),
  },
  supplier_payments: {
    label: 'Payments to suppliers',
    query: (o) => sql.raw(`select p.reference, s.name as supplier, ${rs('p.amount_paise')} as amount_rupees, p.method, p.payment_date, p.external_reference, p.reversed_at, p.reversal_reason
      from supplier_payments p join suppliers s on s.id = p.supplier_id where p.org_id = '${o}' order by p.payment_date`),
  },
  expenses: {
    label: 'Expenses',
    query: (o) => sql.raw(`select reference, kind, category, ${rs('amount_paise')} as amount_rupees, method, expense_date, description, payee, status
      from expenses where org_id = '${o}' order by expense_date`),
  },
  journal: {
    label: 'Double-entry journal',
    query: (o) => sql.raw(`select je.entry_date, je.description, je.source_type, a.code as account_code, a.name as account,
      ${rs('jl.debit_paise')} as debit, ${rs('jl.credit_paise')} as credit from journal_lines jl
      join journal_entries je on je.id = jl.journal_entry_id join financial_accounts a on a.id = jl.account_id
      where jl.org_id = '${o}' order by je.entry_date, je.created_at`),
  },
  audit: {
    label: 'Audit log',
    query: (o) => sql`select created_at, actor_type, action, entity_type, entity_id, summary from audit_logs where org_id = ${o} order by created_at`,
  },
};
export const DATASET_KEYS = Object.keys(DATASETS);

const UUID = /^[0-9a-f-]{36}$/i;

@Injectable()
export class DataService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  manifest(ctx: OrgContext) {
    return this.db.tx(ctx, async (tx) => {
      const out: { key: string; label: string; rows: number }[] = [];
      for (const [key, d] of Object.entries(DATASETS)) {
        const r = await tx.execute<{ n: string }>(sql`select count(*) as n from (${d.query(ctx.orgId)}) x`);
        out.push({ key, label: d.label, rows: Number(r.rows[0]?.n ?? 0) });
      }
      return { datasets: out, format: 'CSV (UTF-8). Amounts in rupees with 2 decimals.' };
    });
  }

  async exportCsv(ctx: OrgContext, key: string): Promise<{ filename: string; csv: string }> {
    const d = DATASETS[key];
    if (!d || !UUID.test(ctx.orgId)) throw notFound('Dataset');
    // A whole-business export only for a confirmed email owner (so a mistyped address can never receive it).
    const [me] = (await this.db.db.execute<{ v: boolean }>(sql`select email_verified_at is not null as v from users where id = ${ctx.userId}`)).rows;
    if (!me?.v) throw new AppError('EMAIL_NOT_VERIFIED', 403, 'Confirm your email address before exporting business data');
    return this.db.tx(ctx, async (tx) => {
      const r = await tx.execute<Record<string, unknown>>(d.query(ctx.orgId));
      const cols = r.fields?.map((f) => f.name) ?? Object.keys(r.rows[0] ?? {});
      const csv = toCsv(
        cols,
        r.rows.map((row) => cols.map((c) => {
          const v = row[c];
          return v === null || v === undefined ? null : v instanceof Date ? v.toISOString() : typeof v === 'object' ? JSON.stringify(v) : (v as string | number);
        })),
      );
      await this.audit.record(tx, {
        orgId: ctx.orgId,
        actorType: 'user',
        actorUserId: ctx.userId,
        action: 'data.exported',
        entityType: 'organization',
        entityId: ctx.orgId,
        summary: `Exported ${d.label} (${r.rows.length} rows)`,
        metadata: { dataset: key, rows: r.rows.length },
        ipHash: ctx.ipHash,
      });
      return { filename: `flowledger-${key}-${new Date().toISOString().slice(0, 10)}.csv`, csv };
    });
  }

  /**
   * Erase a customer's personal data on request. Refused while money is owed either way or a dispute is
   * open (the shop still needs to identify the person). Financial records stay, anonymised.
   */
  async eraseCustomer(ctx: OrgContext, customerId: string, input: { reason: string; confirmName: string }) {
    return this.db.tx(ctx, async (tx: TenantTx) => {
      const [c] = (await tx.execute<{ id: string; name: string }>(sql`select id, name from customers where org_id = ${ctx.orgId} and id = ${customerId} for update`)).rows;
      if (!c) throw notFound('Customer');
      if (c.name.startsWith('Erased customer')) throw invalidState('This customer has already been erased');
      if (input.confirmName.trim().toLowerCase() !== c.name.trim().toLowerCase()) {
        throw new AppError('VALIDATION_FAILED', 422, 'Type the customer’s name exactly to confirm');
      }
      const balance = await customerBalance(tx, ctx.orgId, customerId);
      if (balance !== 0) {
        throw invalidState(balance > 0 ? 'This customer still owes money. Settle or write off the balance before erasing their details.' : 'You still hold an advance for this customer. Refund it before erasing their details.');
      }
      const [open] = (await tx.execute<{ n: string }>(sql`select count(*) as n from customer_disputes where org_id = ${ctx.orgId} and customer_id = ${customerId} and status in ('open', 'under_review')`)).rows;
      if (Number(open?.n) > 0) throw invalidState('Resolve the open dispute before erasing this customer’s details');
      const label = `Erased customer ${customerId.slice(0, 8)}`;
      const [res] = (await tx.execute<{ r: Record<string, number> }>(sql`select erase_customer_pii(${ctx.orgId}, ${customerId}, ${label}) as r`)).rows;
      await this.audit.record(tx, {
        orgId: ctx.orgId,
        actorType: 'user',
        actorUserId: ctx.userId,
        action: 'customer.erased',
        entityType: 'customer',
        entityId: customerId,
        // No personal data in the audit record itself.
        summary: `Erased a customer's personal details on request (${label})`,
        metadata: { reason: input.reason, redacted: res?.r },
        ipHash: ctx.ipHash,
      });
      return {
        ok: true,
        label,
        erased: ['name', 'phone', 'email', 'address', 'notes', 'reminder messages', 'voice transcripts', 'customer messages', 'name in audit summaries'],
        kept: ['amounts, dates and references of entries and payments (accounting records)', 'that an erasure happened, by whom and why'],
        redacted: res?.r ?? {},
      };
    });
  }
}
