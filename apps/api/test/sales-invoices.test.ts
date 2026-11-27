import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { addDays, financialYear, localDateInZone } from '@flowledger/domain';
import { addStaff, createCustomer, createTestContext, expectDbError, registerOwner, type Client, type TestContext } from './helpers';

let t: TestContext;
let owner: Client;
const today = localDateInZone(new Date(), 'Asia/Kolkata');
const fy = financialYear(today).slice(2); // "26-27"

beforeAll(async () => {
  t = await createTestContext();
  owner = await registerOwner(t.app, 'Sales');
});
afterAll(() => t.close());

const sell = (c: Client, body: object, key: string = randomUUID()) => c.post('sales', body, { 'Idempotency-Key': key });
const creditNote = (c: Client, saleId: string, body: object, key: string = randomUUID()) =>
  c.post(`sales/${saleId}/credit-notes`, body, { 'Idempotency-Key': key });
async function product(c: Client, body: object) {
  const r = await c.post('products', body);
  if (r.status !== 201) throw new Error(`product: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body as { id: string };
}
async function journalOf(orgId: string, sourceType: string, sourceId: string) {
  const r = await t.ownerDb.pool.query(
    `select fa.code, jl.debit_paise::int as debit, jl.credit_paise::int as credit
       from journal_entries je join journal_lines jl on jl.journal_entry_id = je.id join financial_accounts fa on fa.id = jl.account_id
      where je.org_id = $1 and je.source_type = $2 and je.source_id = $3 order by fa.code`,
    [orgId, sourceType, sourceId],
  );
  return r.rows as { code: string; debit: number; credit: number }[];
}

describe('Invoice settings and GST registration', () => {
  it('a business without a GSTIN issues bills of supply and cannot charge GST', async () => {
    const s = await owner.get('sales/settings').expect(200);
    expect(s.body).toMatchObject({ gstin: null, documentType: 'bill_of_supply', invoicePrefix: 'INV', creditNotePrefix: 'CN' });
    const bad = await sell(owner, { paymentMode: 'cash', lines: [{ name: 'Soap', quantityMilli: 1000, unitPricePaise: 5000, gstRateBp: 1800 }] });
    expect(bad.status).toBe(422);
    expect(bad.body.error.code).toBe('GST_NOT_REGISTERED');
    // No number was consumed by the failed attempt.
    const ok = await sell(owner, { paymentMode: 'cash', lines: [{ name: 'Soap', quantityMilli: 1000, unitPricePaise: 5000 }] }).expect(201);
    expect(ok.body.sale).toMatchObject({ invoiceNumber: `INV/${fy}/00001`, documentType: 'bill_of_supply', cgstPaise: 0, totalPaise: 5000 });
  });

  it('validates GSTIN, state code and prefixes, then issues tax invoices', async () => {
    expect((await owner.patch('sales/settings', { gstin: '03ABC' })).status).toBe(400);
    expect((await owner.patch('sales/settings', { gstin: '03AABCU9603R1ZX', stateCode: '07' })).status).toBe(422);
    expect((await owner.patch('sales/settings', { invoicePrefix: 'CN' })).status).toBe(422);
    expect((await owner.patch('sales/settings', { invoicePrefix: 'TOOLONG' })).status).toBe(400);
    const s = await owner.patch('sales/settings', { gstin: '03aabcu9603r1zx' }).expect(200);
    expect(s.body).toMatchObject({ gstin: '03AABCU9603R1ZX', stateCode: '03', documentType: 'tax_invoice' });
  });
});

describe('Products', () => {
  it('prevents duplicate names and SKUs; price changes never alter issued invoices', async () => {
    const atta = await product(owner, { name: 'Aashirvaad Atta 5kg', sku: 'ATTA5', hsnCode: '1101', unit: 'bag', salePricePaise: 29500, gstRateBp: 0, costPricePaise: 26000 });
    expect((await owner.post('products', { name: 'aashirvaad atta 5KG', salePricePaise: 1 })).status).toBe(409);
    expect((await owner.post('products', { name: 'Other', sku: 'ATTA5', salePricePaise: 1 })).status).toBe(409);
    expect((await owner.post('products', { name: 'Bad rate', salePricePaise: 1, gstRateBp: 1000 })).status).toBe(400);

    const sale = await sell(owner, { paymentMode: 'upi', lines: [{ productId: atta.id, quantityMilli: 2000 }] }).expect(201);
    expect(sale.body.sale.items[0]).toMatchObject({ name: 'Aashirvaad Atta 5kg', hsnCode: '1101', unitPricePaise: 29500, totalPaise: 59000 });
    await owner.patch(`products/${atta.id}`, { salePricePaise: 31000 }).expect(200);
    const again = await owner.get(`sales/${sale.body.sale.id}`).expect(200);
    expect(again.body.items[0].unitPricePaise).toBe(29500);
    expect(again.body.totalPaise).toBe(59000);

    await owner.patch(`products/${atta.id}`, { archived: true }).expect(200);
    expect((await sell(owner, { paymentMode: 'cash', lines: [{ productId: atta.id, quantityMilli: 1000 }] })).status).toBe(422);
    const list = await owner.get('products?search=atta').expect(200);
    expect(list.body.total).toBe(0);
    expect((await owner.get('products?search=atta&includeArchived=true')).body.total).toBe(1);
  });
});

describe('Cash sales and GST maths', () => {
  it('MRP-inclusive lines: equal CGST/SGST, exact totals, rupee round-off, and a balanced journal', async () => {
    const shampoo = await product(owner, { name: 'Shampoo 180ml', hsnCode: '3305', salePricePaise: 11800, gstRateBp: 1800, costPricePaise: 8000 });
    const r = await sell(owner, {
      paymentMode: 'cash',
      buyerName: 'Walk-in',
      lines: [
        { productId: shampoo.id, quantityMilli: 2000 }, // ₹236 incl. 18%: taxable 200, CGST 18, SGST 18
        { name: 'Loose dal', unit: 'kg', quantityMilli: 1500, unitPricePaise: 9999, gstRateBp: 0 }, // 1.5 × 99.99 = 149.985 → 149.99
      ],
    }).expect(201);
    const s = r.body.sale;
    expect(s).toMatchObject({ documentType: 'tax_invoice', supplyType: 'intra_state', paymentStatus: 'paid', outstandingPaise: 0 });
    expect(s.items[0]).toMatchObject({ taxablePaise: 20000, cgstPaise: 1800, sgstPaise: 1800, totalPaise: 23600 });
    expect(s.items[1]).toMatchObject({ taxablePaise: 14999, cgstPaise: 0, totalPaise: 14999 });
    // 385.99 → rounded to ₹386 with +1 paisa round-off.
    expect(s).toMatchObject({ taxablePaise: 34999, cgstPaise: 1800, sgstPaise: 1800, igstPaise: 0, roundOffPaise: 1, totalPaise: 38600 });
    expect(await journalOf(owner.orgId, 'sale', s.id)).toEqual([
      { code: '1000', debit: 38600, credit: 0 },
      { code: '2100', debit: 0, credit: 3600 },
      { code: '4000', debit: 0, credit: 35000 },
    ]);
  });

  it('inter-state B2B sale uses IGST; UPI goes to the bank account', async () => {
    const r = await sell(owner, {
      paymentMode: 'upi',
      buyerName: 'Delhi Traders',
      buyerGstin: '07AAACR5055K1Z7',
      lines: [{ name: 'Steel utensils', hsnCode: '7323', quantityMilli: 10_000, unitPricePaise: 10000, priceIncludesTax: false, gstRateBp: 1200 }],
    }).expect(201);
    expect(r.body.sale).toMatchObject({ supplyType: 'inter_state', taxablePaise: 100000, igstPaise: 12000, cgstPaise: 0, totalPaise: 112000 });
    expect(await journalOf(owner.orgId, 'sale', r.body.sale.id)).toEqual([
      { code: '1010', debit: 112000, credit: 0 },
      { code: '2100', debit: 0, credit: 12000 },
      { code: '4000', debit: 0, credit: 100000 },
    ]);
  });

  it('invoice numbers are gap-free and unique under concurrency; idempotent replays do not consume numbers', async () => {
    const key = randomUUID();
    const body = { paymentMode: 'cash', lines: [{ name: 'Matchbox', quantityMilli: 1000, unitPricePaise: 200 }] };
    const first = await sell(owner, body, key).expect(201);
    const replay = await sell(owner, body, key).expect(200);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(replay.body.sale.invoiceNumber).toBe(first.body.sale.invoiceNumber);
    expect((await sell(owner, { ...body, notes: 'different' }, key)).status).toBe(409);

    const results = await Promise.all(Array.from({ length: 6 }, () => sell(owner, body)));
    expect(results.map((r) => r.status)).toEqual(Array(6).fill(201));
    const all = await owner.get('sales?pageSize=100').expect(200);
    const seqs = all.body.items.map((s: { invoiceNumber: string }) => Number(s.invoiceNumber.split('/')[2])).sort((a: number, b: number) => a - b);
    expect(seqs).toEqual(Array.from({ length: seqs.length }, (_, i) => i + 1));
  });

  it('refuses future dates, empty totals and missing prices', async () => {
    expect((await sell(owner, { paymentMode: 'cash', saleDate: addDays(today, 1), lines: [{ name: 'X', quantityMilli: 1000, unitPricePaise: 100 }] })).status).toBe(422);
    expect((await sell(owner, { paymentMode: 'cash', lines: [{ name: 'Free', quantityMilli: 1000, unitPricePaise: 0 }] })).status).toBe(422);
    expect((await sell(owner, { paymentMode: 'cash', lines: [{ name: 'No price', quantityMilli: 1000 }] })).status).toBe(422);
    expect((await sell(owner, { paymentMode: 'cash', lines: [] })).status).toBe(400);
    expect((await sell(owner, { paymentMode: 'credit', lines: [{ name: 'X', quantityMilli: 1000, unitPricePaise: 100 }] })).status).toBe(400);
  });
});

describe('Credit sales are udhaar', () => {
  it('creates the udhaar entry (ack, balance, GST-split journal) and tracks payment status on the invoice', async () => {
    const c = await createCustomer(owner, { name: 'Invoice Customer' });
    await owner.put(`customers/${c}/credit-limits`, { creditLimitPaise: null, maxOverdueDays: null, maxOpenEntries: null, paymentTermsDays: 15 }).expect(200);
    const r = await sell(owner, {
      customerId: c,
      paymentMode: 'credit',
      lines: [{ name: 'Cooking oil 1L', hsnCode: '1512', quantityMilli: 4000, unitPricePaise: 15750, gstRateBp: 500 }],
    }).expect(201);
    const s = r.body.sale;
    expect(s).toMatchObject({ paymentMode: 'credit', totalPaise: 63000, paymentStatus: 'unpaid', outstandingPaise: 63000, dueDate: addDays(today, 15) });
    expect(r.body.balanceAfterPaise).toBe(63000);
    const entry = await owner.get(`udhaar/${s.creditTransactionId}`).expect(200);
    expect(entry.body).toMatchObject({ amountPaise: 63000, invoiceNumber: s.invoiceNumber, ackStatus: 'pending', customerId: c });
    expect(await journalOf(owner.orgId, 'credit_transaction', s.creditTransactionId)).toEqual([
      { code: '1100', debit: 63000, credit: 0 },
      { code: '2100', debit: 0, credit: 3000 },
      { code: '4000', debit: 0, credit: 60000 },
    ]);

    await owner.pay({ customerId: c, amountPaise: 20000, method: 'cash' }).expect(201);
    expect((await owner.get(`sales/${s.id}`)).body).toMatchObject({ paymentStatus: 'partially_paid', outstandingPaise: 43000 });
    expect((await owner.get('sales?paymentStatus=partially_paid')).body.items.map((x: { id: string }) => x.id)).toContain(s.id);
    await owner.pay({ customerId: c, amountPaise: 43000, method: 'upi' }).expect(201);
    expect((await owner.get(`sales/${s.id}`)).body).toMatchObject({ paymentStatus: 'paid', outstandingPaise: 0 });
  });

  it('credit limits apply to credit sales; credit-off customers cannot buy on credit', async () => {
    const c = await createCustomer(owner, { name: 'Limited Buyer' });
    await owner.put(`customers/${c}/credit-limits`, { creditLimitPaise: 50000, maxOverdueDays: null, maxOpenEntries: null }).expect(200);
    await owner.patch('', { creditPolicyMode: 'block' }).expect(200);
    const blocked = await sell(owner, { customerId: c, paymentMode: 'credit', lines: [{ name: 'TV', quantityMilli: 1000, unitPricePaise: 60000 }] });
    expect(blocked.status).toBe(422);
    expect(blocked.body.error.code).toBe('CREDIT_LIMIT_BLOCKED');
    // The blocked sale rolled back completely: no invoice, no number consumed.
    expect((await owner.get(`sales?customerId=${c}`)).body.total).toBe(0);
    await owner.patch('', { creditPolicyMode: 'warn' }).expect(200);
  });

  it('an overdue credit invoice is reported as overdue', async () => {
    const c = await createCustomer(owner, { name: 'Late Payer' });
    const saleDate = addDays(today, -30);
    const r = await sell(owner, { customerId: c, paymentMode: 'credit', saleDate, dueDate: addDays(today, -10), lines: [{ name: 'Rice 25kg', quantityMilli: 1000, unitPricePaise: 150000 }] }).expect(201);
    expect(r.body.sale.paymentStatus).toBe('overdue');
    expect((await owner.get('sales?paymentStatus=overdue')).body.items.map((x: { id: string }) => x.id)).toContain(r.body.sale.id);
  });

  it('the udhaar entry behind an invoice cannot be corrected around the invoice', async () => {
    const c = await createCustomer(owner, { name: 'Correction Attempt' });
    const r = await sell(owner, { customerId: c, paymentMode: 'credit', lines: [{ name: 'Sugar', quantityMilli: 1000, unitPricePaise: 4500 }] }).expect(201);
    const res = await owner.post(`udhaar/${r.body.sale.creditTransactionId}/correct`, { reason: 'wrong amount', replacement: { amountPaise: 4000, description: 'Sugar' } });
    expect(res.status).toBe(409);
    expect(res.body.error.message).toMatch(/credit note/);
  });
});

describe('Credit notes (returns)', () => {
  it('partial then full return: exact GST reversal, round-off returned, balance and statement correct', async () => {
    const c = await createCustomer(owner, { name: 'Return Customer' });
    const r = await sell(owner, {
      customerId: c,
      paymentMode: 'credit',
      lines: [
        { name: 'Biscuits', hsnCode: '1905', quantityMilli: 3000, unitPricePaise: 3333, gstRateBp: 1800 }, // 99.99 incl.
        { name: 'Tea 250g', hsnCode: '0902', quantityMilli: 1000, unitPricePaise: 14000, gstRateBp: 500 },
      ],
    }).expect(201);
    const s = r.body.sale;
    expect(s.roundOffPaise).toBe(1); // 239.99 → 240
    expect(s.totalPaise).toBe(24000);
    const [biscuits, tea] = s.items;

    const n1 = await creditNote(owner, s.id, { reason: 'One packet damaged', lines: [{ saleItemId: biscuits.id, quantityMilli: 1000 }] }).expect(201);
    // One of three packets: one third of the line's taxable value and tax, each rounded (₹33.32 here).
    const first = n1.body.creditNote.totalPaise as number;
    expect(n1.body.creditNote).toMatchObject({ noteNumber: `CN/${fy}/00001`, settlement: 'adjust_balance', totalPaise: 3332 });
    expect(n1.body.creditNote.cgstPaise).toBe(n1.body.creditNote.sgstPaise);
    expect(n1.body.balanceAfterPaise).toBe(24000 - first);
    expect(n1.body.sale).toMatchObject({ returnedPaise: first, outstandingPaise: 24000 - first, paymentStatus: 'unpaid' });

    // Cannot return more than was sold (2 biscuits remain).
    expect((await creditNote(owner, s.id, { reason: 'too many', lines: [{ saleItemId: biscuits.id, quantityMilli: 3000 }] })).status).toBe(422);

    const n2 = await creditNote(owner, s.id, {
      reason: 'Order cancelled',
      lines: [
        { saleItemId: biscuits.id, quantityMilli: 2000 },
        { saleItemId: tea.id, quantityMilli: 1000 },
      ],
    }).expect(201);
    // The completing note includes the invoice round-off, so the invoice ends at exactly zero.
    expect(n2.body.creditNote.totalPaise).toBe(24000 - first);
    expect(n2.body.sale).toMatchObject({ returnedPaise: 24000, outstandingPaise: 0, paymentStatus: 'returned' });
    expect(n2.body.balanceAfterPaise).toBe(0);
    expect((await creditNote(owner, s.id, { reason: 'again', lines: [{ saleItemId: tea.id, quantityMilli: 1 }] })).status).toBe(422);

    // GST on the invoice is fully reversed by the two notes.
    const tax = (x: { cgstPaise: number; sgstPaise: number; igstPaise: number }) => x.cgstPaise + x.sgstPaise + x.igstPaise;
    expect(tax(n1.body.creditNote) + tax(n2.body.creditNote)).toBe(tax(s));
    expect(await journalOf(owner.orgId, 'credit_note', n1.body.creditNote.id)).toEqual([
      { code: '1100', debit: 0, credit: first },
      { code: '2100', debit: tax(n1.body.creditNote), credit: 0 },
      { code: '4000', debit: first - tax(n1.body.creditNote), credit: 0 },
    ]);

    // Statement: credit notes are adjustments, never payments. Payments list and collections ignore them.
    const st = await owner.get(`customers/${c}/statement`).expect(200);
    expect(st.body.totals).toMatchObject({ totalUdhaarPaise: 24000, totalPaymentsPaise: 0, totalReversalsPaise: 24000, closingBalancePaise: 0 });
    expect(st.body.rows.some((row: { description: string }) => /Credit note CN\//.test(row.description))).toBe(true);
    expect((await owner.get(`payments?customerId=${c}`)).body.total).toBe(0);
  });

  it('a return after full payment leaves an advance; credit notes are idempotent', async () => {
    const c = await createCustomer(owner, { name: 'Advance After Return' });
    const r = await sell(owner, { customerId: c, paymentMode: 'credit', lines: [{ name: 'Mixer', quantityMilli: 1000, unitPricePaise: 250000 }] }).expect(201);
    await owner.pay({ customerId: c, amountPaise: 250000, method: 'upi' }).expect(201);
    const key = randomUUID();
    const body = { reason: 'Defective', lines: [{ saleItemId: r.body.sale.items[0].id, quantityMilli: 1000 }] };
    const n = await creditNote(owner, r.body.sale.id, body, key).expect(201);
    expect(n.body.balanceAfterPaise).toBe(-250000); // the shop now owes the customer (advance)
    const replay = await creditNote(owner, r.body.sale.id, body, key).expect(200);
    expect(replay.body.creditNote.id).toBe(n.body.creditNote.id);
    expect((await owner.get(`sales/${r.body.sale.id}`)).body.creditNotes).toHaveLength(1);
    // The advance settles the next credit sale automatically.
    const next = await sell(owner, { customerId: c, paymentMode: 'credit', lines: [{ name: 'Kettle', quantityMilli: 1000, unitPricePaise: 120000 }] }).expect(201);
    expect(next.body.sale).toMatchObject({ outstandingPaise: 0, paymentStatus: 'paid' });
  });

  it('cash sales are refunded in cash; a walk-in sale cannot be adjusted against a balance', async () => {
    const r = await sell(owner, { paymentMode: 'cash', lines: [{ name: 'Bulb', quantityMilli: 2000, unitPricePaise: 11800, gstRateBp: 1800 }] }).expect(201);
    expect((await creditNote(owner, r.body.sale.id, { reason: 'xyz', settlement: 'adjust_balance', lines: [{ saleItemId: r.body.sale.items[0].id, quantityMilli: 1000 }] })).status).toBe(422);
    const n = await creditNote(owner, r.body.sale.id, { reason: 'Fused', lines: [{ saleItemId: r.body.sale.items[0].id, quantityMilli: 1000 }] }).expect(201);
    expect(n.body.creditNote).toMatchObject({ settlement: 'cash', totalPaise: 11800 });
    expect(await journalOf(owner.orgId, 'credit_note', n.body.creditNote.id)).toEqual([
      { code: '1000', debit: 0, credit: 11800 },
      { code: '2100', debit: 1800, credit: 0 },
      { code: '4000', debit: 10000, credit: 0 },
    ]);
    const list = await owner.get('credit-notes').expect(200);
    expect(list.body.items.map((x: { id: string }) => x.id)).toContain(n.body.creditNote.id);
  });
});

describe('Documents, roles, immutability and isolation', () => {
  it('invoice and credit-note PDFs render; CSV export neutralises spreadsheet formulas', async () => {
    const r = await sell(owner, { paymentMode: 'cash', buyerName: '=HYPERLINK("http://evil")', lines: [{ name: 'चावल 1kg', quantityMilli: 1000, unitPricePaise: 6000 }] }).expect(201);
    const pdf = await owner.get(`sales/${r.body.sale.id}/pdf`).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');

    const n = await creditNote(owner, r.body.sale.id, { reason: 'Returned', lines: [{ saleItemId: r.body.sale.items[0].id, quantityMilli: 1000 }] }).expect(201);
    expect((await owner.get(`credit-notes/${n.body.creditNote.id}/pdf`)).status).toBe(200);

    const csv = await owner.get(`sales/export?from=${today}&to=${today}`).expect(200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.text).toContain(`"'=HYPERLINK(""http://evil"")"`);
    expect(csv.text).not.toMatch(/(^|,)=HYPERLINK/m);
  });

  it('cashiers sell but cannot issue returns; viewers cannot sell; only settings managers change invoice settings', async () => {
    const cashier = await addStaff(t.app, owner, 'cashier');
    const viewer = await addStaff(t.app, owner, 'viewer');
    const r = await sell(cashier, { paymentMode: 'cash', lines: [{ name: 'Pen', quantityMilli: 1000, unitPricePaise: 1000 }] }).expect(201);
    expect((await creditNote(cashier, r.body.sale.id, { reason: 'xyz', lines: [{ saleItemId: r.body.sale.items[0].id, quantityMilli: 1000 }] })).status).toBe(403);
    expect((await sell(viewer, { paymentMode: 'cash', lines: [{ name: 'Pen', quantityMilli: 1000, unitPricePaise: 1000 }] })).status).toBe(403);
    expect((await viewer.get('sales')).status).toBe(200);
    expect((await cashier.post('products', { name: 'Cashier product', salePricePaise: 1 })).status).toBe(403);
    expect((await cashier.patch('sales/settings', { invoicePrefix: 'B' })).status).toBe(403);
  });

  it('the database refuses to edit or delete issued invoices and credit notes', async () => {
    const r = await sell(owner, { paymentMode: 'cash', lines: [{ name: 'Candle', quantityMilli: 1000, unitPricePaise: 1500 }] }).expect(201);
    const id = r.body.sale.id;
    await expectDbError(t.appDb.tenant({ orgId: owner.orgId }, (tx) => tx.execute(sql`update sales set total_paise = 1 where id = ${id}`)), /immutable/);
    await expectDbError(t.appDb.tenant({ orgId: owner.orgId }, (tx) => tx.execute(sql`delete from sales where id = ${id}`)), /.+/);
    await expectDbError(t.appDb.tenant({ orgId: owner.orgId }, (tx) => tx.execute(sql`update sale_items set total_paise = 1 where sale_id = ${id}`)), /.+/);
  });

  it('another business cannot see or act on invoices, products or credit notes', async () => {
    const other = await registerOwner(t.app, 'Rival');
    const r = await sell(owner, { paymentMode: 'cash', lines: [{ name: 'Secret', quantityMilli: 1000, unitPricePaise: 1000 }] }).expect(201);
    const p = await product(owner, { name: 'Private product', salePricePaise: 100 });
    expect((await other.get(`sales/${r.body.sale.id}`)).status).toBe(404);
    expect((await other.get(`sales/${r.body.sale.id}/pdf`)).status).toBe(404);
    expect((await creditNote(other, r.body.sale.id, { reason: 'xyz', lines: [{ saleItemId: r.body.sale.items[0].id, quantityMilli: 1000 }] })).status).toBe(404);
    expect((await other.patch(`products/${p.id}`, { salePricePaise: 1 })).status).toBe(404);
    expect((await sell(other, { paymentMode: 'cash', lines: [{ productId: p.id, quantityMilli: 1000 }] })).status).toBe(422);
    expect((await other.get('sales')).body.total).toBe(0);
  });

  it('every ledger invariant (including GST output and invoices) holds across the test database', async () => {
    const script = fs.readFileSync(path.resolve(__dirname, '../../../scripts/ledger-integrity.sql'), 'utf8');
    const res = await t.ownerDb.pool.query(script);
    expect(res.rows).toEqual([]);
  });
});
