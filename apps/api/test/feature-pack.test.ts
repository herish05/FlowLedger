/**
 * Shopkeeper feature pack: QR acknowledgement, smart credit limits, reminders, monthly statements and
 * voice entry. Numbered comments refer to the required test scenarios in the feature brief.
 */
import { createHmac, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { sql } from 'drizzle-orm';
import { addDays, localDateInZone } from '@flowledger/domain';
import { addStaff, createCustomer, createTestContext, giveUdhaar, registerOwner, TEST_WEBHOOK_SECRET, type Client, type TestContext } from './helpers';

let t: TestContext;
let owner: Client;
let http: ReturnType<typeof request>;
const today = localDateInZone(new Date(), 'Asia/Kolkata');

beforeAll(async () => {
  t = await createTestContext();
  owner = await registerOwner(t.app, 'Pack');
  http = request(t.app.getHttpServer());
});
afterAll(() => t.close());

/** Test-only time travel: the immutability triggers forbid changing expiry, so bypass them for this one statement. */
async function asTestSetup(statement: ReturnType<typeof sql>) {
  await t.ownerDb.db.transaction(async (tx) => {
    await tx.execute(sql`set local session_replication_role = replica`);
    await tx.execute(statement);
  });
}

const tokenOf = (url: string) => url.split(/\/(?:ack|s)\//)[1]!;
const ackPost = (token: string, body: object) => http.post(`/api/v1/public/ack/${token}`).set('X-Requested-With', 'flowledger').send(body);

describe('QR acknowledgement', () => {
  it('1. the counter QR encodes the secure link; scanning shows the entry; the customer confirms', async () => {
    const c = await createCustomer(owner, { name: 'QR Customer' });
    await owner.put(`customers/${c}/credit-limits`, { creditLimitPaise: null, maxOverdueDays: null, maxOpenEntries: null, paymentTermsDays: 15 }).expect(200);
    const e = await giveUdhaar(owner, c, 85000);
    const link = await owner.post(`udhaar/${e.entry.id}/ack/link`).expect(201);
    expect(link.body.qrSvgDataUrl).toMatch(/^data:image\/svg\+xml;base64,/);
    const svg = Buffer.from(link.body.qrSvgDataUrl.split(',')[1], 'base64').toString('utf8');
    expect(svg).toContain('<svg');
    const token = tokenOf(link.body.url);
    const view = await http.get(`/api/v1/public/ack/${token}`).expect(200);
    expect(view.body).toMatchObject({ amountPaise: 85000, paymentTermsDays: 15, ackStatus: 'pending', actionAvailable: true });
    expect(Date.parse(view.body.recordedAt)).toBeGreaterThan(Date.now() - 60_000);
    // Viewing never acknowledges anything.
    expect((await owner.get(`udhaar/${e.entry.id}`)).body.ackStatus).toBe('pending');
    await ackPost(token, { action: 'confirm' }).expect(200);
    expect((await owner.get(`udhaar/${e.entry.id}`)).body).toMatchObject({ ackStatus: 'acknowledged', ackMethod: 'link' });
  });

  it('2+3. expired and replayed (concurrent) submissions are rejected safely', async () => {
    const c = await createCustomer(owner, { name: 'Ack Customer One' });
    const e = await giveUdhaar(owner, c, 1000);
    const token = tokenOf((await owner.post(`udhaar/${e.entry.id}/ack/link`).expect(201)).body.url);
    const results = await Promise.all(Array.from({ length: 5 }, () => ackPost(token, { action: 'confirm' })));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 410)).toHaveLength(4);
    const audits = await owner.get(`audit?entityId=${e.entry.id}`).expect(200);
    expect(audits.body.items.filter((a: { action: string }) => a.action === 'ack.confirmed')).toHaveLength(1);

    const e2 = await giveUdhaar(owner, c, 1000);
    const t2 = tokenOf((await owner.post(`udhaar/${e2.entry.id}/ack/link`).expect(201)).body.url);
    await t.ownerDb.db.execute(sql`update credit_acknowledgements set expires_at = now() - interval '1 minute' where credit_transaction_id = ${e2.entry.id}`);
    expect((await ackPost(t2, { action: 'confirm' })).body.error.code).toBe('LINK_EXPIRED');
  });

  it('revocation kills a QR that was shown to the wrong person; a new one can be issued', async () => {
    const c = await createCustomer(owner, { name: 'Ack Customer Two' });
    const e = await giveUdhaar(owner, c, 1000);
    const token = tokenOf((await owner.post(`udhaar/${e.entry.id}/ack/link`).expect(201)).body.url);
    expect((await owner.post(`udhaar/${e.entry.id}/ack/revoke`).expect(200)).body.revoked).toBe(1);
    expect((await http.get(`/api/v1/public/ack/${token}`)).status).toBe(410);
    const fresh = tokenOf((await owner.post(`udhaar/${e.entry.id}/ack/link`).expect(201)).body.url);
    await ackPost(fresh, { action: 'confirm' }).expect(200);
    // History shows every attempt (newest first) and never exposes tokens.
    const history = await owner.get(`udhaar/${e.entry.id}/ack`).expect(200);
    expect(history.body.map((h: { status: string; action: string | null }) => [h.status, h.action])).toEqual([
      ['used', 'confirm'],
      ['revoked', null],
    ]);
    expect(JSON.stringify(history.body)).not.toContain(fresh);
    expect(JSON.stringify(history.body)).not.toMatch(/token|otp_?hash/i);
  });

  it('4. clarification is its own status, never acknowledgement; the customer can still confirm later', async () => {
    const c = await createCustomer(owner, { name: 'Ack Customer Three' });
    const e = await giveUdhaar(owner, c, 2000);
    const token = tokenOf((await owner.post(`udhaar/${e.entry.id}/ack/link`).expect(201)).body.url);
    const r = await ackPost(token, { action: 'clarify', message: 'Which bill is this?' }).expect(200);
    expect(r.body.ackStatus).toBe('clarification_requested');
    const view = await http.get(`/api/v1/public/ack/${token}`).expect(200);
    expect(view.body).toMatchObject({ ackStatus: 'clarification_requested', actionAvailable: true });
    const dash = await owner.get('dashboard').expect(200);
    expect(dash.body.openDisputes).toBeGreaterThan(0);
    const d = (await owner.get(`disputes?customerId=${c}`).expect(200)).body.items[0];
    await owner.post(`disputes/${d.id}/resolve`, { resolution: 'upheld', note: 'Bill photo shared on WhatsApp' }).expect(200);
    await ackPost(token, { action: 'confirm' }).expect(200);
  });
});

