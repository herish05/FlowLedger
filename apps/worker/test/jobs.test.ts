import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { createDb, type DbHandle } from '@flowledger/database';
import { MockMessagingProvider } from '@flowledger/messaging';
import { evaluatePromises, generateMonthlyStatements, requeueStale, RetryableSendError, scanReminders, sendReminder, type ReminderJobData } from '../src/jobs';
import { APP_URL, OWNER_URL } from './env';

// 26 Nov 2026, 12:00 IST — outside default quiet hours (21:00–09:00).
const NOON_IST = new Date('2026-11-26T06:30:00Z');
const NIGHT_IST = new Date('2026-11-26T17:30:00Z'); // 23:00 IST

let app: DbHandle;
let owner: DbHandle;
let provider: MockMessagingProvider;
let queued: { data: ReminderJobData; jobId: string }[];
const enqueue = async (data: ReminderJobData, jobId: string) => {
  // Mirrors BullMQ: a duplicate jobId is ignored.
  if (!queued.some((q) => q.jobId === jobId)) queued.push({ data, jobId });
};

async function fixture(opts: { dueDate: string; amount: number; consent?: boolean; phone?: string | null }) {
  const orgId = randomUUID();
  const userId = randomUUID();
  const customerId = randomUUID();
  await owner.db.execute(sql`insert into users (id, email, name, password_hash) values (${userId}, ${`${userId}@x.test`}, 'Owner', 'x')`);
  await owner.db.execute(sql`insert into organizations (id, name) values (${orgId}, 'Gupta General Store')`);
  await owner.db.execute(sql`insert into customers (id, org_id, name, phone, contact_consent, preferred_language)
    values (${customerId}, ${orgId}, 'Rahul', ${opts.phone === undefined ? '+919876543210' : opts.phone}, ${opts.consent ?? true}, 'en')`);
  await owner.db.execute(sql`insert into credit_transactions (org_id, customer_id, reference, kind, amount_paise, transaction_date, due_date, description, created_by)
    values (${orgId}, ${customerId}, ${`UDH-${randomUUID().slice(0, 8)}`}, 'udhaar', ${opts.amount}, '2026-11-01', ${opts.dueDate}, 'Grocery', ${userId})`);
  return { orgId, userId, customerId };
}

async function pay(f: { orgId: string; userId: string; customerId: string }, amount: number) {
  await owner.db.execute(sql`insert into payments (org_id, customer_id, reference, amount_paise, unapplied_paise, method, payment_date, recorded_by)
    values (${f.orgId}, ${f.customerId}, ${`PAY-${randomUUID().slice(0, 8)}`}, ${amount}, ${amount}, 'cash', '2026-11-26', ${f.userId})`);
}

async function logsFor(orgId: string) {
  const r = await owner.db.execute<{ status: string; body: string; error: string | null; attempts: number }>(
    sql`select status, body, error, attempts from notification_logs where org_id = ${orgId} order by created_at`,
  );
  return r.rows;
}

beforeAll(() => {
  app = createDb(APP_URL, { max: 3 });
  owner = createDb(OWNER_URL, { max: 2 });
});
afterAll(async () => {
  await app.close();
  await owner.close();
});
beforeEach(async () => {
  // Isolate each test: other tests' orgs must not receive reminders.
  await owner.db.execute(sql`update organizations set status = 'closed'`);
  provider = new MockMessagingProvider();
  queued = [];
});

