import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { addDays, localDateInZone } from '@flowledger/domain';
import { ASSISTANT_LLM, type AssistantLlm, type AssistantLlmHolder } from '../src/modules/assistant/llm';
import { addStaff, createCustomer, createTestContext, giveUdhaar, registerOwner, type Client, type TestContext } from './helpers';

let t: TestContext;
let owner: Client;
let holder: AssistantLlmHolder;
const today = localDateInZone(new Date(), 'Asia/Kolkata');
const ask = (c: Client, question: string) => c.post('assistant/ask', { question });

let meena: string;
let jaspal: string;

beforeAll(async () => {
  t = await createTestContext();
  holder = t.app.get(ASSISTANT_LLM);
  owner = await registerOwner(t.app, 'Assist');
  meena = await createCustomer(owner, { name: 'Meena Kumari', phone: '9876511111', contactConsent: true });
  jaspal = await createCustomer(owner, { name: 'Jaspal Singh' });
  // Meena: ₹12,000 overdue 40 days, then pays ₹2,000 → owes ₹10,000. Promises ₹3,000 today.
  await giveUdhaar(owner, meena, 1_200_000, { transactionDate: addDays(today, -50), dueDate: addDays(today, -40) });
  await owner.pay({ customerId: meena, amountPaise: 200_000, method: 'upi' }).expect(201);
  await owner.post('promises', { customerId: meena, promisedAmountPaise: 300_000, promisedDate: today }).expect(201);
  // Jaspal: ₹4,500 due in 3 days.
  await giveUdhaar(owner, jaspal, 450_000, { dueDate: addDays(today, 3) });
  // A supplier bill due in 5 days.
  const s = await owner.post('suppliers', { name: 'Verka Dairy' }).expect(201);
  await owner.post('payables/bills', { supplierId: s.body.id, amountPaise: 800_000, description: 'Milk', dueDate: addDays(today, 5) }).expect(201);
});
afterEach(() => {
  holder.current = null;
});
afterAll(() => t.close());