describe('Smart credit limits', () => {
  it('9. shows utilisation levels before saving (₹4,200 of ₹5,000 = 84%, approaching)', async () => {
    const c = await createCustomer(owner, { name: 'Limit Customer' });
    await owner.put(`customers/${c}/credit-limits`, { creditLimitPaise: 500000, maxOverdueDays: null, maxOpenEntries: null }).expect(200);
    await giveUdhaar(owner, c, 420000);
    const ov = await owner.get(`customers/${c}/credit`).expect(200);
    expect(ov.body).toMatchObject({
      creditLimitPaise: 500000,
      outstandingPaise: 420000,
      utilization: { level: 'approaching', percent: 84, availableCreditPaise: 80000 },
      thresholds: { warnPct: 70, nearPct: 90 },
      oldestOutstanding: { openPaise: 420000, daysOutstanding: 0 },
    });
    const check = await owner.get(`udhaar/credit-check?customerId=${c}&amountPaise=40000`).expect(200);
    expect(check.body).toMatchObject({ decision: 'allow', utilization: { level: 'approaching' }, projectedUtilization: { level: 'near', percent: 92 } });
    // Thresholds are configurable per business.
    await owner.patch('', { creditWarnPct: 85, creditNearPct: 95 }).expect(200);
    expect((await owner.get(`customers/${c}/credit`)).body.utilization.level).toBe('normal');
    expect((await owner.patch('', { creditWarnPct: 95, creditNearPct: 90 })).status).toBe(400);
    await owner.patch('', { creditWarnPct: 70, creditNearPct: 90 }).expect(200);
  });

  it('10. an override is refused when the customer does not allow overrides, even for a manager', async () => {
    const org = await registerOwner(t.app, 'NoOverride');
    await org.patch('', { creditPolicyMode: 'require_override' }).expect(200);
    const manager = await addStaff(t.app, org, 'manager');
    const c = await createCustomer(org);
    await org.put(`customers/${c}/credit-limits`, { creditLimitPaise: 100000, maxOverdueDays: null, maxOpenEntries: null, allowLimitOverride: false }).expect(200);
    const res = await manager.post('udhaar', { customerId: c, amountPaise: 150000, description: 'TV', overrideReason: 'Regular customer' });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('CREDIT_LIMIT_BLOCKED');
    expect(res.body.error.details.canOverride).toBe(false);
    // Switching credit off entirely needs an override where allowed.
    const c2 = await createCustomer(org);
    await org.put(`customers/${c2}/credit-limits`, { creditLimitPaise: null, maxOverdueDays: null, maxOpenEntries: null, creditEnabled: false }).expect(200);
    const off = await manager.post('udhaar', { customerId: c2, amountPaise: 100, description: 'x' });
    expect(off.status).toBe(422);
    expect(off.body.error.details.violations[0].code).toBe('credit_disabled');
    await manager.post('udhaar', { customerId: c2, amountPaise: 100, description: 'x', overrideReason: 'Owner approved by phone' }).expect(201);
    const ov = await org.get(`customers/${c2}/credit`).expect(200);
    expect(ov.body.recentOverrides[0]).toMatchObject({ mode: 'override', reason: 'Owner approved by phone' });
  });

  it('11. concurrent entries cannot slip past a blocking limit', async () => {
    const org = await registerOwner(t.app, 'Race');
    await org.patch('', { creditPolicyMode: 'block' }).expect(200);
    const c = await createCustomer(org);
    await org.put(`customers/${c}/credit-limits`, { creditLimitPaise: 100000, maxOverdueDays: null, maxOpenEntries: null }).expect(200);
    const results = await Promise.all(Array.from({ length: 6 }, () => org.post('udhaar', { customerId: c, amountPaise: 30000, description: 'Rush hour' })));
    expect(results.filter((r) => r.status === 201)).toHaveLength(3);
    expect(results.filter((r) => r.status === 422)).toHaveLength(3);
    expect((await org.get(`customers/${c}`)).body.balancePaise).toBe(90000);
  });
});