describe('reminders', () => {
  it('sends a polite 7-day overdue reminder with live amounts', async () => {
    const f = await fixture({ dueDate: '2026-11-19', amount: 85000 });
    const scan = await scanReminders(app, provider, NOON_IST, enqueue);
    expect(scan.queued).toBe(1);
    expect(await sendReminder(app, provider, queued[0]!.data, NOON_IST)).toBe('sent');
    expect(provider.outbox).toHaveLength(1);
    expect(provider.outbox[0]!.body).toBe(
      'Hello Rahul, a payment of ₹850 is currently outstanding at Gupta General Store. Please make the payment at your convenience. Please ignore if already paid. Thank you.',
    );
    expect((await logsFor(f.orgId))[0]).toMatchObject({ status: 'sent', attempts: 1 });
  });

  it('Scenario 14: a customer who paid after the scan is not reminded', async () => {
    const f = await fixture({ dueDate: '2026-11-26', amount: 50000 });
    await scanReminders(app, provider, NOON_IST, enqueue);
    expect(queued).toHaveLength(1);
    await pay(f, 50000);
    expect(await sendReminder(app, provider, queued[0]!.data, NOON_IST)).toBe('cancelled_paid');
    expect(provider.outbox).toHaveLength(0);
    expect((await logsFor(f.orgId))[0]).toMatchObject({ status: 'cancelled', error: 'Balance already settled' });
  });

  it('Scenario 16: running the scan and the send twice produces exactly one message', async () => {
    const f = await fixture({ dueDate: '2026-11-23', amount: 1000 });
    await scanReminders(app, provider, NOON_IST, enqueue);
    await scanReminders(app, provider, NOON_IST, enqueue);
    expect(queued).toHaveLength(1);
    expect(await sendReminder(app, provider, queued[0]!.data, NOON_IST)).toBe('sent');
    expect(await sendReminder(app, provider, queued[0]!.data, NOON_IST)).toBe('already_sent');
    expect(provider.outbox).toHaveLength(1);
    expect(await logsFor(f.orgId)).toHaveLength(1);
  });

  it('Scenario 15: provider outage is logged and retried; nothing is marked sent until accepted', async () => {
    const f = await fixture({ dueDate: '2026-11-19', amount: 1000 });
    await scanReminders(app, provider, NOON_IST, enqueue);
    provider.simulateOutage();
    await expect(sendReminder(app, provider, queued[0]!.data, NOON_IST)).rejects.toBeInstanceOf(RetryableSendError);
    expect((await logsFor(f.orgId))[0]).toMatchObject({ status: 'failed', attempts: 1 });
    provider.restore();
    queued = [];
    expect(await requeueStale(app, NOON_IST, enqueue)).toBe(1);
    expect(await sendReminder(app, provider, queued[0]!.data, NOON_IST)).toBe('sent');
    expect((await logsFor(f.orgId))[0]).toMatchObject({ status: 'sent', attempts: 2 });
  });

  it('respects quiet hours, consent, missing phone and non-matching days', async () => {
    await fixture({ dueDate: '2026-11-19', amount: 1000 });
    expect((await scanReminders(app, provider, NIGHT_IST, enqueue)).skippedQuietHours).toBe(1);
    await owner.db.execute(sql`update organizations set status = 'closed'`);
    await fixture({ dueDate: '2026-11-19', amount: 1000, consent: false });
    await fixture({ dueDate: '2026-11-19', amount: 1000, phone: null });
    await fixture({ dueDate: '2026-11-20', amount: 1000 }); // 6 days overdue: no rule matches
    expect((await scanReminders(app, provider, NOON_IST, enqueue)).queued).toBe(0);
  });

  it('uses the customer’s preferred language when a template exists', async () => {
    const f = await fixture({ dueDate: '2026-11-29', amount: 25000 });
    await owner.db.execute(sql`update customers set preferred_language = 'hi' where id = ${f.customerId}`);
    await scanReminders(app, provider, NOON_IST, enqueue);
    await sendReminder(app, provider, queued[0]!.data, NOON_IST);
    expect(provider.outbox[0]!.body).toContain('नमस्ते Rahul');
    expect(provider.outbox[0]!.body).toContain('₹250');
  });
});

