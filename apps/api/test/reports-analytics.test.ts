import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDays, localDateInZone } from '@flowledger/domain';
import { addStaff, createCustomer, createTestContext, giveUdhaar, registerOwner, type Client, type TestContext } from './helpers';

let t: TestContext;
let owner: Client;
const today = localDateInZone(new Date(), 'Asia/Kolkata');
const monthStart = `${today.slice(0, 7)}-01`;
const sell = (body: object) => owner.post('sales', body, { 'Idempotency-Key': randomUUID() });

let shampoo: string;
let creditSale: { id: string; items: { id: string }[]; totalPaise: number };
let buyer: string;

beforeAll(async () => {
  t = await createTestContext();
  owner = await registerOwner(t.app, 'Reports');
  await owner.patch('sales/settings', { gstin: '03AABCU9603R1ZX' }).expect(200);
  shampoo = (await owner.post('products', { name: 'Shampoo', salePricePaise: 11800, gstRateBp: 1800, costPricePaise: 7000 }).expect(201)).body.id;
  const rice = (await owner.post('products', { name: 'Rice 5kg', salePricePaise: 40000, gstRateBp: 0, costPricePaise: 35000 }).expect(201)).body.id;
  buyer = await createCustomer(owner, { name: 'Big Buyer' });

  // Cash: 2 × ₹118 incl. 18% → ₹236 (taxable 200, GST 36). B2B UPI: rice ₹400.
  await sell({ paymentMode: 'cash', lines: [{ productId: shampoo, quantityMilli: 2000 }] }).expect(201);
  await sell({ paymentMode: 'upi', buyerName: 'Hotel', buyerGstin: '03AAACR5055K1Z7', lines: [{ productId: rice, quantityMilli: 1000 }] }).expect(201);
  // Credit: 3 × rice → ₹1,200, then return one bag.
  creditSale = (await sell({ customerId: buyer, paymentMode: 'credit', lines: [{ productId: rice, quantityMilli: 3000 }] }).expect(201)).body.sale;
  await owner
    .post(`sales/${creditSale.id}/credit-notes`, { reason: 'One bag torn', lines: [{ saleItemId: creditSale.items[0]!.id, quantityMilli: 1000 }] }, { 'Idempotency-Key': randomUUID() })
    .expect(201);
  await owner.pay({ customerId: buyer, amountPaise: 30000, method: 'upi' }).expect(201);
});
afterAll(() => t.close());

describe('Sales report', () => {
  it('every grouping adds up to the same totals; returns reduce net sales', async () => {
    const totals = [];
    for (const groupBy of ['day', 'month', 'product', 'customer', 'payment_mode']) {
      const r = await owner.get(`reports/sales?groupBy=${groupBy}`).expect(200);
      totals.push(r.body.totals.netPaise);
      expect(r.body.totals.returnsPaise).toBe(40000);
    }
    // 236 + 400 + 1200 − 400 returned = ₹1,436.
    expect(new Set(totals)).toEqual(new Set([143600]));
    const byMode = await owner.get('reports/sales?groupBy=payment_mode').expect(200);
    expect(Object.fromEntries(byMode.body.rows.map((r: { key: string; netPaise: number }) => [r.key, r.netPaise]))).toEqual({
      cash: 23600,
      upi: 40000,
      credit: 80000,
    });
    const byProduct = await owner.get('reports/sales?groupBy=product').expect(200);
    expect(byProduct.body.rows[0]).toMatchObject({ label: 'Rice 5kg', grossPaise: 160000, returnsPaise: 40000, netPaise: 120000, invoices: 2 });
    expect(byProduct.body.rows[1]).toMatchObject({ label: 'Shampoo', netPaise: 23600, taxPaise: 3600 });
  });

  it('exports CSV and validates the period', async () => {
    const csv = await owner.get('reports/sales?groupBy=customer&format=csv').expect(200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.text.split('\r\n')[0]).toBe('Customer,Invoices,Gross,Returns,Net,GST,Cash/UPI/card,Credit');
    expect(csv.text).toContain('Big Buyer,1,1200.00,400.00,800.00,0.00,0.00,1200.00');
    expect((await owner.get(`reports/sales?from=${today}&to=${addDays(today, -1)}`)).status).toBe(422);
    expect((await owner.get(`reports/sales?from=${addDays(today, -500)}&to=${today}`)).status).toBe(422);
  });
});

describe('GST summary', () => {
  it('reports tax by rate, net of credit notes, with B2B/B2C counts', async () => {
    const r = await owner.get('reports/gst').expect(200);
    expect(r.body.net).toEqual([
      { gstRateBp: 0, taxablePaise: 120000, cgstPaise: 0, sgstPaise: 0, igstPaise: 0 },
      { gstRateBp: 1800, taxablePaise: 20000, cgstPaise: 1800, sgstPaise: 1800, igstPaise: 0 },
    ]);
    expect(r.body.creditNotes).toEqual([{ gstRateBp: 0, taxablePaise: 40000, cgstPaise: 0, sgstPaise: 0, igstPaise: 0 }]);
    expect(r.body.totals).toEqual({ taxablePaise: 140000, taxPaise: 3600 });
    expect(r.body).toMatchObject({ b2bInvoices: 1, b2cInvoices: 2 });
    const csv = await owner.get('reports/gst?format=csv').expect(200);
    expect(csv.text).toContain('Net,18%,200.00,18.00,18.00,0.00');
  });
});

