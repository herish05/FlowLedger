import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { sql } from 'drizzle-orm';
import { reevaluatePromises } from '@flowledger/database';
import { addDays, localDateInZone } from '@flowledger/domain';
import { addStaff, createCustomer, createTestContext, giveUdhaar, registerOwner, type Client, type TestContext } from './helpers';

let t: TestContext;
let owner: Client;
let http: ReturnType<typeof request>;

beforeAll(async () => {
  t = await createTestContext();
  owner = await registerOwner(t.app, 'Trust');
  http = request(t.app.getHttpServer());
});
afterAll(() => t.close());

const tokenOf = (url: string) => url.split('/ack/')[1]!;
const publicPost = (token: string, body: object) =>
  http.post(`/api/v1/public/ack/${token}`).set('X-Requested-With', 'flowledger').send(body);

describe('Scenario 3: customer acknowledges via secure link', () => {
  it('shows the entry with previous and current balance, then records confirmation once', async () => {
    const c = await createCustomer(owner, { name: 'Anita' });
    await giveUdhaar(owner, c, 50000);
    const e = await giveUdhaar(owner, c, 85000, { dueDate: '2099-12-07', items: [{ name: 'Atta 10kg', quantity: '1', amountPaise: 45000 }, { name: 'Oil 1L', quantity: '2', amountPaise: 40000 }] });

    const link = await owner.post(`udhaar/${e.entry.id}/ack/link`).expect(201);
    expect(link.body.url).toMatch(/^http:\/\/localhost:3000\/ack\/[A-Za-z0-9_-]{43}$/);
    expect(link.body.shareText).toContain('₹850');
    const token = tokenOf(link.body.url);

    // The raw token is never stored, only its hash.
    const stored = await t.ownerDb.db.execute<{ n: number }>(sql`select count(*)::int as n from credit_acknowledgements where token_hash = ${token}`);
    expect(stored.rows[0]!.n).toBe(0);

    const view = await http.get(`/api/v1/public/ack/${token}`).expect(200);
    expect(view.body).toMatchObject({
      shopName: 'Trust Kirana Store',
      customerName: 'Anita',
      amountPaise: 85000,
      previousBalancePaise: 50000,
      currentBalancePaise: 135000,
      dueDate: '2099-12-07',
      ackStatus: 'pending',
      actionAvailable: true,
    });
    expect(view.body.items).toHaveLength(2);

    const ok = await publicPost(token, { action: 'confirm' }).expect(200);
    expect(ok.body.ackStatus).toBe('acknowledged');
    const entry = await owner.get(`udhaar/${e.entry.id}`).expect(200);
    expect(entry.body).toMatchObject({ ackStatus: 'acknowledged', ackMethod: 'link' });

    // Replay protection: the link cannot be used again.
    const replay = await publicPost(token, { action: 'confirm' });
    expect(replay.status).toBe(410);
    expect(replay.body.error.code).toBe('LINK_USED');
    // Viewing afterwards still works and shows the final state.
    const after = await http.get(`/api/v1/public/ack/${token}`).expect(200);
    expect(after.body.actionAvailable).toBe(false);

    const audit = await owner.get(`audit?entityId=${e.entry.id}`).expect(200);
    expect(audit.body.items.map((a: { action: string }) => a.action)).toContain('ack.confirmed');
    expect(audit.body.items.find((a: { action: string }) => a.action === 'ack.confirmed').actorName).toBe('Customer (via link)');
  });

  it('rejects unknown, malformed and superseded tokens', async () => {
    expect((await http.get('/api/v1/public/ack/not-a-token')).status).toBe(404);
    expect((await http.get(`/api/v1/public/ack/${'A'.repeat(43)}`)).status).toBe(404);
    const c = await createCustomer(owner);
    const e = await giveUdhaar(owner, c, 1000);
    const first = tokenOf((await owner.post(`udhaar/${e.entry.id}/ack/link`).expect(201)).body.url);
    await owner.post(`udhaar/${e.entry.id}/ack/link`).expect(201);
    const old = await http.get(`/api/v1/public/ack/${first}`);
    expect(old.status).toBe(410);
  });

  it('expired links cannot be used', async () => {
    const c = await createCustomer(owner);
    const e = await giveUdhaar(owner, c, 1000);
    const token = tokenOf((await owner.post(`udhaar/${e.entry.id}/ack/link`).expect(201)).body.url);
    await t.ownerDb.db.execute(sql`update credit_acknowledgements set expires_at = now() - interval '1 second' where credit_transaction_id = ${e.entry.id}`);
    const res = await publicPost(token, { action: 'confirm' });
    expect(res.status).toBe(410);
    expect(res.body.error.code).toBe('LINK_EXPIRED');
  });

  it('OTP confirmation marks the phone contact-verified (not identity-verified)', async () => {
    const c = await createCustomer(owner, { phone: '9812345678' });
    const e = await giveUdhaar(owner, c, 2500);
    const sent = await owner.post(`udhaar/${e.entry.id}/ack/otp`).expect(201);
    expect(sent.body.sentTo).toBe('+91******5678');
    const msg = t.messaging.outbox.at(-1)!;
    expect(msg.to).toBe('+919812345678');
    const code = /is (\d{6})/.exec(msg.body)![1]!;
    // The stored notification never contains the code.
    const logs = await owner.get(`customers/${c}/notifications`).expect(200);
    expect(logs.body[0].body).not.toContain(code);

    const wrong = code === '000000' ? '111111' : '000000';
    expect((await owner.post(`udhaar/${e.entry.id}/ack/otp/${sent.body.ackId}/verify`, { code: wrong })).status).toBe(400);
    const ok = await owner.post(`udhaar/${e.entry.id}/ack/otp/${sent.body.ackId}/verify`, { code }).expect(200);
    expect(ok.body).toMatchObject({ ackStatus: 'acknowledged', ackMethod: 'otp' });
    const cust = await owner.get(`customers/${c}`).expect(200);
    expect(cust.body.verificationLevel).toBe('contact_verified');
  });

  it('OTP locks after 5 wrong attempts', async () => {
    const c = await createCustomer(owner, { phone: '9812345679' });
    const e = await giveUdhaar(owner, c, 2500);
    const sent = await owner.post(`udhaar/${e.entry.id}/ack/otp`).expect(201);
    const code = /is (\d{6})/.exec(t.messaging.outbox.at(-1)!.body)![1]!;
    const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) await owner.post(`udhaar/${e.entry.id}/ack/otp/${sent.body.ackId}/verify`, { code: wrong }).expect(400);
    expect((await owner.post(`udhaar/${e.entry.id}/ack/otp/${sent.body.ackId}/verify`, { code })).status).toBe(429);
  });

  it('staff-assisted acknowledgement is recorded and labelled distinctly', async () => {
    const c = await createCustomer(owner);
    const e = await giveUdhaar(owner, c, 700);
    const res = await owner.post(`udhaar/${e.entry.id}/ack/staff`, { note: 'Customer confirmed at the counter' }).expect(200);
    expect(res.body).toMatchObject({ ackStatus: 'acknowledged', ackMethod: 'staff_assisted' });
  });
});