describe('Reminders', () => {
  async function queuedReminder(customerId: string, orgId: string) {
    await t.ownerDb.db.execute(sql`insert into notification_logs (org_id, customer_id, channel, template_key, dedupe_key, body)
      values (${orgId}, ${customerId}, 'sms', 'reminder.overdue', ${`reminder:${customerId}:${randomUUID()}`}, 'pending')`);
  }

  it('5+6. upcoming reminders follow the live balance; full payment cancels anything queued', async () => {
    const c = await createCustomer(owner, { name: 'Remind Me', phone: '9876500001', contactConsent: true });
    await giveUdhaar(owner, c, 100000, { dueDate: addDays(today, 3) });
    const up = await owner.get('reminders/upcoming?days=7').expect(200);
    const mine = up.body.items.filter((i: { customerId: string }) => i.customerId === c);
    expect(mine.map((i: { date: string; ruleKey: string }) => [i.date, i.ruleKey])).toEqual([
      [today, 'before_due_3'],
      [addDays(today, 3), 'on_due'],
      [addDays(today, 6), 'overdue_3'],
    ]);
    await owner.pay({ customerId: c, amountPaise: 40000, method: 'cash' }).expect(201);
    const after = (await owner.get('reminders/upcoming?days=7').expect(200)).body.items.find((i: { customerId: string }) => i.customerId === c);
    expect(after.dueAmountPaise).toBe(60000);

    await queuedReminder(c, owner.orgId);
    await owner.pay({ customerId: c, amountPaise: 60000, method: 'upi' }).expect(201);
    const hist = await owner.get(`reminders?customerId=${c}`).expect(200);
    expect(hist.body.items[0]).toMatchObject({ status: 'cancelled', error: 'Balance settled before sending' });
    expect((await owner.get('reminders/upcoming?days=7')).body.items.some((i: { customerId: string }) => i.customerId === c)).toBe(false);
  });

  it('8. customer opt-out cancels pending reminders and removes them from the schedule', async () => {
    const c = await createCustomer(owner, { name: 'Opt Out', phone: '9876500002', contactConsent: true });
    await giveUdhaar(owner, c, 5000, { dueDate: today });
    await queuedReminder(c, owner.orgId);
    const d = await owner.put(`customers/${c}/reminder-settings`, { optedOut: true }).expect(200);
    expect(d.body.remindersOptedOut).toBe(true);
    expect((await owner.get(`reminders?customerId=${c}`)).body.items[0]).toMatchObject({ status: 'cancelled', error: 'Customer opted out of reminders' });
    expect((await owner.get('reminders/upcoming')).body.items.some((i: { customerId: string }) => i.customerId === c)).toBe(false);
    const audit = await owner.get(`audit?entityId=${c}`).expect(200);
    expect(audit.body.items[0].action).toBe('customer.reminders_opted_out');
  });

  it('customer schedule overrides the business default; email needs an address', async () => {
    const c = await createCustomer(owner, { name: 'Custom Schedule', phone: '9876500003', contactConsent: true });
    await giveUdhaar(owner, c, 5000, { dueDate: addDays(today, 1) });
    expect((await owner.put(`customers/${c}/reminder-settings`, { reminderChannel: 'email' })).status).toBe(400);
    await owner.put(`customers/${c}/reminder-settings`, { reminderOffsets: [1, 0], reminderChannel: 'email', email: 'cs@example.test' }).expect(200);
    const mine = (await owner.get('reminders/upcoming?days=5')).body.items.filter((i: { customerId: string }) => i.customerId === c);
    expect(mine.map((i: { ruleKey: string; channel: string }) => [i.ruleKey, i.channel])).toEqual([['on_due', 'email']]);
    // Minimum gap of 2 days drops the "1 day overdue" reminder right after the due-date one.
  });

  it('pausing all reminders cancels pending ones; staff can cancel and retry individual ones', async () => {
    const org = await registerOwner(t.app, 'Pause');
    const c = await createCustomer(org, { phone: '9876500004', contactConsent: true });
    await queuedReminder(c, org.orgId);
    const r = await org.post('reminders/pause').expect(200);
    expect(r.body).toEqual({ remindersEnabled: false, cancelled: 1 });
    expect((await org.get('reminders/upcoming')).body.remindersEnabled).toBe(false);
    await org.post('reminders/resume').expect(200);
    const log = (await org.get('reminders')).body.items[0];
    expect((await org.post(`reminders/${log.id}/retry`)).status).toBe(409); // cancelled, not failed
    await t.ownerDb.db.execute(sql`update notification_logs set status = 'failed', error = 'provider down' where id = ${log.id}`);
    expect((await org.post(`reminders/${log.id}/retry`).expect(200)).body.status).toBe('queued');
    expect((await org.post(`reminders/${log.id}/cancel`).expect(200)).body.status).toBe('cancelled');
    const cashier = await addStaff(t.app, org, 'cashier');
    expect((await cashier.post('reminders/pause')).status).toBe(403);
  });

  it('delivery webhooks are signature-verified, time-boxed and idempotent', async () => {
    const c = await createCustomer(owner, { name: 'Webhook Customer', phone: '9876500005', contactConsent: true });
    const msgId = `mock-${randomUUID()}`;
    await t.ownerDb.db.execute(sql`insert into notification_logs (org_id, customer_id, channel, template_key, dedupe_key, body, status, provider, provider_message_id, sent_at)
      values (${owner.orgId}, ${c}, 'sms', 'reminder.overdue', ${`reminder:${c}:x`}, 'hi', 'sent', 'mock', ${msgId}, now())`);
    const body = JSON.stringify({ providerMessageId: msgId, status: 'delivered' });
    const sign = (ts: number, b: string, secret = TEST_WEBHOOK_SECRET) => createHmac('sha256', secret).update(`${ts}.${b}`).digest('hex');
    const send = (ts: number, sig: string, b = body) =>
      http.post('/api/v1/public/webhooks/messaging/mock').set('Content-Type', 'application/json').set('X-FlowLedger-Timestamp', String(ts)).set('X-FlowLedger-Signature', sig).send(b);
    const now = Math.floor(Date.now() / 1000);
    expect((await send(now, sign(now, body, 'wrong-secret-wrong-secret-wrong-secret'))).status).toBe(401);
    expect((await send(now - 3600, sign(now - 3600, body))).status).toBe(401);
    expect((await send(now, sign(now, body), body.replace('delivered', 'failed'))).status).toBe(401); // body tampered
    expect((await send(now, sign(now, body)).expect(200)).body).toEqual({ ok: true, updated: true });
    expect((await send(now, sign(now, body)).expect(200)).body).toEqual({ ok: true, updated: false });
    expect((await owner.get(`reminders?customerId=${c}`)).body.items[0]).toMatchObject({ status: 'delivered' });
  });
});

