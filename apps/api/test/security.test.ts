import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { sql } from 'drizzle-orm';
import { customers } from '@flowledger/database';
import { addStaff, createCustomer, createTestContext, expectDbError, giveUdhaar, registerOwner, type Client, type TestContext } from './helpers';

let t: TestContext;
let shopA: Client;
let shopB: Client;
let customerB: string;
let entryB: string;

beforeAll(async () => {
  t = await createTestContext();
  shopA = await registerOwner(t.app, 'ShopA');
  shopB = await registerOwner(t.app, 'ShopB');
  customerB = await createCustomer(shopB, { name: 'Private Customer of B', phone: '9876543210' });
  entryB = (await giveUdhaar(shopB, customerB, 12345)).entry.id;
});
afterAll(() => t.close());

describe('Scenario 12: cross-tenant access', () => {
  it('a member of shop A cannot use shop B’s org id at all (404, existence not revealed)', async () => {
    const res = await shopA.get(`/orgs/${shopB.orgId}/customers`);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
    const pay = await shopA.post(`/orgs/${shopB.orgId}/payments`, { customerId: customerB, amountPaise: 100, method: 'cash' }, { 'Idempotency-Key': 'xtenant-0001' });
    expect(pay.status).toBe(404);
  });

  it('shop B’s resource ids are not found within shop A’s own org routes', async () => {
    expect((await shopA.get(`customers/${customerB}`)).status).toBe(404);
    expect((await shopA.get(`udhaar/${entryB}`)).status).toBe(404);
    expect((await shopA.get(`customers/${customerB}/statement`)).status).toBe(404);
    const pay = await shopA.pay({ customerId: customerB, amountPaise: 100, method: 'cash' });
    expect(pay.status).toBe(404);
    const corr = await shopA.post(`udhaar/${entryB}/correct`, { reason: 'malicious attempt' });
    expect(corr.status).toBe(404);
    const link = await shopA.post(`udhaar/${entryB}/ack/link`);
    expect(link.status).toBe(404);
    // Nothing changed in shop B.
    const detail = await shopB.get(`customers/${customerB}`).expect(200);
    expect(detail.body.balancePaise).toBe(12345);
  });

  it('row-level security hides other tenants even when a query forgets the org filter', async () => {
    const rows = await t.appDb.tenant({ orgId: shopA.orgId }, (tx) => tx.select().from(customers));
    expect(rows.every((r) => r.orgId === shopA.orgId)).toBe(true);
    expect(rows.find((r) => r.id === customerB)).toBeUndefined();
    const all = await t.appDb.tenant({ orgId: shopA.orgId }, (tx) => tx.execute<{ n: number }>(sql`select count(*)::int as n from credit_transactions where id = ${entryB}`));
    expect(all.rows[0]!.n).toBe(0);
  });

  it('row-level security blocks writing rows into another tenant', async () => {
    const attempt = t.appDb.tenant({ orgId: shopA.orgId }, (tx) =>
      tx.insert(customers).values({ orgId: shopB.orgId, name: 'Injected' }),
    );
    await expectDbError(attempt, /row-level security/);
  });

  it('without a tenant context the app role sees no tenant data', async () => {
    const res = await t.appDb.db.execute<{ n: number }>(sql`select count(*)::int as n from customers`);
    expect(res.rows[0]!.n).toBe(0);
  });
});

describe('Scenario 13: unauthorized staff actions are rejected by the backend', () => {
  it('enforces role permissions per action', async () => {
    const cashier = await addStaff(t.app, shopB, 'cashier');
    const collector = await addStaff(t.app, shopB, 'collection_executive');
    const viewer = await addStaff(t.app, shopB, 'viewer');

    // Cashier: can record udhaar and payments, cannot correct, override, change limits, see audit or manage team.
    await cashier.post('udhaar', { customerId: customerB, amountPaise: 1000, description: 'Soap' }).expect(201);
    await cashier.pay({ customerId: customerB, amountPaise: 1000, method: 'cash' }).expect(201);
    const corr = await cashier.post(`udhaar/${entryB}/correct`, { reason: 'trying to erase' });
    expect(corr.status).toBe(403);
    expect(corr.body.error).toMatchObject({ code: 'FORBIDDEN', details: { required: 'udhaar.correct', role: 'cashier' } });
    expect((await cashier.put(`customers/${customerB}/credit-limits`, { creditLimitPaise: 1, maxOverdueDays: null, maxOpenEntries: null })).status).toBe(403);
    expect((await cashier.get('audit')).status).toBe(403);
    expect((await cashier.get('members')).status).toBe(403);
    expect((await cashier.patch('', { creditPolicyMode: 'warn' })).status).toBe(403);
    expect((await cashier.get('dashboard')).status).toBe(403);

    // Collection executive: can collect, cannot create credit.
    await collector.pay({ customerId: customerB, amountPaise: 500, method: 'upi' }).expect(201);
    expect((await collector.post('udhaar', { customerId: customerB, amountPaise: 1000, description: 'x' })).status).toBe(403);

    // Viewer: read only.
    await viewer.get('customers').expect(200);
    await viewer.get('dashboard').expect(200);
    expect((await viewer.pay({ customerId: customerB, amountPaise: 1, method: 'cash' })).status).toBe(403);
    expect((await viewer.post('customers', { name: 'x' })).status).toBe(403);
  });

  it('a disabled member loses access immediately', async () => {
    const cashier = await addStaff(t.app, shopB, 'cashier');
    await cashier.get('customers').expect(200);
    await shopB.patch(`members/${cashier.userId}`, { status: 'disabled' }).expect(200);
    expect((await cashier.get('customers')).status).toBe(404);
  });
});

