import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDays, localDateInZone } from '@flowledger/domain';
import { loadReceiptData } from '../src/modules/portal/portal.service';
import { addStaff, createCustomer, createTestContext, giveUdhaar, registerOwner, type Client, type TestContext } from './helpers';

let t: TestContext;
let owner: Client;
const today = localDateInZone(new Date(), 'Asia/Kolkata');

beforeAll(async () => {
  t = await createTestContext();
  owner = await registerOwner(t.app, 'Corrections');
});
afterAll(async () => {
  // Everything these tests did must leave a healthy ledger.
  const script = fs.readFileSync(path.resolve(__dirname, '../../../scripts/ledger-integrity.sql'), 'utf8');
  const res = await t.ownerDb.pool.query(script);
  await t.close();
  expect(res.rows).toEqual([]);
});

const balance = async (id: string) => (await owner.get(`customers/${id}`).expect(200)).body.balancePaise as number;
const statement = async (id: string) => (await owner.get(`customers/${id}/statement`).expect(200)).body;
const collected = async () => (await owner.get(`reports/collections?from=${today}&to=${today}`).expect(200)).body.totalPaise as number;

describe('Undoing a payment', () => {
  it('opens the udhaar again, keeps both lines, and takes the money out of collections', async () => {
    const c = await createCustomer(owner);
    const { entry } = await giveUdhaar(owner, c, 100000);
    const before = await collected();
    const p = (await owner.pay({ customerId: c, amountPaise: 60000, method: 'upi', externalReference: 'UTR-UNDO-1' }).expect(201)).body.payment;
    expect(await collected()).toBe(before + 60000);

    const undo = await owner.post(`payments/${p.id}/undo`, { reason: 'Wrong customer' }).expect(201);
    expect(undo.body).toMatchObject({ balanceAfterPaise: 100000, customerId: c });
    expect(undo.body.reference).toMatch(/^PRV-/);
    expect(await balance(c)).toBe(100000);
    expect((await owner.get(`udhaar/${entry.id}`)).body.openPaise).toBe(100000);
    expect(await collected()).toBe(before);

    const s = await statement(c);
    expect(s.rows.map((r: { kind: string }) => r.kind)).toEqual(['udhaar', 'payment', 'payment_reversal']);
    expect(s.rows[1]).toMatchObject({ reversed: true, source: 'payment', method: 'upi' });
    expect(s.totals).toMatchObject({ totalUdhaarPaise: 100000, totalPaymentsPaise: 0, closingBalancePaise: 100000 });

    const dto = (await owner.get(`payments/${p.id}`).expect(200)).body;
    expect(dto.reversal).toMatchObject({ reason: 'Wrong customer', reference: undo.body.reference });
    expect(dto.allocations.every((a: { voidedAt: string | null }) => a.voidedAt)).toBe(true);

    // No receipt for money the shop does not hold; and the same UPI reference is free for the right customer.
    expect((await owner.get(`payments/${p.id}/receipt`)).status).toBe(409);
    const other = await createCustomer(owner, { name: 'Right Person' });
    await owner.pay({ customerId: other, amountPaise: 60000, method: 'upi', externalReference: 'UTR-UNDO-1' }).expect(201);
  });

  it('happens once: a resend replays, a second undo is refused, and nobody can undo in parallel', async () => {
    const c = await createCustomer(owner);
    await giveUdhaar(owner, c, 50000);
    const p = (await owner.pay({ customerId: c, amountPaise: 50000, method: 'cash' })).body.payment;
    const results = await Promise.all([1, 2, 3].map((n) => owner.post(`payments/${p.id}/undo`, { reason: 'Typed twice' }, { 'Idempotency-Key': `undo-race-${n}-key` })));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    const again = await owner.post(`payments/${p.id}/undo`, { reason: 'Typed twice' }, { 'Idempotency-Key': `undo-race-${results.findIndex((r) => r.status === 201) + 1}-key` });
    expect(again.status).toBe(200);
    expect(await balance(c)).toBe(50000);
  });

  it('lets another advance settle what opened up', async () => {
    const c = await createCustomer(owner);
    await giveUdhaar(owner, c, 30000);
    const first = (await owner.pay({ customerId: c, amountPaise: 30000, method: 'cash' })).body.payment;
    await owner.pay({ customerId: c, amountPaise: 20000, method: 'cash' }).expect(201);
    expect(await balance(c)).toBe(-20000);
    await owner.post(`payments/${first.id}/undo`, { reason: 'Duplicate entry' }).expect(201);
    const d = (await owner.get(`customers/${c}`)).body;
    expect(d.balancePaise).toBe(10000);
    expect(d.totals.unappliedPaise).toBe(0);
  });

  it('dates a mistake on the payment and a bounced cheque today', async () => {
    const c = await createCustomer(owner);
    await giveUdhaar(owner, c, 90000, { transactionDate: addDays(today, -20) });
    const pay = async () => (await owner.pay({ customerId: c, amountPaise: 10000, method: 'cheque', paymentDate: addDays(today, -10) })).body.payment.id;
    await owner.post(`payments/${await pay()}/undo`, { reason: 'Mistake' }).expect(201);
    await owner.post(`payments/${await pay()}/undo`, { reason: 'Cheque bounced', cause: 'returned' }).expect(201);
    const dates = (await statement(c)).rows.filter((r: { kind: string }) => r.kind === 'payment_reversal').map((r: { date: string }) => r.date);
    expect(dates).toEqual([addDays(today, -10), today]);
  });

  it('reopens a promise the payment had kept', async () => {
    const c = await createCustomer(owner);
    await giveUdhaar(owner, c, 40000);
    const promise = (await owner.post('promises', { customerId: c, promisedAmountPaise: 20000, promisedDate: addDays(today, 2) }).expect(201)).body;
    const p = (await owner.pay({ customerId: c, amountPaise: 20000, method: 'cash' })).body.payment;
    const status = async () => (await owner.get(`promises?customerId=${c}`)).body.items.find((x: { id: string }) => x.id === promise.id);
    expect(await status()).toMatchObject({ status: 'fulfilled' });
    await owner.post(`payments/${p.id}/undo`, { reason: 'Not received' }).expect(201);
    expect(await status()).toMatchObject({ status: 'upcoming', paidTowardsPaise: 0 });
  });

  it('is for managers, not cashiers', async () => {
    const c = await createCustomer(owner);
    await giveUdhaar(owner, c, 20000);
    const cashier = await addStaff(t.app, owner, 'cashier');
    const p = (await cashier.pay({ customerId: c, amountPaise: 5000, method: 'cash' }).expect(201)).body.payment;
    expect((await cashier.post(`payments/${p.id}/undo`, { reason: 'Oops' })).status).toBe(403);
    expect((await cashier.post('payments/discounts', { customerId: c, amountPaise: 100, reason: 'Friend' })).status).toBe(403);
    expect((await cashier.pay({ customerId: c, amountPaise: 5000, method: 'cash', discountPaise: 100 })).status).toBe(403);
    expect(await balance(c)).toBe(15000);
    const stranger = await registerOwner(t.app, 'Stranger');
    expect((await stranger.post(`payments/${p.id}/undo`, { reason: 'Not mine' })).status).toBe(404);
  });
});