describe('Monthly statements', () => {
  it('12+13. statement for a period: opening, credit, payments, adjustments and closing match the ledger; PDF renders', async () => {
    const c = await createCustomer(owner, { name: 'सुनीता देवी', openingBalancePaise: 50000, openingBalanceDate: '2026-10-15' });
    await giveUdhaar(owner, c, 85000, { transactionDate: '2026-11-01' });
    await owner.pay({ customerId: c, amountPaise: 50000, method: 'cash', paymentDate: '2026-11-05' }).expect(201);
    const wrong = await giveUdhaar(owner, c, 40000, { transactionDate: '2026-11-09' });
    await owner.pay({ customerId: c, amountPaise: 70000, method: 'upi', paymentDate: '2026-11-15' }).expect(201);
    await owner.post(`udhaar/${wrong.entry.id}/correct`, { reason: 'Goods returned', replacement: { amountPaise: 40000, description: 'Re-entered' } }).expect(201);

    // The correction (reversal) is posted on the day it is made, so the period runs to today.
    const s = await owner.post(`customers/${c}/statements`, { periodStart: '2026-11-01', periodEnd: today }).expect(201);
    expect(s.body).toMatchObject({
      openingPaise: 50000,
      udhaarPaise: 85000 + 40000 + 40000,
      paymentsPaise: 120000,
      adjustmentsPaise: 40000,
      closingPaise: 55000,
      generationType: 'manual',
      matchesCurrentLedger: true,
    });
    expect(s.body.statementNumber).toMatch(/^STM-/);
    expect(s.body.rows.at(-1).balancePaise).toBe(55000);
    const pdf = await owner.agent.get(`/api/v1/orgs/${owner.orgId}/statements/${s.body.id}/pdf`).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');

    // Back-dating into the period is detected: the stored statement no longer matches the ledger.
    await giveUdhaar(owner, c, 1000, { transactionDate: addDays(today, -1) });
    expect((await owner.get(`statements/${s.body.id}`)).body.matchesCurrentLedger).toBe(false);
    expect((await owner.post(`customers/${c}/statements`, { periodStart: '2026-11-01', periodEnd: addDays(today, 1) })).status).toBe(400);
  });

  it('14. a statement link opens only that statement; customers can query it; links expire and can be revoked', async () => {
    const a = await createCustomer(owner, { name: 'Statement A', phone: '9876500006', contactConsent: true });
    const b = await createCustomer(owner, { name: 'Statement B' });
    const ea = await giveUdhaar(owner, a, 3000);
    const eb = await giveUdhaar(owner, b, 7000);
    const sa = (await owner.post(`customers/${a}/statements`, { periodStart: addDays(today, -1), periodEnd: today }).expect(201)).body;
    const share = await owner.post(`statements/${sa.id}/share`, { channel: 'sms' }).expect(201);
    expect(share.body.sent).toMatchObject({ channel: 'sms', status: 'sent' });
    expect(t.messaging.outbox.at(-1)!.body).toContain(share.body.url);
    const tok = tokenOf(share.body.url);
    const view = await http.get(`/api/v1/public/statements/${tok}`).expect(200);
    expect(view.body).toMatchObject({ customerName: 'Statement A', closingPaise: 3000, openQueryEntryIds: [], generalQueryOpen: false });
    expect(JSON.stringify(view.body)).not.toContain('Statement B');
    // B's entry cannot be disputed through A's statement link.
    const q = (body: object) => http.post(`/api/v1/public/statements/${tok}/query`).set('X-Requested-With', 'flowledger').send(body);
    expect((await q({ kind: 'dispute', creditTransactionId: eb.entry.id, reason: 'incorrect_amount', message: 'not mine' })).status).toBe(400);
    await q({ kind: 'dispute', creditTransactionId: ea.entry.id, reason: 'incorrect_amount', message: 'It was ₹2,000' }).expect(200);
    await q({ kind: 'clarify', message: 'Please share the bills' }).expect(200);
    // The customer's page now shows what is already being looked at.
    expect((await http.get(`/api/v1/public/statements/${tok}`)).body).toMatchObject({ openQueryEntryIds: [ea.entry.id], generalQueryOpen: true });
    const disputes = (await owner.get(`disputes?customerId=${a}`).expect(200)).body.items;
    expect(disputes.map((d: { statementNumber: string; reason: string }) => [d.statementNumber, d.reason]).sort()).toEqual(
      [[sa.statementNumber, 'clarification_requested'], [sa.statementNumber, 'incorrect_amount']].sort(),
    );
    expect((await owner.get(`udhaar/${ea.entry.id}`)).body.ackStatus).toBe('disputed');
    // A whole-statement query cannot be "corrected" (only specific entries can).
    const general = disputes.find((d: { creditTransactionId: string | null }) => d.creditTransactionId === null);
    expect((await owner.post(`disputes/${general.id}/resolve`, { resolution: 'corrected', note: 'n/a' })).status).toBe(409);

    expect((await http.get(`/api/v1/public/statements/${tok.slice(0, -2)}xx`)).status).toBe(404);
    await owner.post(`statements/${sa.id}/revoke-links`).expect(200);
    expect((await http.get(`/api/v1/public/statements/${tok}`)).status).toBe(410);
    const t2 = tokenOf((await owner.post(`statements/${sa.id}/share`, { channel: 'link', expiresInDays: 1 }).expect(201)).body.url);
    await asTestSetup(sql`update statement_access_tokens set expires_at = now() - interval '1 second' where token_hash = encode(sha256(${t2}::bytea), 'hex')`);
    expect((await http.get(`/api/v1/public/statements/${t2}`)).status).toBe(410);
    // Sending needs consent and a contact.
    expect((await owner.post(`statements/${sa.id}/share`, { channel: 'email' })).status).toBe(400);
  });
});