describe('Scenario 15: messaging provider outage', () => {
  it('reports the failure, logs it as failed and leaves the entry pending', async () => {
    const c = await createCustomer(owner, { phone: '9000000001' });
    const e = await giveUdhaar(owner, c, 900);
    t.messaging.simulateOutage();
    try {
      const res = await owner.post(`udhaar/${e.entry.id}/ack/otp`);
      expect(res.status).toBe(503);
      expect(res.body.error.message).toMatch(/unavailable/);
    } finally {
      t.messaging.restore();
    }
    const logs = await owner.get(`customers/${c}/notifications`).expect(200);
    expect(logs.body[0]).toMatchObject({ status: 'failed', error: expect.stringMatching(/unavailable/) });
    expect((await owner.get(`udhaar/${e.entry.id}`)).body.ackStatus).toBe('pending');
  });
});

describe('Scenario 4: customer disputes a transaction', () => {
  it('marks the entry disputed, notifies the shop, and resolution by correction keeps the original auditable', async () => {
    const c = await createCustomer(owner, { name: 'Vikram' });
    const e = await giveUdhaar(owner, c, 120000);
    const token = tokenOf((await owner.post(`udhaar/${e.entry.id}/ack/link`).expect(201)).body.url);
    const res = await publicPost(token, { action: 'dispute', reason: 'incorrect_amount', message: 'I bought goods worth ₹1,000 only' }).expect(200);
    expect(res.body.ackStatus).toBe('disputed');

    const entry = await owner.get(`udhaar/${e.entry.id}`).expect(200);
    expect(entry.body.ackStatus).toBe('disputed');
    const list = await owner.get('disputes?status=open').expect(200);
    const d = list.body.items.find((x: { creditTransactionId: string }) => x.creditTransactionId === e.entry.id);
    expect(d).toMatchObject({ raisedBy: 'customer', reason: 'incorrect_amount' });
    expect(d.messages[0]).toMatchObject({ authorType: 'customer', authorName: 'Vikram' });
    const dash = await owner.get('dashboard').expect(200);
    expect(dash.body.openDisputes).toBeGreaterThan(0);

    // Disputed entries are not silently marked valid or invalid.
    await owner.post(`disputes/${d.id}/messages`, { message: 'Checking the bill book' }).expect(201);
    const reviewing = await owner.get(`disputes/${d.id}`).expect(200);
    expect(reviewing.body.status).toBe('under_review');

    const cashier = await addStaff(t.app, owner, 'cashier');
    expect((await cashier.post(`disputes/${d.id}/resolve`, { resolution: 'upheld', note: 'no' })).status).toBe(403);

    const resolved = await owner
      .post(`disputes/${d.id}/resolve`, { resolution: 'corrected', note: 'Customer is right, bill was ₹1,000', replacement: { amountPaise: 100000, description: 'Grocery (corrected)' } })
      .expect(200);
    expect(resolved.body.status).toBe('resolved_corrected');
    const original = await owner.get(`udhaar/${e.entry.id}`).expect(200);
    expect(original.body).toMatchObject({ status: 'reversed', amountPaise: 120000 });
    const cust = await owner.get(`customers/${c}`).expect(200);
    expect(cust.body.balancePaise).toBe(100000);
  });

  it('upholding a dispute keeps the entry and its disputed status visible', async () => {
    const c = await createCustomer(owner);
    const e = await giveUdhaar(owner, c, 5000);
    const d = await owner.post('disputes', { creditTransactionId: e.entry.id, reason: 'already_paid', message: 'Customer says paid in cash' }).expect(201);
    expect((await owner.post('disputes', { creditTransactionId: e.entry.id, reason: 'duplicate', message: 'again' })).status).toBe(409);
    await owner.post(`disputes/${d.body.id}/resolve`, { resolution: 'upheld', note: 'No payment in cash book for that date' }).expect(200);
    const entry = await owner.get(`udhaar/${e.entry.id}`).expect(200);
    expect(entry.body).toMatchObject({ status: 'posted', ackStatus: 'disputed' });
    expect((await owner.get(`customers/${c}`)).body.balancePaise).toBe(5000);
  });

  it('clarification requests open a query but keep the link usable for confirmation', async () => {
    const c = await createCustomer(owner);
    const e = await giveUdhaar(owner, c, 3000);
    const token = tokenOf((await owner.post(`udhaar/${e.entry.id}/ack/link`).expect(201)).body.url);
    await publicPost(token, { action: 'clarify', message: 'Which items were these?' }).expect(200);
    expect((await owner.get(`udhaar/${e.entry.id}`)).body.ackStatus).toBe('clarification_requested');
    const q = await owner.get(`disputes?customerId=${c}`).expect(200);
    expect(q.body.items[0].reason).toBe('clarification_requested');
    await owner.post(`disputes/${q.body.items[0].id}/resolve`, { resolution: 'upheld', note: 'Soap and sugar, shared bill photo' }).expect(200);
    await publicPost(token, { action: 'confirm' }).expect(200);
  });
});

