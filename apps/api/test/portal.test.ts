import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCustomer, createTestContext, giveUdhaar, registerOwner, type Client, type TestContext } from './helpers';

let t: TestContext;
let shopA: Client;
let shopB: Client;
// Unique numbers per run: other test files (and other shops) may use fixed numbers.
const rnd = () => `7${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`;
const PHONE = rnd();
const E164 = `+91${PHONE}`;
const UNKNOWN = rnd();
const OTHER = rnd();
const LIMIT = rnd();
let custA: string;
let custB: string;
let entryA1: string;
let entryA2: string;
let entryA3: string;
let payA: string;

type Agent = ReturnType<typeof request.agent>;
const post = (agent: Agent, path: string, body?: object) => agent.post(`/api/v1/portal${path}`).set('X-Requested-With', 'flowledger').send(body ?? {});
const lastOtp = (to = E164) => /^(\d{6}) is your FlowLedger code/.exec(t.messaging.outbox.filter((m) => m.to === to).at(-1)?.body ?? '')?.[1];

let signedIn: Agent | null = null;
/** One signed-in customer session, reused (each number may request only 5 codes per hour). */
async function signIn(): Promise<Agent> {
  if (signedIn) return signedIn;
  const agent = request.agent(t.app.getHttpServer());
  signedIn = agent;
  await post(agent, '/auth/request-otp', { phone: PHONE }).expect(200);
  await post(agent, '/auth/verify', { phone: PHONE, code: lastOtp() }).expect(200);
  return agent;
}

beforeAll(async () => {
  t = await createTestContext();
  shopA = await registerOwner(t.app, 'PortalShopA');
  shopB = await registerOwner(t.app, 'PortalShopB');
  custA = await createCustomer(shopA, { name: 'Kamal Jeet', phone: PHONE, contactConsent: true });
  custB = await createCustomer(shopB, { name: 'Kamaljeet', phone: PHONE });
  entryA1 = (await giveUdhaar(shopA, custA, 50_000)).entry.id;
  entryA2 = (await giveUdhaar(shopA, custA, 30_000)).entry.id;
  entryA3 = (await giveUdhaar(shopA, custA, 20_000)).entry.id;
  payA = (await shopA.pay({ customerId: custA, amountPaise: 40_000, method: 'upi', externalReference: 'UTR123' }).expect(201)).body.payment.id;
  await giveUdhaar(shopB, custB, 12_500);
  await shopA.patch('', { upiVpa: 'kamalstore@okhdfcbank' }).expect(200);
});
afterAll(() => t.close());

describe('Sign in with an OTP', () => {
  it('never reveals whether a number is known, and sends nothing to unknown numbers', async () => {
    const agent = request.agent(t.app.getHttpServer());
    const before = t.messaging.outbox.length;
    expect((await post(agent, '/auth/request-otp', { phone: UNKNOWN }).expect(200)).body).toEqual({ ok: true, expiresInSeconds: 600 });
    expect(t.messaging.outbox.length).toBe(before);
    expect((await post(agent, '/auth/request-otp', { phone: '12345' })).status).toBe(400);
  });

  it('limits wrong guesses, then signs in with a fresh code', async () => {
    const agent = request.agent(t.app.getHttpServer());
    await post(agent, '/auth/request-otp', { phone: PHONE }).expect(200);
    const code = lastOtp()!;
    const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 4; i >= 1; i--) {
      const r = await post(agent, '/auth/verify', { phone: PHONE, code: wrong });
      expect(r.status).toBe(401);
      expect(r.body.error.message).toContain(`${i} attempt`);
    }
    await post(agent, '/auth/verify', { phone: PHONE, code: wrong }).expect(401);
    // Five wrong guesses burn the code, even the right one fails now.
    expect((await post(agent, '/auth/verify', { phone: PHONE, code })).status).toBe(401);
    const ok = await signIn();
    expect((await ok.get('/api/v1/portal/session')).status).toBe(200);
  });

  it('a code works once, and the portal cookie is separate from staff sessions', async () => {
    const agent = request.agent(t.app.getHttpServer());
    await post(agent, '/auth/request-otp', { phone: PHONE }).expect(200);
    const code = lastOtp()!;
    const res = await post(agent, '/auth/verify', { phone: PHONE, code }).expect(200);
    expect(String(res.headers['set-cookie'])).toMatch(/fl_pt=.*Path=\/api\/v1\/portal.*HttpOnly/);
    expect((await post(request.agent(t.app.getHttpServer()), '/auth/verify', { phone: PHONE, code })).status).toBe(401);
    // Portal sign-in does not grant staff access, and staff sign-in does not grant portal access.
    expect((await agent.get(`/api/v1/orgs/${shopA.orgId}/customers`)).status).toBe(401);
    expect((await shopA.get('/portal/session')).status).toBe(401);
  });
});