describe('Voice entry', () => {
  let rahulSharma: string;
  beforeAll(async () => {
    rahulSharma = await createCustomer(owner, { name: 'Rahul Sharma' });
    await createCustomer(owner, { name: 'Harpreet Kaur' });
  });
  const countUdhaar = async () => (await owner.get('udhaar?pageSize=1')).body.total as number;

  it('15. Punjabi command → reviewable draft with the customer selected; nothing is recorded yet (19)', async () => {
    const before = await countUdhaar();
    const d = await owner.post('voice/parse', { transcript: 'ਰਾਹੁਲ ਸ਼ਰਮਾ ਦੇ ਖਾਤੇ ਵਿੱਚ 850 ਰੁਪਏ ਦਾ ਉਧਾਰ ਪਾ ਦੇ', language: 'pa-IN' }).expect(201);
    expect(d.body.status).toBe('draft');
    expect(d.body.draft).toMatchObject({ amountPaise: 85000, transactionType: 'credit', selectedCustomerId: rahulSharma, requiresCustomerSelection: false, confidence: 'high' });
    expect(await countUdhaar()).toBe(before);
    const ok = await owner.post(`voice/${d.body.id}/confirm`, { customerId: rahulSharma, amountPaise: 85000, description: 'Grocery purchase' }).expect(201);
    expect(ok.body).toMatchObject({ replayed: false, entry: { amountPaise: 85000, customerId: rahulSharma, ackStatus: 'pending' } });
    expect(ok.body.entry.notes).toContain('Voice entry (pa-IN)');
    expect(await countUdhaar()).toBe(before + 1);
  });

  it('16+17. Hindi command with a name shared by two customers requires a manual choice', async () => {
    await createCustomer(owner, { name: 'Rahul Verma' });
    const d = await owner.post('voice/parse', { transcript: 'राहुल के खाते में 850 रुपये का उधार जोड़ दो', language: 'hi-IN' }).expect(201);
    expect(d.body.draft.requiresCustomerSelection).toBe(true);
    expect(d.body.draft.selectedCustomerId).toBeNull();
    expect(d.body.draft.customerMatches.map((m: { name: string }) => m.name)).toEqual(expect.arrayContaining(['Rahul Sharma', 'Rahul Verma']));
    expect(d.body.draft.prompts[0]).toMatch(/Choose the right customer/);
  });

  it('18. ambiguous amounts are not guessed', async () => {
    const d = await owner.post('voice/parse', { transcript: 'Rahul Sharma de khate 850 300 udhaar', language: 'pa-IN' }).expect(201);
    expect(d.body.draft).toMatchObject({ amountPaise: null, amountCandidates: [85000, 30000], confidence: 'low' });
    expect(d.body.draft.prompts).toContain('More than one amount was heard. Pick the right one.');
  });

  it('20. confirming the same draft twice (even concurrently) records one entry', async () => {
    const before = await countUdhaar();
    const d = await owner.post('voice/parse', { transcript: "Add 500 rupees credit to Rahul Sharma's account", language: 'en-IN' }).expect(201);
    const body = { customerId: rahulSharma, amountPaise: 50000, description: 'Udhaar' };
    const results = await Promise.all([1, 2, 3].map(() => owner.post(`voice/${d.body.id}/confirm`, body)));
    expect(results.every((r) => r.status === 201)).toBe(true);
    expect(results.filter((r) => r.body.replayed === false)).toHaveLength(1);
    expect(new Set(results.map((r) => r.body.entry.id)).size).toBe(1);
    expect(await countUdhaar()).toBe(before + 1);
  });

  it('19. cancelled, expired, payment-type and other users’ drafts never post', async () => {
    const before = await countUdhaar();
    const body = { customerId: rahulSharma, amountPaise: 100, description: 'x' };
    const d1 = await owner.post('voice/parse', { transcript: 'Rahul Sharma de khate 100 udhaar', language: 'pa-IN' }).expect(201);
    await owner.post(`voice/${d1.body.id}/cancel`).expect(200);
    expect((await owner.post(`voice/${d1.body.id}/confirm`, body)).status).toBe(410);
    const d2 = await owner.post('voice/parse', { transcript: 'Rahul Sharma de khate 100 udhaar', language: 'pa-IN' }).expect(201);
    await asTestSetup(sql`update voice_entry_sessions set expires_at = now() - interval '1 second' where id = ${d2.body.id}`);
    expect((await owner.post(`voice/${d2.body.id}/confirm`, body)).status).toBe(410);
    const d3 = await owner.post('voice/parse', { transcript: 'Rahul Sharma ne 100 rupaye jama kiye', language: 'hi-IN' }).expect(201);
    expect(d3.body.draft.transactionType).toBe('payment');
    expect((await owner.post(`voice/${d3.body.id}/confirm`, body)).status).toBe(422);
    const cashier = await addStaff(t.app, owner, 'cashier');
    const d4 = await owner.post('voice/parse', { transcript: 'Rahul Sharma de khate 100 udhaar', language: 'pa-IN' }).expect(201);
    expect((await cashier.post(`voice/${d4.body.id}/confirm`, body)).status).toBe(404);
    expect(await countUdhaar()).toBe(before);
  });

  it('confirmation still goes through credit limits (voice is not a bypass)', async () => {
    const org = await registerOwner(t.app, 'VoiceLimit');
    await org.patch('', { creditPolicyMode: 'block' }).expect(200);
    const c = await createCustomer(org, { name: 'Simran' });
    await org.put(`customers/${c}/credit-limits`, { creditLimitPaise: 10000, maxOverdueDays: null, maxOpenEntries: null }).expect(200);
    const d = await org.post('voice/parse', { transcript: 'Simran de khate 500 rupaye udhaar', language: 'pa-IN' }).expect(201);
    expect((await org.post(`voice/${d.body.id}/confirm`, { customerId: c, amountPaise: 50000, description: 'x' })).status).toBe(422);
    expect((await org.get(`voice/${d.body.id}`)).body.status).toBe('draft');
  });

  it('server transcription: audio is accepted in memory, odd formats rejected', async () => {
    const r = await owner.agent
      .post(`/api/v1/orgs/${owner.orgId}/voice/transcribe?language=hi-IN`)
      .set('X-Requested-With', 'flowledger')
      .set('Content-Type', 'audio/webm')
      .send(Buffer.from('राहुल के खाते में 850 रुपये उधार'))
      .expect(200);
    expect(r.body).toEqual({ transcript: 'राहुल के खाते में 850 रुपये उधार', provider: 'mock' });
    const bad = await owner.agent
      .post(`/api/v1/orgs/${owner.orgId}/voice/transcribe?language=hi-IN`)
      .set('X-Requested-With', 'flowledger')
      .set('Content-Type', 'audio/x-unknown')
      .send(Buffer.from('x'));
    expect(bad.status).toBe(415);
  });
});