describe('Discounts', () => {
  it('settles ₹1,000 with ₹990 and a ₹10 discount that is never counted as money', async () => {
    const c = await createCustomer(owner);
    await giveUdhaar(owner, c, 100000);
    const before = await collected();
    const r = (await owner.pay({ customerId: c, amountPaise: 99000, method: 'cash', discountPaise: 1000 }).expect(201)).body;
    expect(r).toMatchObject({ balanceAfterPaise: 0, discount: { amountPaise: 1000, method: 'waiver' } });
    expect(await collected()).toBe(before + 99000);
    const s = await statement(c);
    expect(s.totals).toMatchObject({ totalPaymentsPaise: 99000, totalReversalsPaise: 1000, closingBalancePaise: 0 });
    expect((await owner.get(`payments?customerId=${c}`)).body.total).toBe(1);

    await owner.post(`payments/${r.discount.id}/undo`, { reason: 'Changed my mind' }).expect(201);
    const after = await statement(c);
    expect(after.totals).toMatchObject({ totalPaymentsPaise: 99000, totalReversalsPaise: 0, closingBalancePaise: 1000 });
    expect(after.rows.map((x: { kind: string }) => x.kind)).toEqual(['udhaar', 'payment', 'discount', 'discount_reversal']);
  });

  it('cannot exceed the balance, and protects its entry until undone', async () => {
    const c = await createCustomer(owner);
    const { entry } = await giveUdhaar(owner, c, 30000);
    expect((await owner.post('payments/discounts', { customerId: c, amountPaise: 30001, reason: 'Too much' })).status).toBe(422);
    const d = (await owner.post('payments/discounts', { customerId: c, amountPaise: 5000, reason: 'Old customer' }).expect(201)).body;
    expect(d.balanceAfterPaise).toBe(25000);
    const blocked = await owner.post(`udhaar/${entry.id}/correct`, { reason: 'Wrong amount' });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.message).toContain(d.discount.reference);
  });

  it('closes a promise kept with a discount instead of marking it missed', async () => {
    const c = await createCustomer(owner);
    await giveUdhaar(owner, c, 10000);
    await owner.post('promises', { customerId: c, promisedAmountPaise: 10000, promisedDate: addDays(today, 1) }).expect(201);
    await owner.pay({ customerId: c, amountPaise: 9900, method: 'cash', discountPaise: 100 }).expect(201);
    expect((await owner.get(`promises?customerId=${c}`)).body.items[0].status).toBe('fulfilled');
  });
});