describe('Deterministic answers to the master-prompt questions', () => {
  it('How much money do customers owe me?', async () => {
    const r = await ask(owner, 'How much money do customers owe me?').expect(200);
    expect(r.body).toMatchObject({ mode: 'deterministic', intent: 'receivables', notice: null });
    expect(r.body.answer).toContain('₹14,500.00');
    expect(r.body.answer).toContain('₹10,000.00 is overdue');
    expect(r.body.toolsUsed).toEqual([{ name: 'receivables_summary', input: {} }]);
  });

  it('Which customers have overdue balances?', async () => {
    const r = await ask(owner, 'Which customers have overdue balances?').expect(200);
    expect(r.body.intent).toBe('overdue');
    expect(r.body.answer).toMatch(/Meena Kumari: ₹10,000\.00 overdue \(40 days\)/);
    expect(r.body.answer).not.toContain('Jaspal');
  });

  it('Which payment commitments are due today?', async () => {
    const r = await ask(owner, 'Which payment commitments are due today?').expect(200);
    expect(r.body.answer).toMatch(/Due today:\nMeena Kumari: ₹3,000\.00/);
  });

  it('How much cash may I receive next week? (labelled as expected, overdue excluded)', async () => {
    const r = await ask(owner, 'How much cash may I receive next week?').expect(200);
    expect(r.body.intent).toBe('expected_collections');
    expect(r.body.answer).toMatch(/expected, not received/);
    expect(r.body.answer).toContain('₹10,000.00 that is already overdue is not counted');
    expect(r.body.toolsUsed[0]).toEqual({ name: 'expected_collections', input: { days: 7 } });
  });

  it('Which customers have the highest outstanding balances?', async () => {
    const r = await ask(owner, 'Which customers have the highest outstanding balances?').expect(200);
    expect(r.body.answer).toMatch(/1\. Meena Kumari: ₹10,000\.00 \(69%/);
    expect(r.body.answer).toMatch(/2\. Jaspal Singh: ₹4,500\.00/);
  });

  it('How much money did I collect this month?', async () => {
    const r = await ask(owner, 'How much money did I collect this month?').expect(200);
    expect(r.body.answer).toBe('You collected ₹2,000.00 this month from 1 payment (UPI ₹2,000.00).');
  });

  it('Which supplier payments are approaching?', async () => {
    const r = await ask(owner, 'Which supplier payments are approaching?').expect(200);
    expect(r.body.answer).toMatch(/You owe suppliers ₹8,000\.00 in total\. ₹0\.00 is overdue and ₹8,000\.00 falls due in the next 14 days\./);
    expect(r.body.answer).toContain('Verka Dairy');
  });

  it('Why is my cash balance decreasing?', async () => {
    const r = await ask(owner, 'Why is my cash balance decreasing?').expect(200);
    expect(r.body.intent).toBe('cash_trend');
    expect(r.body.answer).toMatch(/In the last 30 days ₹2,000\.00 came in/);
  });

  it('answers about a named customer, in Hindi script too', async () => {
    const r = await ask(owner, 'How much does Jaspal owe?').expect(200);
    expect(r.body).toMatchObject({ intent: 'customer' });
    expect(r.body.answer).toMatch(/^Jaspal Singh owes ₹4,500\.00\. No payment has been recorded yet\./);
    const hi = await ask(owner, 'मीना कुमारी का बकाया कितना है?').expect(200);
    expect(hi.body.answer).toMatch(/^Meena Kumari owes ₹10,000\.00\. ₹10,000\.00 of it is overdue\./);
  });

  it('offers suggestions when the question is out of scope', async () => {
    const r = await ask(owner, 'What will the weather be tomorrow in Ludhiana?').expect(200);
    expect(r.body.intent).toBe('unknown');
    expect(r.body.suggestions).toHaveLength(8);
  });
});

describe('AI wording is optional and guarded', () => {
  it('uses the AI answer when every amount matches a tool result; the AI only gets the caller’s permitted read-only tools', async () => {
    let offered: string[] = [];
    holder.current = {
      name: 'stub',
      async answer(_q, tools, runTool) {
        offered = tools.map((x) => x.name);
        const result = await runTool('receivables_summary', {});
        return { text: `Your customers owe ₹14,500 in total; ₹10,000.00 is overdue.`, calls: [{ name: 'receivables_summary', input: {}, result }] };
      },
    } satisfies AssistantLlm;
    const r = await ask(owner, 'How much money do customers owe me?').expect(200);
    expect(r.body).toMatchObject({ mode: 'llm', notice: null, answer: 'Your customers owe ₹14,500 in total; ₹10,000.00 is overdue.' });
    expect(offered).toEqual(expect.arrayContaining(['receivables_summary', 'customer_balance', 'supplier_dues']));
    expect(offered.every((n) => !/create|record|update|delete|send|pay/.test(n))).toBe(true);
  });

  it('discards an AI answer containing an invented amount and shows the calculated one', async () => {
    holder.current = {
      name: 'stub',
      async answer(_q, _tools, runTool) {
        const result = await runTool('receivables_summary', {});
        return { text: 'Customers owe you ₹99,999 — great month!', calls: [{ name: 'receivables_summary', input: {}, result }] };
      },
    };
    const r = await ask(owner, 'How much money do customers owe me?').expect(200);
    expect(r.body.mode).toBe('deterministic');
    expect(r.body.notice).toMatch(/could not verify/);
    expect(r.body.answer).toContain('₹14,500.00');
  });

  it('falls back to the calculated answer when the AI is unavailable', async () => {
    holder.current = { name: 'stub', answer: async () => { throw new Error('network down'); } };
    const r = await ask(owner, 'Which customers have overdue balances?').expect(200);
    expect(r.body).toMatchObject({ mode: 'deterministic', notice: expect.stringMatching(/unavailable/) });
  });
});

describe('Collection drafts and summaries', () => {
  it('drafts a polite reminder in the customer’s language for review; it is never sent', async () => {
    const before = t.messaging.outbox.length;
    const en = await owner.post('assistant/collection-draft', { customerId: meena }).expect(200);
    expect(en.body).toMatchObject({ requiresReview: true, canSend: true, language: 'en', tone: 'friendly' });
    expect(en.body.message).toContain('₹10,000.00');
    expect(en.body.message).not.toMatch(/legal|police|court|shame/i);
    const pa = await owner.post('assistant/collection-draft', { customerId: meena, language: 'pa', tone: 'firm' }).expect(200);
    expect(pa.body.message).toMatch(/^Meena Kumari ਜੀ/);
    expect(t.messaging.outbox.length).toBe(before);
    // No consent / phone → can draft but cannot send.
    const j = await owner.post('assistant/collection-draft', { customerId: jaspal, language: 'hi' }).expect(200);
    expect(j.body).toMatchObject({ canSend: false, cannotSendReason: 'No phone number saved' });
    expect(j.body.message).toMatch(/^नमस्ते Jaspal Singh जी/);
  });

  it('refuses drafts when nothing is owed, and firm drafts while a dispute is open', async () => {
    const settled = await createCustomer(owner, { name: 'Paid Up' });
    expect((await owner.post('assistant/collection-draft', { customerId: settled })).status).toBe(409);
    const d = await createCustomer(owner, { name: 'Disputer' });
    const e = await giveUdhaar(owner, d, 10_000);
    await owner.post('disputes', { creditTransactionId: e.entry.id, reason: 'incorrect_amount', message: 'Not mine' }).expect(201);
    expect((await owner.post('assistant/collection-draft', { customerId: d, tone: 'firm' })).status).toBe(409);
    expect((await owner.post('assistant/collection-draft', { customerId: d })).status).toBe(200);
  });

  it('summarises the business with traceable figures', async () => {
    const r = await owner.get('assistant/summary').expect(200);
    expect(r.body.headline).toMatch(/₹14,600\.00 to collect/);
    expect(r.body.points.join('\n')).toMatch(/Collect first from Meena Kumari/);
  });
});

describe('Access and audit', () => {
  it('cashiers and collection executives cannot use the assistant; viewers can', async () => {
    expect((await ask(await addStaff(t.app, owner, 'cashier'), 'How much money do customers owe me?')).status).toBe(403);
    expect((await ask(await addStaff(t.app, owner, 'collection_executive'), 'How much money do customers owe me?')).status).toBe(403);
    expect((await ask(await addStaff(t.app, owner, 'viewer'), 'How much money do customers owe me?')).status).toBe(200);
  });

  it('records each question in the audit log without the answer', async () => {
    const q = `How much money do customers owe me? ${randomUUID().slice(0, 6)}`;
    await ask(owner, q).expect(200);
    const audit = await owner.get('audit?pageSize=5').expect(200);
    const row = audit.body.items.find((a: { action: string; summary: string }) => a.action === 'assistant.asked' && a.summary.includes(q.slice(-6)));
    expect(row.metadata).toMatchObject({ mode: 'deterministic', intent: 'receivables', tools: ['receivables_summary'] });
    expect(JSON.stringify(row.metadata)).not.toContain('₹');
  });

  it('another business gets only its own (empty) figures', async () => {
    const other = await registerOwner(t.app, 'Stranger');
    const r = await ask(other, 'How much money do customers owe me?').expect(200);
    expect(r.body.answer).toBe('No customer owes you anything right now.');
    expect((await ask(other, 'How much does Meena owe?')).body.answer).not.toContain('Meena Kumari owes');
  });
});