describe('Receivables aging and collection priority', () => {
  it('buckets open amounts by days past due and ranks who to collect from first, with reasons', async () => {
    const late = await createCustomer(owner, { name: 'Very Late' });
    await giveUdhaar(owner, late, 1_200_000, { transactionDate: addDays(today, -100), dueDate: addDays(today, -75) });
    await giveUdhaar(owner, late, 50_000, { transactionDate: addDays(today, -20), dueDate: addDays(today, -10) });
    const disputed = await createCustomer(owner, { name: 'Disputing' });
    const d = await giveUdhaar(owner, disputed, 1_200_000, { transactionDate: addDays(today, -100), dueDate: addDays(today, -75) });
    await owner.post('disputes', { creditTransactionId: d.entry.id, reason: 'incorrect_amount', message: 'I only took half' }).expect(201);

    const r = await owner.get('reports/receivables-aging').expect(200);
    const row = (name: string) => r.body.customers.find((c: { customerName: string }) => c.customerName === name);
    expect(row('Very Late')).toMatchObject({ d61to90Paise: 1_200_000, d1to30Paise: 50_000, totalPaise: 1_250_000, oldestDueDate: addDays(today, -75) });
    expect(row('Very Late').priorityReasons).toEqual(['Overdue for 75 days', 'Overdue amount is ₹10,000 or more', 'No payment received yet']);
    // Same money and age, but an open dispute: lower priority, with the reason shown.
    expect(row('Disputing').priorityScore).toBeLessThan(row('Very Late').priorityScore);
    expect(row('Disputing').priorityReasons.at(-1)).toMatch(/dispute/);
    expect(r.body.customers[0].customerName).toBe('Very Late');
    // Big Buyer owes ₹500 (₹800 after the return − ₹300 paid), not yet due.
    expect(row('Big Buyer')).toMatchObject({ currentPaise: 50000, totalPaise: 50000 });
    expect(r.body.totals.totalPaise).toBe(1_250_000 + 1_200_000 + 50000);
    expect(r.body.totals.customersWithBalance).toBe(3);
  });
});

describe('Collections', () => {
  it('counts money received only, never credit notes', async () => {
    const r = await owner.get('reports/collections').expect(200);
    expect(r.body.totalPaise).toBe(30000);
    expect(r.body.byMethod).toEqual([{ method: 'upi', amountPaise: 30000, count: 1 }]);
    expect(r.body.recent.map((p: { reference: string }) => p.reference).some((ref: string) => ref.startsWith('CN/'))).toBe(false);
  });
});

describe('Business analytics', () => {
  it('reports sales, receivables, concentration and an honest gross profit', async () => {
    const r = await owner.get('analytics').expect(200);
    expect(r.body).toMatchObject({ from: monthStart, to: today });
    expect(r.body.sales).toMatchObject({ netPaise: 143600, invoices: 3, cashPaise: 63600, creditPaise: 120000 });
    // Every sold item has a cost: ex-GST sales 140000 − cost (2×70 + 1×350 + 3×350 − 1×350 = 1190) = ₹210 gross profit.
    expect(r.body.grossProfit).toMatchObject({ available: true, netSalesExTaxPaise: 140000, costPaise: 119000, grossProfitPaise: 21000, marginPct: 15 });
    expect(r.body.dailySales.find((d: { date: string }) => d.date === today).netPaise).toBe(143600);
    expect(r.body.monthlySales.at(-1)).toEqual({ month: today.slice(0, 7), netPaise: 143600 });
    expect(r.body.receivables.outstandingPaise).toBe(2_500_000);
    expect(r.body.receivables.overduePaise).toBe(2_450_000);
    expect(r.body.concentration.top[0]).toMatchObject({ customerName: 'Very Late', sharePct: 50 });
    expect(r.body.concentration.top[1]).toMatchObject({ customerName: 'Disputing', sharePct: 48 });
    expect(r.body.concentration.top5SharePct).toBe(100);
    expect(r.body.notes.join(' ')).toMatch(/Udhaar entered without an invoice/);
  });

  it('refuses to show profit when any sold item lacks a cost price', async () => {
    await sell({ paymentMode: 'cash', lines: [{ name: 'Loose item', quantityMilli: 1000, unitPricePaise: 5000 }] }).expect(201);
    const r = await owner.get('analytics').expect(200);
    expect(r.body.grossProfit).toMatchObject({ available: false, grossProfitPaise: null, marginPct: null });
    expect(r.body.grossProfit.reason).toMatch(/without a cost price/);
    expect(r.body.notes.join(' ')).toMatch(/Gross profit is not shown/);
  });

  it('viewers can read reports; cashiers cannot', async () => {
    const viewer = await addStaff(t.app, owner, 'viewer');
    const cashier = await addStaff(t.app, owner, 'cashier');
    expect((await viewer.get('analytics')).status).toBe(200);
    expect((await viewer.get('reports/receivables-aging')).status).toBe(200);
    expect((await cashier.get('analytics')).status).toBe(403);
    expect((await cashier.get('reports/sales')).status).toBe(403);
  });

  it('another business sees none of this', async () => {
    const other = await registerOwner(t.app, 'Elsewhere');
    const r = await other.get('analytics').expect(200);
    expect(r.body.sales.netPaise).toBe(0);
    expect(r.body.receivables.outstandingPaise).toBe(0);
    expect((await other.get('reports/receivables-aging')).body.customers).toEqual([]);
  });
});
