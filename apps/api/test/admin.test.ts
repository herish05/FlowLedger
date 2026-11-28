import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { base32Decode, hotp } from '../src/common/totp';
import { createCustomer, createTestContext, expectDbError, giveUdhaar, registerOwner, type Client, type TestContext } from './helpers';
import { sql } from 'drizzle-orm';

let t: TestContext;
let shop: Client;
let other: Client;
let superAdmin: Client;
let support: Client;
let customer: string;

const grant = (c: Client, role: 'support' | 'superadmin') =>
  t.ownerDb.pool.query('insert into platform_admins (user_id, role) values ($1, $2)', [c.userId, role]);

async function enableMfa(c: Client) {
  const setup = await c.post('/auth/mfa/setup').expect(200);
  const code = hotp(base32Decode(setup.body.secret), Math.floor(Date.now() / 30_000));
  await c.post('/auth/mfa/enable', { code }).expect(200);
}

beforeAll(async () => {
  t = await createTestContext();
  shop = await registerOwner(t.app, 'AdminShop');
  other = await registerOwner(t.app, 'OtherShop');
  customer = await createCustomer(shop, { name: 'Private Person' });
  await giveUdhaar(shop, customer, 123_456);
  superAdmin = await registerOwner(t.app, 'Platform');
  support = await registerOwner(t.app, 'Support');
  await grant(superAdmin, 'superadmin');
  await grant(support, 'support');
});
afterAll(() => t.close());

describe('Access to the admin panel', () => {
  it('is invisible to normal users and needs two-step verification for admins', async () => {
    expect((await shop.get('/admin/orgs')).status).toBe(404);
    const noMfa = await superAdmin.get('/admin/me');
    expect(noMfa.status).toBe(403);
    expect(noMfa.body.error.code).toBe('MFA_REQUIRED');
    await enableMfa(superAdmin);
    await enableMfa(support);
    expect((await superAdmin.get('/admin/me').expect(200)).body.role).toBe('superadmin');
    expect((await request(t.app.getHttpServer()).get('/api/v1/admin/me')).status).toBe(401);
  });

  it('the API cannot create platform admins (only the command line can)', async () => {
    await expectDbError(
      t.appDb.db.execute(sql`insert into platform_admins (user_id, role) values (${shop.userId}, 'superadmin')`),
      /permission denied/,
    );
  });
});

describe('Businesses and users (metadata only)', () => {
  it('lists businesses with counts but never amounts or customer names', async () => {
    const r = await support.get('/admin/orgs?search=AdminShop').expect(200);
    expect(r.body.items).toHaveLength(1);
    expect(r.body.items[0]).toMatchObject({ name: 'AdminShop Kirana Store', customers: 1, members: 1, entriesLast30Days: 1, planCode: 'starter', subscriptionStatus: 'trial', status: 'active' });
    const json = JSON.stringify(r.body);
    expect(json).not.toMatch(/paise|amount|balance/i);
    expect(json).not.toContain('Private Person');
  });

  it('suspending a business (superadmin only) locks its staff out and is recorded for the owner', async () => {
    expect((await support.post(`/admin/orgs/${shop.orgId}/status`, { status: 'suspended', reason: 'Fraud investigation' })).status).toBe(403);
    await superAdmin.post(`/admin/orgs/${shop.orgId}/status`, { status: 'suspended', reason: 'Fraud investigation' }).expect(200);
    expect((await shop.get('customers')).status).toBe(404);
    await superAdmin.post(`/admin/orgs/${shop.orgId}/status`, { status: 'active', reason: 'Investigation closed' }).expect(200);
    expect((await shop.get('customers')).status).toBe(200);
    const audit = (await shop.get('audit?pageSize=10').expect(200)).body.items;
    expect(audit.map((a: { action: string; actorType: string }) => [a.action, a.actorType])).toEqual(
      expect.arrayContaining([['platform.org_suspended', 'support'], ['platform.org_active', 'support']]),
    );
  });

  it('plans: new businesses start on a Starter trial; superadmins can change the plan', async () => {
    expect((await shop.get('subscription').expect(200)).body).toMatchObject({ plan: { code: 'starter', monthlyPricePaise: 49900 }, status: 'trial', usage: { customers: 1, staff: 1 }, billingConnected: false });
    expect((await superAdmin.get('/admin/plans').expect(200)).body.map((p: { code: string }) => p.code)).toEqual(['free', 'starter', 'growth', 'pro']);
    await superAdmin.put(`/admin/orgs/${shop.orgId}/subscription`, { planCode: 'growth', status: 'active', currentPeriodEnd: '2027-01-31', reason: 'Paid by bank transfer' }).expect(200);
    expect((await shop.get('subscription')).body).toMatchObject({ plan: { code: 'growth' }, status: 'active', currentPeriodEnd: '2027-01-31' });
    expect((await superAdmin.put(`/admin/orgs/${shop.orgId}/subscription`, { planCode: 'gold', status: 'active', reason: 'nope nope' })).status).toBe(422);
  });

  it('disabling a user signs them out everywhere; platform admins cannot be changed via the API', async () => {
    const victim = await registerOwner(t.app, 'Disable');
    const list = await support.get('/admin/users?search=disable').expect(200);
    expect(list.body.items[0]).toMatchObject({ status: 'active', mfaEnabled: false, platformRole: null });
    expect(list.body.items[0].memberships[0].role).toBe('owner');
    await superAdmin.post(`/admin/users/${victim.userId}/status`, { status: 'disabled', reason: 'Account takeover reported' }).expect(200);
    expect((await victim.get('/auth/session')).status).toBe(401);
    expect((await superAdmin.post(`/admin/users/${support.userId}/status`, { status: 'disabled', reason: 'testing it' })).status).toBe(409);
    expect((await superAdmin.post(`/admin/users/${superAdmin.userId}/status`, { status: 'disabled', reason: 'testing it' })).status).toBe(409);
  });

  it('usage and health report counts and provider names, never secrets', async () => {
    const u = await support.get('/admin/usage?days=7').expect(200);
    expect(u.body.days).toHaveLength(7);
    expect(u.body.totals.organizations).toBeGreaterThanOrEqual(4);
    const h = await support.get('/admin/health').expect(200);
    expect(h.body).toMatchObject({ status: 'ok', database: { ok: true }, integrations: { messaging: 'mock', speech: 'mock', assistant: 'none' } });
    expect(JSON.stringify(h.body)).not.toContain('test-secret');
  });
});

