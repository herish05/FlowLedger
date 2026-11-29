import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { addDays, localDateInZone } from '@flowledger/domain';
import { addStaff, createCustomer, createTestContext, expectDbError, giveUdhaar, registerOwner, type Client, type TestContext } from './helpers';

let t: TestContext;
let shopA: Client;
let shopB: Client;
let customer: string;
let unconfirmed: string;
let portal: ReturnType<typeof request.agent>;
const today = localDateInZone(new Date(), 'Asia/Kolkata');
const d = (n: number) => addDays(today, n);
const PHONE = `7${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`;
const pPost = (path: string, body?: object) => portal.post(`/api/v1/portal${path}`).set('X-Requested-With', 'flowledger').send(body ?? {});

beforeAll(async () => {
  t = await createTestContext();
  shopA = await registerOwner(t.app, 'TrustShopA');
  shopB = await registerOwner(t.app, 'TrustShopB');
  customer = await createCustomer(shopA, { name: 'Gurpreet Kaur', phone: PHONE, contactConsent: true });
  // Four confirmed entries, each paid on time.
  for (const s of [-200, -150, -100, -60]) {
    const e = await giveUdhaar(shopA, customer, 10_000, { transactionDate: d(s), dueDate: d(s + 10) });
    await shopA.post(`udhaar/${e.entry.id}/ack/staff`, { note: 'Confirmed at the counter' }).expect(200);
    await shopA.pay({ customerId: customer, amountPaise: 10_000, method: 'upi', paymentDate: d(s + 8) }).expect(201);
  }
  // One entry the customer never confirmed, now overdue.
  unconfirmed = (await giveUdhaar(shopA, customer, 25_000, { transactionDate: d(-40), dueDate: d(-30) })).entry.id;

  portal = request.agent(t.app.getHttpServer());
  await pPost('/auth/request-otp', { phone: PHONE }).expect(200);
  const code = /^(\d{6})/.exec(t.messaging.outbox.filter((m) => m.to === `+91${PHONE}`).at(-1)!.body)![1];
  await pPost('/auth/verify', { phone: PHONE, code }).expect(200);
});
afterAll(() => t.close());

describe('Shop view (this shop’s records only)', () => {
  it('scores confirmed history, shows unconfirmed overdue separately, and explains every entry', async () => {
    const r = await shopA.get(`customers/${customer}/trust`).expect(200);
    const p = r.body.profile;
    expect(p.score).toBeGreaterThanOrEqual(65);
    expect(p.metrics).toMatchObject({ onTimePct: 100, acknowledgedEntries: 4, completedEntries: 4, overduePaise: 0, unconfirmedOverduePaise: 25_000, outstandingPaise: 25_000 });
    expect(p.disclaimer).toMatch(/not a CIBIL score/);
    expect(p.methodologyVersion).toBe('v1');
    expect(p.factors.map((f: { weightPct: number }) => f.weightPct)).toEqual([40, 20, 20, 5, 15]);
    expect(r.body.notice).toMatch(/does not approve credit or guarantee repayment/);
    const u = r.body.entries.find((e: { id: string }) => e.id === unconfirmed);
    expect(u).toMatchObject({ evidence: 'recorded_by_business', outcome: 'open_overdue', counted: false });
    expect(u.note).toMatch(/never counted against anyone/);
  });

  it('gives no score without enough confirmed history', async () => {
    const fresh = await createCustomer(shopA, { name: 'New Person' });
    await giveUdhaar(shopA, fresh, 5_000);
    const r = await shopA.get(`customers/${fresh}/trust`).expect(200);
    expect(r.body.profile).toMatchObject({ score: null, band: null });
    expect(r.body.profile.insufficientReason).toMatch(/Not enough confirmed repayment history/);
  });

  it('stores an immutable snapshot only when the result changes', async () => {
    const a = (await shopA.get(`customers/${customer}/trust`)).body.profile.calculatedAt;
    const b = (await shopA.get(`customers/${customer}/trust`)).body.profile.calculatedAt;
    expect(b).toBe(a);
    await expectDbError(t.appDb.tenant({ orgId: shopA.orgId }, (tx) => tx.execute(sql`update trust_score_snapshots set score = 100`)), /.+/);
  });

  it('explains factors in Hindi and Punjabi', async () => {
    const hi = await shopA.get(`customers/${customer}/trust?lang=hi`).expect(200);
    expect(hi.body.profile.factors[0].name).toBe('समय पर भुगतान');
    const pa = await shopA.get(`customers/${customer}/trust?lang=pa`).expect(200);
    expect(pa.body.profile.factors[0].name).toBe('ਸਮੇਂ ਸਿਰ ਭੁਗਤਾਨ');
  });
});