describe('Accounts across shops', () => {
  it('shows every shop that has this number (balances, due dates), only while the shop allows the portal', async () => {
    const agent = await signIn();
    const s = await agent.get('/api/v1/portal/session').expect(200);
    expect(s.body.phone).toBe(`+91******${PHONE.slice(-4)}`);
    expect(s.body.accounts.map((a: { shopName: string; balancePaise: number; pendingAcknowledgements: number }) => [a.shopName, a.balancePaise, a.pendingAcknowledgements])).toEqual([
      ['PortalShopA Kirana Store', 60_000, 3],
      ['PortalShopB Kirana Store', 12_500, 1],
    ]);
    await shopB.patch('', { portalEnabled: false }).expect(200);
    expect((await agent.get('/api/v1/portal/session')).body.accounts).toHaveLength(1);
    expect((await agent.get(`/api/v1/portal/accounts/${custB}`)).status).toBe(404);
    await shopB.patch('', { portalEnabled: true }).expect(200);
  });

  it('ledger: entries, running balance, payments and a UPI link that is never treated as payment', async () => {
    const agent = await signIn();
    const l = await agent.get(`/api/v1/portal/accounts/${custA}`).expect(200);
    expect(l.body.account).toMatchObject({ customerName: 'Kamal Jeet', balancePaise: 60_000 });
    expect(l.body.rows.at(-1).balancePaise).toBe(60_000);
    expect(l.body.entries).toHaveLength(3);
    expect(l.body.entries.find((e: { id: string }) => e.id === entryA1)).toMatchObject({ openPaise: 10_000, canAcknowledge: true, canQuery: true });
    expect(l.body.payments).toEqual([expect.objectContaining({ id: payA, amountPaise: 40_000, method: 'upi' })]);
    expect(l.body.payOptions.upiLink).toBe('upi://pay?pa=kamalstore%40okhdfcbank&pn=PortalShopA+Kirana+Store&am=600.00&cu=INR&tn=Payment+to+PortalShopA+Kirana+Store');
    expect(l.body.payOptions.note).toMatch(/once the shop confirms/);
    // Shop B has no UPI ID set: no pay link.
    expect((await agent.get(`/api/v1/portal/accounts/${custB}`).expect(200)).body.payOptions).toBeNull();
  });
});

