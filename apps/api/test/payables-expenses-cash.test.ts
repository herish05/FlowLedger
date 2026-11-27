import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { addDays, localDateInZone } from '@flowledger/domain';
import { addStaff, createCustomer, createTestContext, expectDbError, giveUdhaar, registerOwner, type Client, type TestContext } from './helpers';

let t: TestContext;
let owner: Client;
const today = localDateInZone(new Date(), 'Asia/Kolkata');

beforeAll(async () => {
  t = await createTestContext();
  owner = await registerOwner(t.app, 'Money');
});
afterAll(() => t.close());

async function supplier(c: Client, body: object = {}): Promise<string> {
  const res = await c.post('suppliers', { name: 'Shree Distributors', ...body });
  if (res.status !== 201) throw new Error(`supplier: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.id;
}
async function bill(c: Client, supplierId: string, amountPaise: number, extra: object = {}) {
  const res = await c.post('payables/bills', { supplierId, amountPaise, description: 'Stock purchase', ...extra });
  if (res.status !== 201) throw new Error(`bill: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as { id: string; reference: string; dueDate: string | null; openPaise: number };
}
const paySupplier = (c: Client, body: object, key: string = crypto.randomUUID()) => c.post('payables/payments', body, { 'Idempotency-Key': key });

describe('Suppliers', () => {
  it('validates GSTIN format and prevents duplicates', async () => {
    expect((await owner.post('suppliers', { name: 'Bad', gstin: '12345' })).status).toBe(400);
    const ok = await owner.post('suppliers', { name: 'GST Traders', gstin: '03aabcu9603r1zx' }).expect(201);
    expect(ok.body.gstin).toBe('03AABCU9603R1ZX');
    const dup = await owner.post('suppliers', { name: 'Other', gstin: '03AABCU9603R1ZX' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.message).toMatch(/GSTIN/);
  });
});

describe('Payables: bills and supplier payments', () => {
  it('defaults due date from payment terms and rejects a duplicate bill number', async () => {
    const s = await supplier(owner, { paymentTermsDays: 30 });
    const b = await bill(owner, s, 500000, { billDate: today, billNumber: 'SD/2026/118' });
    expect(b.reference).toMatch(/^BIL-\d{4}-\d{5}$/);
    expect(b.dueDate).toBe(addDays(today, 30));
    const dup = await owner.post('payables/bills', { supplierId: s, amountPaise: 1, description: 'x', billNumber: 'SD/2026/118' });
    expect(dup.status).toBe(409);
  });

  it('pays FIFO by due date, supports partial payment, statement and AP control agree', async () => {
    const s = await supplier(owner);
    const b1 = await bill(owner, s, 300000, { billDate: addDays(today, -20), dueDate: addDays(today, -5) });
    const b2 = await bill(owner, s, 200000, { billDate: addDays(today, -10), dueDate: addDays(today, 10) });
    const summary = await owner.get('payables/summary').expect(200);
    expect(summary.body.overduePaise).toBeGreaterThanOrEqual(300000);

    const p = await paySupplier(owner, { supplierId: s, amountPaise: 350000, method: 'bank_transfer', externalReference: 'NEFT-001' }).expect(201);
    expect(p.body.payment.allocations.map((a: { purchaseId: string; amountPaise: number }) => [a.purchaseId, a.amountPaise])).toEqual([
      [b1.id, 300000],
      [b2.id, 50000],
    ]);
    expect(p.body.balanceAfterPaise).toBe(150000);

    const detail = await owner.get(`suppliers/${s}`).expect(200);
    expect(detail.body).toMatchObject({ payablePaise: 150000, overduePaise: 0, totals: { openBills: 1 } });
    expect(detail.body.nextDue).toMatchObject({ purchaseId: b2.id, openPaise: 150000 });

    const st = await owner.get(`suppliers/${s}/statement`).expect(200);
    expect(st.body.rows.map((r: { balancePaise: number }) => r.balancePaise)).toEqual([300000, 500000, 150000]);

    const ap = await t.ownerDb.db.execute<{ bal: string }>(sql`
      select coalesce(sum(jl.credit_paise - jl.debit_paise), 0) as bal from journal_lines jl
      join financial_accounts fa on fa.id = jl.account_id where fa.code = '2000' and jl.supplier_id = ${s}`);
    expect(Number(ap.rows[0]!.bal)).toBe(150000);
  });

  it('is idempotent and rejects a duplicate bank reference', async () => {
    const s = await supplier(owner);
    await bill(owner, s, 10000);
    const body = { supplierId: s, amountPaise: 4000, method: 'upi', externalReference: 'UTR-SUP-77' };
    const a = await paySupplier(owner, body, 'sup-pay-key-01').expect(201);
    const b = await paySupplier(owner, body, 'sup-pay-key-01').expect(200);
    expect(b.body.payment.id).toBe(a.body.payment.id);
    const dup = await paySupplier(owner, body);
    expect(dup.status).toBe(409);
    expect(dup.body.error.message).toMatch(/already been recorded/);
  });

  it('an advance paid to a supplier settles the next bill; reversing a bill frees its payment', async () => {
    const s = await supplier(owner);
    const adv = await paySupplier(owner, { supplierId: s, amountPaise: 80000, method: 'cash' }).expect(201);
    expect(adv.body.payment.unappliedPaise).toBe(80000);
    expect(adv.body.balanceAfterPaise).toBe(-80000);
    const wrong = await bill(owner, s, 60000);
    expect(wrong.openPaise).toBe(0);

    const rev = await owner.post(`payables/bills/${wrong.id}/reverse`, { reason: 'Entered against wrong supplier' }).expect(201);
    expect(rev.body.original).toMatchObject({ status: 'reversed', reversedById: rev.body.reversal.id });
    expect(rev.body.reversal.reference).toMatch(/^BRV-/);
    const pay = await owner.get(`payables/payments/${adv.body.payment.id}`).expect(200);
    expect(pay.body.unappliedPaise).toBe(80000);
    expect(pay.body.allocations[0].voidedAt).not.toBeNull();
    expect((await owner.post(`payables/bills/${wrong.id}/reverse`, { reason: 'again' })).status).toBe(409);
    expect((await owner.get(`suppliers/${s}`)).body.payablePaise).toBe(-80000);
  });

  it('the database refuses to edit a posted bill', async () => {
    const s = await supplier(owner);
    const b = await bill(owner, s, 1000);
    await expectDbError(
      t.appDb.tenant({ orgId: owner.orgId }, (tx) => tx.execute(sql`update purchases set amount_paise = 1 where id = ${b.id}`)),
      /immutable/,
    );
  });
});

describe('Expenses', () => {
  it('records, totals by category and nets out reversals', async () => {
    const org = await registerOwner(t.app, 'Exp');
    await org.post('expenses', { amountPaise: 1500000, category: 'rent', method: 'bank_transfer', description: 'Shop rent', payee: 'Mr Arora' }).expect(201);
    const tea = await org.post('expenses', { amountPaise: 12000, category: 'supplies', method: 'cash', description: 'Tea and snacks' }).expect(201);
    await org.post('expenses', { amountPaise: 8000, category: 'supplies', method: 'cash', description: 'Cleaning' }).expect(201);
    expect(tea.body.reference).toMatch(/^EXP-/);
    expect((await org.post('expenses', { amountPaise: 1, category: 'gifts', method: 'cash', description: 'x' })).status).toBe(400);

    await org.post(`expenses/${tea.body.id}/reverse`, { reason: 'Personal, not business' }).expect(201);
    const list = await org.get('expenses').expect(200);
    expect(list.body.total).toBe(2);
    expect(list.body.netTotalPaise).toBe(1508000);
    expect(list.body.byCategory).toEqual([
      { category: 'rent', netPaise: 1500000 },
      { category: 'supplies', netPaise: 8000 },
    ]);
    const all = await org.get('expenses?includeReversed=true').expect(200);
    expect(all.body.total).toBe(4);
  });

  it('recurring schedules never post by themselves; each occurrence is recorded once', async () => {
    const org = await registerOwner(t.app, 'Recur');
    const start = addDays(today, -40).slice(0, 8) + '05';
    const r = await org
      .post('expenses/recurring', { description: 'Shop rent', category: 'rent', amountPaise: 1500000, method: 'bank_transfer', frequency: 'monthly', startDate: start })
      .expect(201);
    expect(r.body.dueOccurrences.length).toBeGreaterThanOrEqual(1);
    expect((await org.get('expenses')).body.total).toBe(0);

    const occ = r.body.dueOccurrences[0];
    const rec = await org.post(`expenses/recurring/${r.body.id}/record`, { occurrenceDate: occ, amountPaise: 1450000 }).expect(201);
    expect(rec.body).toMatchObject({ amountPaise: 1450000, category: 'rent', recurringExpenseId: r.body.id });
    const again = await org.post(`expenses/recurring/${r.body.id}/record`, { occurrenceDate: occ });
    expect(again.status).toBe(409);
    expect(again.body.error.message).toMatch(/already been recorded/);
    expect((await org.post(`expenses/recurring/${r.body.id}/record`, { occurrenceDate: addDays(occ, 1) })).status).toBe(400);

    const list = await org.get('expenses/recurring').expect(200);
    expect(list.body[0].dueOccurrences).not.toContain(occ);
    expect(list.body[0].lastRecorded.expenseId).toBe(rec.body.id);

    await org.patch(`expenses/recurring/${r.body.id}`, { active: false }).expect(200);
    expect((await org.post(`expenses/recurring/${r.body.id}/record`, { occurrenceDate: r.body.dueOccurrences.at(-1) })).status).toBe(409);
    expect((await org.post('expenses/recurring', { description: 'x', category: 'rent', amountPaise: 1, method: 'cash', frequency: 'monthly', startDate: '2026-01-31' })).status).toBe(400);
  });

  it('cashier can record petty expenses but cannot reverse them or see payables and cash flow', async () => {
    const cashier = await addStaff(t.app, owner, 'cashier');
    const e = await cashier.post('expenses', { amountPaise: 5000, category: 'transport', method: 'cash', description: 'Delivery auto' }).expect(201);
    expect((await cashier.post(`expenses/${e.body.id}/reverse`, { reason: 'mistake made' })).status).toBe(403);
    expect((await cashier.get('payables/summary')).status).toBe(403);
    expect((await cashier.get('suppliers')).status).toBe(403);
    expect((await cashier.get(`cashflow/forecast`)).status).toBe(403);
  });
});

describe('Cash flow', () => {
  it('actuals reconcile opening balance, collections, supplier payments and expenses', async () => {
    const org = await registerOwner(t.app, 'Cash');
    const yesterday = addDays(today, -1);
    await org.put('cashflow/opening-balance', { asOfDate: addDays(today, -10), cashPaise: 1000000, bankPaise: 5000000 }).expect(200);

    const c = await createCustomer(org);
    await giveUdhaar(org, c, 200000, { transactionDate: addDays(today, -5) });
    await org.pay({ customerId: c, amountPaise: 150000, method: 'cash', paymentDate: yesterday }).expect(201);
    const s = await supplier(org);
    await bill(org, s, 400000, { billDate: addDays(today, -3) });
    await paySupplier(org, { supplierId: s, amountPaise: 400000, method: 'upi', paymentDate: yesterday }).expect(201);
    await org.post('expenses', { amountPaise: 30000, category: 'utilities', method: 'cash', description: 'Electricity', expenseDate: today }).expect(201);
    // Credit activity (udhaar, bills) does not move cash.

    const a = await org.get(`cashflow/actual?from=${addDays(today, -10)}&to=${today}`).expect(200);
    expect(a.body.kind).toBe('actual');
    expect(a.body.openingPaise).toBe(0);
    expect(a.body.closingPaise).toBe(6000000 + 150000 - 400000 - 30000);
    expect(a.body.byAccount).toEqual({ cashPaise: 1000000 + 150000 - 30000, bankPaise: 5000000 - 400000 });
    const src = Object.fromEntries(a.body.bySource.map((x: { source: string; inflowPaise: number; outflowPaise: number }) => [x.source, [x.inflowPaise, x.outflowPaise]]));
    expect(src).toEqual({ cash_opening: [6000000, 0], payment: [150000, 0], supplier_payment: [0, 400000], expense: [0, 30000] });
    const y = a.body.days.find((d: { date: string }) => d.date === yesterday);
    expect(y).toMatchObject({ inflowPaise: 150000, outflowPaise: 400000 });

    // Window starting after the opening date carries it as the opening figure.
    const b = await org.get(`cashflow/actual?from=${today}&to=${today}`).expect(200);
    expect(b.body.openingPaise).toBe(6000000 + 150000 - 400000);

    // Replacing the opening balance never edits history: old journal is reversed, new one posted.
    await org.put('cashflow/opening-balance', { asOfDate: addDays(today, -10), cashPaise: 2000000, bankPaise: 5000000 }).expect(200);
    const c2 = await org.get(`cashflow/actual?from=${addDays(today, -10)}&to=${today}`).expect(200);
    expect(c2.body.closingPaise).toBe(7000000 + 150000 - 400000 - 30000);
    const op = await org.get('cashflow/opening-balance').expect(200);
    expect(op.body.openingBalance).toMatchObject({ cashPaise: 2000000, bankPaise: 5000000 });
  });

  it('forecast projects dated receivables, bills and schedules, and excludes overdue amounts', async () => {
    const org = await registerOwner(t.app, 'Forecast');
    await org.put('cashflow/opening-balance', { asOfDate: today, cashPaise: 100000, bankPaise: 0 }).expect(200);
    const c = await createCustomer(org, { name: 'Due Customer' });
    await giveUdhaar(org, c, 50000, { dueDate: addDays(today, 2) });
    await giveUdhaar(org, c, 70000, { transactionDate: addDays(today, -20), dueDate: addDays(today, -10) }); // overdue
    await giveUdhaar(org, c, 999, {}); // no due date: not projected
    const s = await supplier(org, { name: 'Bill Supplier' });
    await bill(org, s, 120000, { dueDate: addDays(today, 1) });
    await bill(org, s, 40000, { billDate: addDays(today, -30), dueDate: addDays(today, -1) }); // overdue
    await org.post('expenses/recurring', { description: 'Weekly wages', category: 'salaries', amountPaise: 25000, method: 'cash', frequency: 'weekly', startDate: addDays(today, 3) }).expect(201);

    const f = await org.get('cashflow/forecast?horizon=7').expect(200);
    expect(f.body.kind).toBe('forecast');
    expect(f.body.startingBalancePaise).toBe(100000);
    expect(f.body.totalExpectedInPaise).toBe(50000);
    expect(f.body.totalExpectedOutPaise).toBe(120000 + 25000);
    expect(f.body.endingBalancePaise).toBe(100000 + 50000 - 145000);
    expect(f.body.lowestBalance).toEqual({ date: addDays(today, 1), balancePaise: -20000 });
    expect(f.body.excluded).toEqual({ overdueReceivablesPaise: 70000, overduePayablesPaise: 40000 });
    expect(f.body.days).toHaveLength(7);
    expect(f.body.upcoming.map((u: { source: string }) => u.source)).toEqual(['supplier_bill', 'customer_due', 'recurring_expense']);
    expect(f.body.assumptions.join(' ')).toMatch(/excluded/);
    expect((await org.get('cashflow/forecast?horizon=45')).status).toBe(400);
  });

  it('dashboard shows money-out sections only to roles allowed to see them', async () => {
    const dash = await owner.get('dashboard').expect(200);
    expect(dash.body.payables).not.toBeNull();
    expect(dash.body.cash).not.toBeNull();
    expect(typeof dash.body.expensesThisMonthPaise).toBe('number');
    const viewer = await addStaff(t.app, owner, 'viewer');
    const v = await viewer.get('dashboard').expect(200);
    expect(v.body.payables).not.toBeNull();
    const accountant = await addStaff(t.app, owner, 'accountant');
    expect((await accountant.get('dashboard')).body.cash).not.toBeNull();
  });
});

describe('Isolation and global ledger integrity', () => {
  it('another business cannot see or pay this business’s suppliers', async () => {
    const other = await registerOwner(t.app, 'Other');
    const s = await supplier(owner);
    const b = await bill(owner, s, 1000);
    expect((await other.get(`suppliers/${s}`)).status).toBe(404);
    expect((await other.get(`payables/bills/${b.id}`)).status).toBe(404);
    expect((await paySupplier(other, { supplierId: s, amountPaise: 1000, method: 'cash' })).status).toBe(404);
    expect((await other.post(`payables/bills/${b.id}/reverse`, { reason: 'malicious' })).status).toBe(404);
  });

  it('every ledger invariant holds across the whole test database', async () => {
    const script = fs.readFileSync(path.resolve(__dirname, '../../../scripts/ledger-integrity.sql'), 'utf8');
    const res = await t.ownerDb.pool.query(script);
    expect(res.rows).toEqual([]);
  });
});