describe('21. cross-tenant isolation for the new features', () => {
  it('another business cannot see statements, voice drafts, credit or reminders', async () => {
    const other = await registerOwner(t.app, 'Intruder');
    const c = await createCustomer(owner, { name: 'Private' });
    await giveUdhaar(owner, c, 1000);
    const s = (await owner.post(`customers/${c}/statements`, { periodStart: today, periodEnd: today }).expect(201)).body;
    const d = (await owner.post('voice/parse', { transcript: 'Private de khate 10 udhaar', language: 'pa-IN' }).expect(201)).body;
    expect((await other.get(`statements/${s.id}`)).status).toBe(404);
    expect((await other.get(`customers/${c}/credit`)).status).toBe(404);
    expect((await other.post(`customers/${c}/statements`, { periodStart: today, periodEnd: today })).status).toBe(404);
    expect((await other.post(`voice/${d.id}/confirm`, { customerId: c, amountPaise: 100, description: 'x' })).status).toBe(404);
    expect((await other.get('statements')).body.total).toBe(0);
    // Voice parsing in the other business never matches this business's customers.
    const od = (await other.post('voice/parse', { transcript: 'Private de khate 10 udhaar', language: 'pa-IN' }).expect(201)).body;
    expect(od.draft.customerMatches).toEqual([]);
  });
});