describe('Customer actions', () => {
  it('acknowledges an entry (method "portal"), superseding any open link', async () => {
    const link = await shopA.post(`udhaar/${entryA1}/ack/link`).expect(201);
    const agent = await signIn();
    await post(agent, `/accounts/${custA}/entries/${entryA1}/acknowledge`).expect(200);
    expect((await shopA.get(`udhaar/${entryA1}`)).body).toMatchObject({ ackStatus: 'acknowledged', ackMethod: 'portal' });
    const token = link.body.url.split('/ack/')[1];
    expect((await request(t.app.getHttpServer()).get(`/api/v1/public/ack/${token}`)).status).toBe(410);
    expect((await post(agent, `/accounts/${custA}/entries/${entryA1}/acknowledge`)).status).toBe(409);
  });

  it('disputes one entry and asks for a correction on another; the shop sees both', async () => {
    const agent = await signIn();
    const d = await post(agent, `/accounts/${custA}/entries/${entryA2}/dispute`, { reason: 'incorrect_amount', message: 'It was ₹250, not ₹300' }).expect(200);
    expect(d.body.ackStatus).toBe('disputed');
    expect((await post(agent, `/accounts/${custA}/entries/${entryA2}/dispute`, { reason: 'duplicate', message: 'again' })).status).toBe(409);
    const c = await post(agent, `/accounts/${custA}/entries/${entryA3}/correction`, { message: 'Please check the date' }).expect(200);
    expect(c.body.ackStatus).toBe('clarification_requested');
    const disputes = (await shopA.get(`disputes?customerId=${custA}`).expect(200)).body.items;
    expect(disputes.map((x: { reason: string; raisedBy: string }) => [x.reason, x.raisedBy]).sort()).toEqual([
      ['clarification_requested', 'customer'],
      ['incorrect_amount', 'customer'],
    ]);
    const l = await agent.get(`/api/v1/portal/accounts/${custA}`).expect(200);
    expect(l.body.entries.find((e: { id: string }) => e.id === entryA2).canQuery).toBe(false);
  });

  it('updates email and address, never the phone number', async () => {
    const agent = await signIn();
    const r = await agent
      .patch(`/api/v1/portal/accounts/${custA}/contact`)
      .set('X-Requested-With', 'flowledger')
      .send({ email: 'Kamal@Example.test', address: 'Model Town, Ludhiana', phone: '9999999999' })
      .expect(200);
    expect(r.body).toEqual({ email: 'kamal@example.test', address: 'Model Town, Ludhiana' });
    const staff = await shopA.get(`customers/${custA}`).expect(200);
    expect(staff.body).toMatchObject({ email: 'kamal@example.test', phone: E164 });
  });

  it('downloads receipts for its own payments only; the shop can download them too', async () => {
    const agent = await signIn();
    const pdf = await agent.get(`/api/v1/portal/accounts/${custA}/payments/${payA}/receipt`).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(pdf.status).toBe(200);
    expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    // Same payment id through the wrong account → not found.
    expect((await agent.get(`/api/v1/portal/accounts/${custB}/payments/${payA}/receipt`)).status).toBe(404);
    expect((await shopA.get(`payments/${payA}/receipt`)).status).toBe(200);
    expect((await shopB.get(`payments/${payA}/receipt`)).status).toBe(404);
  });
});

describe('Isolation', () => {
  it('cannot open accounts of other people, archived records, or anything without signing in', async () => {
    const other = await createCustomer(shopA, { name: 'Someone Else', phone: OTHER });
    const agent = await signIn();
    expect((await agent.get(`/api/v1/portal/accounts/${other}`)).status).toBe(404);
    expect((await post(agent, `/accounts/${custA}/entries/${(await giveUdhaar(shopA, other, 1000)).entry.id}/acknowledge`)).status).toBe(404);
    expect((await request(t.app.getHttpServer()).get('/api/v1/portal/session')).status).toBe(401);
    expect((await agent.get('/api/v1/portal/accounts/not-a-uuid')).status).toBe(404);

    // An archived customer record disappears from the portal (customers with a balance cannot be archived).
    const old = await createCustomer(shopB, { name: 'Old Record', phone: PHONE });
    expect((await agent.get('/api/v1/portal/session')).body.accounts).toHaveLength(3);
    await shopB.post(`customers/${old}/archive`).expect(200);
    expect((await agent.get('/api/v1/portal/session')).body.accounts).toHaveLength(2);

    await post(agent, '/auth/logout').expect(200);
    expect((await agent.get('/api/v1/portal/session')).status).toBe(401);
  });

  it('sends at most 5 codes per number per hour', async () => {
    const phone = LIMIT;
    await createCustomer(shopA, { name: 'Limit Test', phone });
    const agent = request.agent(t.app.getHttpServer());
    const sent = () => t.messaging.outbox.filter((m) => m.to === `+91${phone}`).length;
    for (let i = 0; i < 7; i++) await post(agent, '/auth/request-otp', { phone }).expect(200);
    expect(sent()).toBe(5);
  });

  it('every ledger invariant still holds', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const res = await t.ownerDb.pool.query(fs.readFileSync(path.resolve(__dirname, '../../../scripts/ledger-integrity.sql'), 'utf8'));
    expect(res.rows).toEqual([]);
  });
});