describe('Feature flags, settings and abuse reports', () => {
  it('pilots a flag for one business', async () => {
    expect((await support.put('/admin/feature-flags/ocr-pilot', { description: 'Invoice OCR', enabledGlobally: false, enabledOrgIds: [shop.orgId] })).status).toBe(403);
    await superAdmin.put('/admin/feature-flags/ocr-pilot', { description: 'Invoice OCR', enabledGlobally: false, enabledOrgIds: [shop.orgId] }).expect(200);
    expect((await shop.get('features').expect(200)).body['ocr-pilot']).toBe(true);
    expect((await other.get('features').expect(200)).body['ocr-pilot']).toBe(false);
    await superAdmin.put('/admin/settings/maintenance-banner', { value: { text: 'Maintenance on Sunday 2 AM' } }).expect(200);
    expect((await support.get('/admin/settings').expect(200)).body[0]).toMatchObject({ key: 'maintenance-banner' });
  });

  it('shops and customers can report abuse; admins review it', async () => {
    await other.post('abuse-reports', { category: 'spam', description: 'Someone keeps sending fake reminders' }).expect(201);
    const open = await support.get('/admin/abuse-reports?status=open').expect(200);
    const r = open.body.find((x: { orgName: string | null }) => x.orgName === 'OtherShop Kirana Store');
    expect(r).toMatchObject({ reporterType: 'user', category: 'spam' });
    await support.post(`/admin/abuse-reports/${r.id}`, { status: 'resolved', note: 'Warned the sender' }).expect(200);
    expect((await support.get('/admin/abuse-reports?status=resolved').expect(200)).body.map((x: { id: string }) => x.id)).toContain(r.id);
  });
});

describe('Support access to business records', () => {
  it('needs the owner’s approval, is time-boxed and read-only, and every view is visible to the owner', async () => {
    const req = await support.post('/admin/support-access', { orgId: shop.orgId, reason: 'Owner reported a wrong balance on a customer', hours: 2 }).expect(201);
    expect((await support.get(`/admin/support-access/${req.body.id}/overview`)).status).toBe(403);

    const pending = await shop.get('support-access').expect(200);
    expect(pending.body[0]).toMatchObject({ status: 'requested', requestedHours: 2, reason: 'Owner reported a wrong balance on a customer' });
    await shop.post(`support-access/${req.body.id}/approve`, {}).expect(200);

    const view = await support.get(`/admin/support-access/${req.body.id}/overview`).expect(200);
    expect(view.body.grant.status).toBe('approved');
    expect(view.body.receivables.customers[0]).toMatchObject({ customerName: 'Private Person', totalPaise: 123_456 });
    // Another admin cannot use someone else's grant.
    expect((await superAdmin.get(`/admin/support-access/${req.body.id}/overview`)).status).toBe(404);

    const audit = (await shop.get('audit?pageSize=20').expect(200)).body.items.map((a: { action: string }) => a.action);
    expect(audit).toEqual(expect.arrayContaining(['support.access_requested', 'support.access_approved', 'support.viewed']));

    await shop.post(`support-access/${req.body.id}/revoke`).expect(200);
    expect((await support.get(`/admin/support-access/${req.body.id}/overview`)).status).toBe(403);

    const denied = await support.post('/admin/support-access', { orgId: shop.orgId, reason: 'Second look at the same issue', hours: 1 }).expect(201);
    await shop.post(`support-access/${denied.body.id}/deny`).expect(200);
    expect((await support.get(`/admin/support-access/${denied.body.id}/overview`)).status).toBe(403);
    // Staff without team.manage cannot decide.
    expect((await other.get('support-access')).body).toEqual([]);
  });

  it('every admin action is in the append-only platform audit log', async () => {
    const log = await support.get('/admin/audit').expect(200);
    expect(log.body.map((l: { action: string }) => l.action)).toEqual(expect.arrayContaining(['org.suspended', 'support.requested', 'support.viewed', 'user.disabled']));
    await expectDbError(t.appDb.db.execute(sql`update platform_audit_logs set reason = 'edited'`), /.+/);
  });
});