describe('Scenario 10: payment promises', () => {
  it('a promise not paid by its date becomes missed; payments mark promises fulfilled', async () => {
    const c = await createCustomer(owner, { name: 'Promise Customer' });
    await giveUdhaar(owner, c, 200000);
    const today = localDateInZone(new Date(), 'Asia/Kolkata');
    const missed = await owner.post('promises', { customerId: c, promisedAmountPaise: 100000, promisedDate: today }).expect(201);
    expect(missed.body.status).toBe('upcoming');
    expect((await owner.post('promises', { customerId: c, promisedAmountPaise: 1, promisedDate: addDays(today, -1) })).status).toBe(400);

    // Evaluate as the worker would on the next day.
    const changed = await t.appDb.tenant({ orgId: owner.orgId }, (tx) => reevaluatePromises(tx, owner.orgId, null, addDays(today, 1)));
    expect(changed).toEqual([{ id: missed.body.id, customerId: c, status: 'missed' }]);

    const kept = await owner.post('promises', { customerId: c, promisedAmountPaise: 50000, promisedDate: addDays(today, 3) }).expect(201);
    await owner.pay({ customerId: c, amountPaise: 30000, method: 'cash' }).expect(201);
    let list = await owner.get(`promises?customerId=${c}`).expect(200);
    expect(list.body.items.find((p: { id: string }) => p.id === kept.body.id)).toMatchObject({ status: 'upcoming', paidTowardsPaise: 30000 });
    await owner.pay({ customerId: c, amountPaise: 20000, method: 'upi' }).expect(201);
    list = await owner.get(`promises?customerId=${c}`).expect(200);
    expect(list.body.items.find((p: { id: string }) => p.id === kept.body.id)).toMatchObject({ status: 'fulfilled', paidTowardsPaise: 50000 });

    const resched = await owner.post(`promises/${missed.body.id}/reschedule`, { promisedDate: addDays(today, 7) }).expect(200);
    expect(resched.body.status).toBe('upcoming');
    list = await owner.get(`promises?customerId=${c}`).expect(200);
    expect(list.body.items.find((p: { id: string }) => p.id === missed.body.id).status).toBe('rescheduled');

    const detail = await owner.get(`customers/${c}`).expect(200);
    expect(detail.body.behaviour).toMatchObject({ promisesFulfilled: 1 });
    expect(detail.body.nextPromise.id).toBe(resched.body.id);
  });
});

