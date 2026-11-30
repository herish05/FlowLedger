import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MockGateway, PAYMENT_GATEWAY } from '../src/modules/online-payments/gateway';
import { createCustomer, createTestContext, giveUdhaar, registerOwner, type Client, type TestContext } from './helpers';

let t: TestContext;
let shop: Client;
let customer: string;
let portal: ReturnType<typeof request.agent>;
let gateway: MockGateway;
const PHONE = `7${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`;
const pPost = (path: string, body?: object) => portal.post(`/api/v1${path}`).set('X-Requested-With', 'flowledger').send(body ?? {});
const balance = async () => (await shop.get(`customers/${customer}`)).body.balancePaise as number;

function webhook(body: object, opts: { ts?: number; badSig?: boolean } = {}) {
  const raw = JSON.stringify(body);
  const ts = String(opts.ts ?? Date.now());
  const sig = opts.badSig ? 'ab'.repeat(32) : gateway.sign(raw, ts);
  return request(t.app.getHttpServer())
    .post('/api/v1/public/webhooks/payments/mock')
    .set('Content-Type', 'application/json')
    .set('X-Flowledger-Timestamp', ts)
    .set('X-Flowledger-Signature', sig)
    .send(raw);
}

beforeAll(async () => {
  t = await createTestContext();
  gateway = t.app.get(PAYMENT_GATEWAY);
  shop = await registerOwner(t.app, 'PayOnline');
  customer = await createCustomer(shop, { name: 'Online Payer', phone: PHONE });
  await giveUdhaar(shop, customer, 50_000);
  portal = request.agent(t.app.getHttpServer());
  await pPost('/portal/auth/request-otp', { phone: PHONE }).expect(200);
  const code = /^(\d{6})/.exec(t.messaging.outbox.filter((m) => m.to === `+91${PHONE}`).at(-1)!.body)![1];
  await pPost('/portal/auth/verify', { phone: PHONE, code }).expect(200);
});
afterAll(() => t.close());

describe('Online payments from the customer portal', () => {
  it('starting a payment records nothing; only a signed provider confirmation does', async () => {
    expect((await pPost(`/portal/accounts/${customer}/pay`, { amountPaise: 60_000 })).status).toBe(422);
    const intent = await pPost(`/portal/accounts/${customer}/pay`, { amountPaise: 20_000 }).expect(201);
    expect(intent.body).toMatchObject({ amountPaise: 20_000 });
    expect(intent.body.note).toMatch(/only after the payment provider confirms/);
    expect(await balance()).toBe(50_000);
    expect((await portal.get(`/api/v1/portal/payments/${intent.body.intentId}`)).body.status).toBe('created');

    // Forged and stale confirmations are rejected.
    const order = (await t.ownerDb.pool.query('select provider_order_id from payment_intents where id = $1', [intent.body.intentId])).rows[0].provider_order_id;
    expect((await webhook({ orderId: order, status: 'paid', providerPaymentId: 'x', amountPaise: 20_000 }, { badSig: true })).status).toBe(401);
    expect((await webhook({ orderId: order, status: 'paid', providerPaymentId: 'x', amountPaise: 20_000 }, { ts: Date.now() - 10 * 60_000 })).status).toBe(401);
    expect(await balance()).toBe(50_000);

    // The development checkout sends the same signed webhook a real provider would.
    const done = await pPost(`/portal/pay/mock/${intent.body.intentId}/success`).expect(200);
    expect(done.body).toMatchObject({ ok: true, status: 'paid' });
    expect(await balance()).toBe(30_000);
    const pays = (await shop.get(`payments?customerId=${customer}`)).body.items;
    expect(pays[0]).toMatchObject({ amountPaise: 20_000, method: 'upi', externalReference: expect.stringMatching(/^mock_pay_/) });

    // Replays never record a second payment.
    const replay = await webhook({ orderId: order, status: 'paid', providerPaymentId: 'mock_pay_again', amountPaise: 20_000 }).expect(200);
    expect(replay.body).toMatchObject({ duplicate: true });
    expect(await balance()).toBe(30_000);
  });

  it('a mismatched amount or a failure is never recorded as paid', async () => {
    const a = await pPost(`/portal/accounts/${customer}/pay`, { amountPaise: 10_000 }).expect(201);
    const order = (await t.ownerDb.pool.query('select provider_order_id from payment_intents where id = $1', [a.body.intentId])).rows[0].provider_order_id;
    const r = await webhook({ orderId: order, status: 'paid', providerPaymentId: 'p1', amountPaise: 1_000 }).expect(200);
    expect(r.body.status).toBe('failed');
    expect(await balance()).toBe(30_000);
    const audit = (await shop.get('audit?pageSize=10')).body.items.map((x: { action: string }) => x.action);
    expect(audit).toContain('online_payment.amount_mismatch');

    const b = await pPost(`/portal/accounts/${customer}/pay`, { amountPaise: 5_000 }).expect(201);
    await pPost(`/portal/pay/mock/${b.body.intentId}/fail`).expect(200);
    expect((await portal.get(`/api/v1/portal/payments/${b.body.intentId}`)).body).toMatchObject({ status: 'failed' });
    expect(await balance()).toBe(30_000);
    const history = await portal.get(`/api/v1/portal/accounts/${customer}/online-payments`).expect(200);
    expect(history.body.map((h: { status: string }) => h.status)).toEqual(['failed', 'failed', 'paid']);
  });

  it('is limited to the customer’s own accounts, and the ledger stays consistent', async () => {
    const other = await createCustomer(shop, { name: 'Someone Else', phone: '7000000099' });
    await giveUdhaar(shop, other, 1_000);
    expect((await pPost(`/portal/accounts/${other}/pay`, { amountPaise: 1_000 })).status).toBe(404);
    expect((await request(t.app.getHttpServer()).post(`/api/v1/portal/accounts/${customer}/pay`).set('X-Requested-With', 'flowledger').send({ amountPaise: 100 })).status).toBe(401);
    const fs = await import('node:fs');
    const path = await import('node:path');
    const res = await t.ownerDb.pool.query(fs.readFileSync(path.resolve(__dirname, '../../../scripts/ledger-integrity.sql'), 'utf8'));
    expect(res.rows).toEqual([]);
  });
});