describe('reminders: feature pack', () => {
  it('a partial payment after the scan lowers the amount in the message', async () => {
    const f = await fixture({ dueDate: '2026-11-19', amount: 85000 });
    await scanReminders(app, provider, NOON_IST, enqueue);
    await pay(f, 35000);
    expect(await sendReminder(app, provider, queued[0]!.data, NOON_IST)).toBe('sent');
    expect(provider.outbox[0]!.body).toContain('₹500');
    expect(provider.outbox[0]!.body).not.toContain('₹850');
  });

  it('customer opt-out cancels a queued reminder and stops future scans', async () => {
    const f = await fixture({ dueDate: '2026-11-19', amount: 1000 });
    await scanReminders(app, provider, NOON_IST, enqueue);
    await owner.db.execute(sql`update customers set reminders_opted_out_at = now() where id = ${f.customerId}`);
    expect(await sendReminder(app, provider, queued[0]!.data, NOON_IST)).toBe('cancelled');
    expect((await logsFor(f.orgId))[0]).toMatchObject({ status: 'cancelled', error: 'Customer opted out of reminders' });
    queued = [];
    expect((await scanReminders(app, provider, new Date('2026-11-27T06:30:00Z'), enqueue)).queued).toBe(0);
  });

  it('uses the customer schedule over the business default and respects the minimum gap', async () => {
    const f = await fixture({ dueDate: '2026-11-16', amount: 1000 }); // 10 days overdue on 26 Nov
    expect((await scanReminders(app, provider, NOON_IST, enqueue)).queued).toBe(0); // business default: -3,0,3,7
    await owner.db.execute(sql`update customers set reminder_offsets = '{9,10}' where id = ${f.customerId}`);
    // Day 9 (25 Nov): sent. Day 10 (26 Nov): blocked by the 2-day minimum gap.
    await scanReminders(app, provider, new Date('2026-11-25T06:30:00Z'), enqueue);
    expect(await sendReminder(app, provider, queued[0]!.data, new Date('2026-11-25T06:30:00Z'))).toBe('sent');
    queued = [];
    expect((await scanReminders(app, provider, NOON_IST, enqueue)).queued).toBe(0);
  });

  it('sends by email when chosen, and Punjabi customers get the Punjabi template', async () => {
    const f = await fixture({ dueDate: '2026-11-19', amount: 85000 });
    await owner.db.execute(sql`update customers set reminder_channel = 'email', email = 'rahul@example.test', preferred_language = 'pa' where id = ${f.customerId}`);
    await scanReminders(app, provider, NOON_IST, enqueue);
    await sendReminder(app, provider, queued[0]!.data, NOON_IST);
    expect(provider.outbox[0]).toMatchObject({ channel: 'email', to: 'rahul@example.test' });
    expect(provider.outbox[0]!.body).toBe(
      'ਸਤ ਸ੍ਰੀ ਅਕਾਲ Rahul ਜੀ, Gupta General Store ਵਿੱਚ ਤੁਹਾਡਾ ₹850 ਦਾ ਭੁਗਤਾਨ ਬਾਕੀ ਹੈ। ਕਿਰਪਾ ਕਰਕੇ ਆਪਣੀ ਸਹੂਲਤ ਅਨੁਸਾਰ ਭੁਗਤਾਨ ਕਰੋ। ਜੇ ਭੁਗਤਾਨ ਹੋ ਚੁੱਕਾ ਹੈ ਤਾਂ ਕਿਰਪਾ ਕਰਕੇ ਅਣਡਿੱਠਾ ਕਰੋ। ਧੰਨਵਾਦ।',
    );
    expect((await logsFor(f.orgId))[0]).toMatchObject({ status: 'sent' });
  });
});

describe('monthly statements', () => {
  it('generates last month once per customer, with correct balances, even if run twice', async () => {
    const f = await fixture({ dueDate: '2026-11-19', amount: 85000 }); // udhaar dated 1 Nov
    await pay(f, 50000); // dated 26 Nov
    const dec2 = new Date('2026-12-02T06:30:00Z');
    expect((await generateMonthlyStatements(app, dec2)).find((o) => o.orgId === f.orgId)!.created).toBe(1);
    expect((await generateMonthlyStatements(app, dec2)).find((o) => o.orgId === f.orgId)!.created).toBe(0);
    const r = await owner.db.execute<{ period_start: string; opening_paise: string; udhaar_paise: string; payments_paise: string; closing_paise: string; generation_type: string }>(
      sql`select period_start, opening_paise, udhaar_paise, payments_paise, closing_paise, generation_type from customer_statements where org_id = ${f.orgId}`,
    );
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({ period_start: '2026-11-01', opening_paise: '0', udhaar_paise: '85000', payments_paise: '50000', closing_paise: '35000', generation_type: 'monthly' });
    // Outside the first week of the month nothing is generated.
    expect((await generateMonthlyStatements(app, new Date('2026-12-15T06:30:00Z'))).find((o) => o.orgId === f.orgId)).toBeUndefined();
  });
});

describe('promise evaluation', () => {
  it('marks a missed promise once and records a factual alert, even if the job runs twice', async () => {
    const f = await fixture({ dueDate: '2026-11-30', amount: 100000 });
    await owner.db.execute(sql`insert into payment_promises (org_id, customer_id, promised_amount_paise, promised_date, made_on_date, recorded_by)
      values (${f.orgId}, ${f.customerId}, 100000, '2026-11-25', '2026-11-20', ${f.userId})`);
    const first = await evaluatePromises(app, NOON_IST);
    expect(first.find((o) => o.orgId === f.orgId)!.changed).toEqual([expect.objectContaining({ status: 'missed' })]);
    const second = await evaluatePromises(app, NOON_IST);
    expect(second.find((o) => o.orgId === f.orgId)!.changed).toEqual([]);
    const audits = await owner.db.execute<{ summary: string }>(sql`select summary from audit_logs where org_id = ${f.orgId} and action = 'promise.missed'`);
    expect(audits.rows).toHaveLength(1);
    expect(audits.rows[0]!.summary).toBe('Payment promise of ₹1,000 due 25 Nov 2026 was not paid');
  });
});
