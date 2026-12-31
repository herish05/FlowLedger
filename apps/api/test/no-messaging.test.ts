import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDays, localDateInZone } from '@flowledger/domain';
import { loadConfig } from '../src/common/config';
import { createCustomer, createTestContext, giveUdhaar, registerOwner, type Client, type TestContext } from './helpers';

/** The first shops will use FlowLedger before any SMS or WhatsApp account exists. */
let t: TestContext;
let owner: Client;
const today = localDateInZone(new Date(), 'Asia/Kolkata');

beforeAll(async () => {
  t = await createTestContext({ MESSAGING_PROVIDER: 'none' });
  owner = await registerOwner(t.app, 'Quiet');
});
afterAll(() => t.close());

describe('With no messaging account connected', () => {
  it('tells the apps what can be sent, and refuses the rest instead of pretending', async () => {
    expect((await owner.get('')).body.messageChannels).toEqual([]);
    const c = await createCustomer(owner, { phone: '9876500001', contactConsent: true });
    const u = await giveUdhaar(owner, c, 50000);
    const otp = await owner.post(`udhaar/${u.entry.id}/ack/otp`);
    expect(otp.status).toBe(409);
    expect(otp.body.error.message).toMatch(/link|QR/);
    const portal = await owner.post('/portal/auth/request-otp', { phone: '9876500001' });
    expect(portal.status).toBe(409);
  });

  it('lists reminders for the shop to send itself, once per customer', async () => {
    // Allowed to be contacted and 3 days late: the default schedule had a reminder day in the last week.
    const late = await createCustomer(owner, { name: 'Late Lal', phone: '9876500002', contactConsent: true });
    await giveUdhaar(owner, late, 70000, { transactionDate: addDays(today, -20), dueDate: addDays(today, -3) });
    const noConsent = await createCustomer(owner, { name: 'Private Pal', phone: '9876500003' });
    await giveUdhaar(owner, noConsent, 70000, { transactionDate: addDays(today, -20), dueDate: addDays(today, -3) });

    const list = await owner.get('reminders/to-send');
    expect(list.status).toBe(200);
    expect(list.body.items.map((i: { customerName: string }) => i.customerName)).toEqual(['Late Lal']);
    expect(list.body.items[0]).toMatchObject({ customerId: late, phone: '+919876500002', dueAmountPaise: 70000 });
    expect(list.body.items[0].message).toContain('₹700');

    for (let i = 0; i < 2; i++) expect((await owner.post(`reminders/to-send/${late}/opened`)).status).toBe(200);
    expect((await owner.get('reminders/to-send')).body.items).toEqual([]);
    const history = (await owner.get(`reminders?customerId=${late}`)).body.items;
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ sentByShop: true, channel: 'whatsapp' });
  });

  it('drops a customer from the list as soon as they pay', async () => {
    const c = await createCustomer(owner, { name: 'Paid Prem', phone: '9876500004', contactConsent: true });
    await giveUdhaar(owner, c, 30000, { transactionDate: addDays(today, -20), dueDate: addDays(today, -3) });
    expect((await owner.get('reminders/to-send')).body.items).toHaveLength(1);
    await owner.pay({ customerId: c, amountPaise: 30000, method: 'cash' });
    expect((await owner.get('reminders/to-send')).body.items).toHaveLength(0);
  });
});

describe('Production settings', () => {
  const base = {
    NODE_ENV: 'production',
    DATABASE_URL: 'postgres://u:p@localhost/x',
    JWT_ACCESS_SECRET: 'x'.repeat(40),
    MFA_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
    COOKIE_SECURE: 'true',
    SMTP_URL: 'smtps://u:p@smtp.example.test:465',
    EMAIL_FROM: 'no-reply@example.test',
  };
  it('starts with optional values left empty, but never with a pretend sender or without email', () => {
    expect(loadConfig({ ...base, METRICS_TOKEN: '', MESSAGING_WEBHOOK_SECRET: '' }).MESSAGING_PROVIDER).toBe('none');
    expect(() => loadConfig({ ...base, MESSAGING_PROVIDER: 'mock' })).toThrow(/pretends/);
    expect(() => loadConfig({ ...base, SMTP_URL: '' })).toThrow(/SMTP_URL/);
  });
});