describe('Returning an advance', () => {
  it('gives back at most what is held, and can be undone', async () => {
    const c = await createCustomer(owner);
    await owner.pay({ customerId: c, amountPaise: 50000, method: 'cash' }).expect(201);
    expect((await owner.post('payments/refunds', { customerId: c, amountPaise: 50001, method: 'cash' })).status).toBe(409);
    const before = await collected();
    const r = (await owner.post('payments/refunds', { customerId: c, amountPaise: 20000, method: 'cash' }).expect(201)).body;
    expect(r.balanceAfterPaise).toBe(-30000);
    expect(await collected()).toBe(before - 20000);
    // Later udhaar uses only the ₹300 that is left.
    expect((await giveUdhaar(owner, c, 40000)).balanceAfterPaise).toBe(10000);
    const undone = (await owner.post(`payments/refunds/${r.entryId}/undo`, { reason: 'They left it with us' }).expect(201)).body;
    expect(undone.balanceAfterPaise).toBe(-10000);
    expect((await statement(c)).totals.totalPaymentsPaise).toBe(50000);
    // Money given back is not udhaar: it is absent from the udhaar list and cannot be "corrected" there.
    expect((await owner.get(`udhaar?customerId=${c}`)).body.total).toBe(1);
    expect((await owner.post(`udhaar/${r.entryId}/correct`, { reason: 'Nope' })).status).toBe(409);
  });
});

describe('Duplicate and date protection', () => {
  it('records udhaar once when the phone resends it', async () => {
    const c = await createCustomer(owner);
    const body = { customerId: c, amountPaise: 12300, description: 'Atta' };
    const key = { 'Idempotency-Key': 'udhaar-resend-0001' };
    const [a, b] = await Promise.all([owner.post('udhaar', body, key), owner.post('udhaar', body, key)]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    expect(a.body.entry.id).toBe(b.body.entry.id);
    expect(await balance(c)).toBe(12300);
    for (const [route, payload] of [['udhaar', body], ['customers', { name: 'X' }], ['expenses', {}], ['payables/bills', {}]] as const) {
      expect((await owner.post(route, payload, { 'Idempotency-Key': '' })).status).toBe(400);
    }
  });

  it('refuses dates in the future', async () => {
    const c = await createCustomer(owner);
    const tomorrow = addDays(today, 1);
    expect((await owner.post('udhaar', { customerId: c, amountPaise: 100, description: 'x', transactionDate: tomorrow })).status).toBe(422);
    expect((await owner.pay({ customerId: c, amountPaise: 100, method: 'cash', paymentDate: tomorrow })).status).toBe(422);
    expect(await balance(c)).toBe(0);
  });

  it('keeps every month true after a correction', async () => {
    const c = await createCustomer(owner);
    const { entry } = await giveUdhaar(owner, c, 50000, { transactionDate: addDays(today, -40) });
    await owner.post(`udhaar/${entry.id}/correct`, { reason: 'It was 45', replacement: { amountPaise: 4500, description: 'Atta' } }).expect(201);
    const s = await statement(c);
    expect(new Set(s.rows.map((r: { date: string }) => r.date))).toEqual(new Set([addDays(today, -40)]));
    expect(s.totals.closingBalancePaise).toBe(4500);
  });

  it('prints the balance after the payment on its receipt', async () => {
    const c = await createCustomer(owner);
    await giveUdhaar(owner, c, 80000);
    const r = (await owner.pay({ customerId: c, amountPaise: 30000, method: 'cash' })).body;
    const receipt = await t.appDb.tenant({ orgId: owner.orgId }, (tx) => loadReceiptData(tx, owner.orgId, r.payment.id));
    expect(receipt.balanceAfterPaise).toBe(50000);
    expect(receipt.balanceAfterPaise).toBe(r.balanceAfterPaise);
  });

  it('makes an old balance overdue when it has a due date', async () => {
    const c = await createCustomer(owner, { openingBalancePaise: 70000, openingBalanceDate: addDays(today, -60), openingBalanceDueDate: addDays(today, -30) });
    expect((await owner.get(`customers/${c}`)).body.overduePaise).toBe(70000);
  });
});

describe('Supplier corrections', () => {
  it('undoes a payment and lets a reversed bill number be used again', async () => {
    const s = (await owner.post('suppliers', { name: 'Mandi Traders' }).expect(201)).body.id;
    const bill = { supplierId: s, amountPaise: 90000, billNumber: 'MT-77', description: 'Rice' };
    const b = (await owner.post('payables/bills', bill).expect(201)).body;
    const p = (await owner.post('payables/payments', { supplierId: s, amountPaise: 90000, method: 'cash' }).expect(201)).body.payment;
    const undone = (await owner.post(`payables/payments/${p.id}/undo`, { reason: 'Paid someone else' }).expect(201)).body;
    expect(undone).toMatchObject({ balanceAfterPaise: 90000, payment: { reversal: { reason: 'Paid someone else' } } });
    expect((await owner.post(`payables/payments/${p.id}/undo`, { reason: 'Again' })).status).toBe(409);
    expect((await owner.get(`payables/bills/${b.id}`)).body.openPaise).toBe(90000);
    expect((await owner.get(`payables/bills?supplierId=${s}`)).body.total).toBe(1);
    await owner.post(`payables/bills/${b.id}/reverse`, { reason: 'Wrong amount' });
    await owner.post('payables/bills', { ...bill, amountPaise: 95000 }).expect(201);
    const detail = (await owner.get(`suppliers/${s}`)).body;
    expect(detail).toMatchObject({ payablePaise: 95000, totals: { totalPaidPaise: 0 } });
  });
});