describe('Authentication and sessions', () => {
  it('requires authentication and the CSRF header', async () => {
    const anon = request(t.app.getHttpServer());
    expect((await anon.get(`/api/v1/orgs/${shopA.orgId}/customers`)).status).toBe(401);
    const noHeader = await shopA.agent.post(`/api/v1/orgs/${shopA.orgId}/customers`).send({ name: 'x' });
    expect(noHeader.status).toBe(403);
    expect(noHeader.body.error.message).toMatch(/verification header/);
  });

  it('rejects wrong passwords without revealing whether the email exists', async () => {
    const anon = request(t.app.getHttpServer());
    const a = await anon.post('/api/v1/auth/login').set('X-Requested-With', 'flowledger').send({ email: 'nobody@example.test', password: 'x' });
    const session = await shopA.get('/auth/session').expect(200);
    const b = await anon.post('/api/v1/auth/login').set('X-Requested-With', 'flowledger').send({ email: session.body.user.email, password: 'wrong-password' });
    expect(a.status).toBe(401);
    expect(b.status).toBe(401);
    expect(a.body.error.message).toBe(b.body.error.message);
  });

  it('rotates refresh tokens and revokes the whole family when an old token is replayed', async () => {
    const http = request(t.app.getHttpServer());
    const reg = await http
      .post('/api/v1/auth/register')
      .set('X-Requested-With', 'flowledger')
      .send({ name: 'Rotate Owner', email: `rotate-${Date.now()}@example.test`, password: 'correct-horse-battery', businessName: 'Rotate Store' })
      .expect(201);
    const cookieValue = (res: request.Response, name: string) =>
      ((res.headers['set-cookie'] as unknown as string[]) ?? []).find((c) => c.startsWith(`${name}=`))!.split(';')[0]!;
    const rt1 = cookieValue(reg, 'fl_rt');

    const r1 = await http.post('/api/v1/auth/refresh').set('X-Requested-With', 'flowledger').set('Cookie', rt1).expect(200);
    const rt2 = cookieValue(r1, 'fl_rt');
    const at2 = cookieValue(r1, 'fl_at');
    expect(rt2).not.toBe(rt1);
    await http.get('/api/v1/auth/session').set('Cookie', at2).expect(200);

    // Age the rotation beyond the multi-tab grace window, then replay the old token (theft signal).
    await t.ownerDb.db.execute(sql`update sessions set rotated_at = now() - interval '1 minute' where user_id = ${reg.body.user.id} and rotated_at is not null`);
    await http.post('/api/v1/auth/refresh').set('X-Requested-With', 'flowledger').set('Cookie', rt1).expect(401);

    // Every token in the family is now dead, including the legitimate newest ones.
    await http.post('/api/v1/auth/refresh').set('X-Requested-With', 'flowledger').set('Cookie', rt2).expect(401);
    await http.get('/api/v1/auth/session').set('Cookie', at2).expect(401);
  });

  it('logout revokes the session server-side', async () => {
    const owner = await registerOwner(t.app, 'Logout');
    await owner.get('/auth/session').expect(200);
    const access = (await t.ownerDb.db.execute<{ n: number }>(sql`select count(*)::int as n from sessions where user_id = ${owner.userId} and revoked_at is null`)).rows[0]!.n;
    expect(access).toBeGreaterThan(0);
    await owner.post('/auth/logout').expect(200);
    const live = (await t.ownerDb.db.execute<{ n: number }>(sql`select count(*)::int as n from sessions where user_id = ${owner.userId} and revoked_at is null`)).rows[0]!.n;
    expect(live).toBe(0);
  });
});