describe('OpenAPI', () => {
  it('documents every route Nest registers, and nothing that does not exist', async () => {
    const { ROUTES } = await import('../src/modules/openapi/openapi');
    const { CONTROLLERS } = await import('../src/app.module');
    const { RequestMethod } = await import('@nestjs/common');
    const { METHOD_METADATA, PATH_METADATA } = await import('@nestjs/common/constants');
    const actual: string[] = [];
    for (const ctrl of CONTROLLERS) {
      const base = String(Reflect.getMetadata(PATH_METADATA, ctrl) ?? '');
      for (const name of Object.getOwnPropertyNames(ctrl.prototype)) {
        const handler = (ctrl.prototype as unknown as Record<string, unknown>)[name];
        if (typeof handler !== 'function' || name === 'constructor') continue;
        const method = Reflect.getMetadata(METHOD_METADATA, handler) as number | undefined;
        if (method === undefined) continue;
        const sub = String(Reflect.getMetadata(PATH_METADATA, handler) ?? '');
        const path = `/${[base, sub].filter((p) => p && p !== '/').join('/')}`.replace(/:(\w+)/g, '{$1}');
        actual.push(`${RequestMethod[method]!.toLowerCase()} ${path}`);
      }
    }
    const documented = ROUTES.map((r) => `${r.method} ${r.path}`).sort();
    expect(documented).toEqual(actual.filter((r) => r !== 'get /docs').sort());
    const doc = await http.get('/api/v1/openapi.json').expect(200);
    expect(Object.keys(doc.body.paths).length).toBeGreaterThan(30);
  });
});