describe('Customer’s own Trust Profile', () => {
  it('shows the combined profile, evidence and how it works', async () => {
    const r = await portal.get('/api/v1/portal/trust').expect(200);
    expect(r.body.profile.disclaimer).toMatch(/does not affect your CIBIL score/);
    expect(r.body.accounts).toHaveLength(1);
    expect(r.body.entries[0]).toHaveProperty('shopName', 'TrustShopA Kirana Store');
    expect(r.body.howItWorks.join(' ')).toMatch(/never treated as proof/);
  });

  it('disputes stop an entry counting immediately; whole-account "not me" disputes work; history is kept', async () => {
    const before = (await portal.get('/api/v1/portal/trust')).body.entries.find((e: { id: string }) => e.id === unconfirmed);
    expect(before.evidence).toBe('recorded_by_business');
    await pPost(`/trust/accounts/${customer}/disputes`, { reason: 'wrong_transaction', entryId: unconfirmed, message: 'I never bought this', evidenceReference: 'n/a' }).expect(201);
    expect((await pPost(`/trust/accounts/${customer}/disputes`, { reason: 'duplicate', entryId: unconfirmed, message: 'again' })).status).toBe(409);
    const after = (await portal.get('/api/v1/portal/trust')).body.entries.find((e: { id: string }) => e.id === unconfirmed);
    expect(after).toMatchObject({ evidence: 'disputed', counted: false });
    expect((await pPost(`/trust/accounts/${customer}/disputes`, { reason: 'incorrect_amount', message: 'no entry given' })).status).toBe(400);
    await pPost(`/trust/accounts/${customer}/disputes`, { reason: 'wrong_customer', message: 'One of these accounts is my brother’s' }).expect(201);
    const corrections = (await portal.get('/api/v1/portal/trust/corrections').expect(200)).body;
    expect(corrections.map((c: { reason: string }) => c.reason).sort()).toEqual(['wrong_customer', 'wrong_transaction']);
    // The shop sees them in its normal disputes inbox.
    expect((await shopA.get(`disputes?customerId=${customer}`)).body.total).toBe(2);
  });
});

describe('Customer-controlled sharing', () => {
  it('shares a summary with another business only after explicit consent; access is logged; revocable', async () => {
    const code = (await shopB.get('').expect(200)).body.trustShareCode as string;
    expect(code).toMatch(/^[A-Z0-9]{8}$/);
    const preview = await portal.get(`/api/v1/portal/trust/share-preview?code=${code}`).expect(200);
    expect(preview.body).toMatchObject({ businessName: 'TrustShopB Kirana Store' });
    expect(preview.body.consentText).toMatch(/Shop names, individual transactions, my phone number and address are NOT shared/);
    expect((await pPost('/trust/shares', { target: { type: 'business', code }, expiresInDays: 7 })).status).toBe(400);
    const s = await pPost('/trust/shares', { target: { type: 'business', code }, expiresInDays: 7, consent: true }).expect(201);
    expect(s.body).toMatchObject({ target: 'business', recipientName: 'TrustShopB Kirana Store', status: 'active' });

    const received = await shopB.get('trust/shared').expect(200);
    expect(received.body).toHaveLength(1);
    const view = await shopB.get(`trust/shared/${s.body.id}`).expect(200);
    expect(view.body).toMatchObject({ customerName: 'Gurpreet Kaur', shopsCounted: 1 });
    const json = JSON.stringify(view.body);
    expect(json).not.toContain('TrustShopA');
    expect(json).not.toContain(PHONE);
    expect(json).not.toMatch(/UDH-|reference/);
    // Not visible to other businesses or to roles without credit rights.
    expect((await shopA.get(`trust/shared/${s.body.id}`)).status).toBe(404);
    const cashier = await addStaff(t.app, shopB, 'cashier');
    expect((await cashier.get(`trust/shared/${s.body.id}`)).status).toBe(403);

    const history = await portal.get('/api/v1/portal/trust/access-history').expect(200);
    expect(history.body[0]).toMatchObject({ via: 'business', viewer: 'TrustShopB Kirana Store' });

    await pPost(`/trust/shares/${s.body.id}/revoke`).expect(200);
    expect((await shopB.get(`trust/shared/${s.body.id}`)).status).toBe(404);
    expect((await shopB.get('trust/shared')).body).toEqual([]);
    expect((await portal.get('/api/v1/portal/trust/shares')).body[0].status).toBe('revoked');
  });

  it('time-limited links show the summary until revoked; consent records are immutable', async () => {
    const s = await pPost('/trust/shares', { target: { type: 'link' }, expiresInDays: 1, consent: true }).expect(201);
    const token = s.body.url.split('/t/')[1];
    const http = request(t.app.getHttpServer());
    const v = await http.get(`/api/v1/public/trust/${token}`).expect(200);
    expect(v.body.profile.disclaimer).toMatch(/not a CIBIL score/);
    expect((await http.get(`/api/v1/public/trust/${'x'.repeat(43)}`)).status).toBe(404);
    await pPost(`/trust/shares/${s.body.id}/revoke`).expect(200);
    expect((await http.get(`/api/v1/public/trust/${token}`)).status).toBe(410);
    await expectDbError(t.appDb.db.execute(sql`update trust_profile_shares set expires_at = now() + interval '1 year' where id = ${s.body.id}`), /immutable/);
    expect((await pPost('/trust/shares', { target: { type: 'business', code: 'ZZZZZZZZ' }, consent: true })).status).toBe(404);
  });
});

describe('Grace period', () => {
  it('a payment within the shop’s grace period is on time; with zero grace it is late', async () => {
    const c = await createCustomer(shopB, { name: 'Grace Test' });
    for (const s of [-200, -150, -100]) {
      const e = await giveUdhaar(shopB, c, 10_000, { transactionDate: d(s), dueDate: d(s + 10) });
      await shopB.post(`udhaar/${e.entry.id}/ack/staff`, { note: 'Confirmed in person' }).expect(200);
      await shopB.pay({ customerId: c, amountPaise: 10_000, method: 'cash', paymentDate: d(s + 12) }).expect(201);
    }
    expect((await shopB.get(`customers/${c}/trust`)).body.profile.metrics.onTimePct).toBe(100);
    await shopB.patch('', { trustGraceDays: 0 }).expect(200);
    expect((await shopB.get(`customers/${c}/trust`)).body.profile.metrics.onTimePct).toBe(0);
    expect((await shopB.patch('', { trustGraceDays: 30 })).status).toBe(400);
  });
});
